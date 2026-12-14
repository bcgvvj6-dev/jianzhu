/**
 * 文本层补录（D-090）：整页虚化后，框选一块地方直接打字，或点掉认错的字。
 *
 * 为什么要「虚化」：补字时要看的是版面（哪一行缺了字、哪个图案被当成了字），
 * 不是字本身。压暗 + 轻模糊之后，虚线与输入框才是页面上唯一清楚的东西，
 * 不会和正文抢注意力；同时页面仍在，位置对得上。
 *
 * 为什么点一下就删：扫描件里被误认的常常是印章、花纹、边框线，它们散落在整页上，
 * 每个都配一个「×」会让页面长满按钮。点一下变红（再点恢复）最省事，
 * 也不会误伤——所有改动都只落在派生文字层，源文件一个字节不动。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { newId } from '../../platform/types';
import {
  addBox,
  itemKey,
  normalizeBox,
  removeBox,
  toggleRemoved,
  updateBox,
  type PageTextPatch,
  type TextPatchBox,
} from '../../core/textPatch';
import type { TextItemLike } from '../../core/selection';
import type { OcrPage } from '../../ocr/types';
import type { PDFDocumentProxy } from './pdfjs';
import { getPageGeom } from './textItems';

interface Props {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  /** 页面在 PDF 点空间的尺寸 */
  pageWidth: number;
  pageHeight: number;
  ocr?: OcrPage | null;
  patch: PageTextPatch | null;
  onChange: (patch: PageTextPatch) => void;
  /** 框选工具拖出的框（点空间）：打开补字模式后直接弹出输入框（D-111） */
  pendingBox?: { x0: number; y0: number; x1: number; y1: number } | null;
}

interface Editor {
  /** 有 id 即编辑已有的一块，无 id 即新建 */
  id: string | null;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  text: string;
}

const MIN_BOX = 6;

export function TextEditLayer({ pdf, pageNumber, scale, pageWidth, pageHeight, ocr, patch, onChange, pendingBox }: Props) {
  const [items, setItems] = useState<TextItemLike[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const dragRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // 原始文本项（补丁之前的那一层）：删的是它们，补的字另算
  useEffect(() => {
    let alive = true;
    if (ocr) {
      setItems(ocr.items);
      return () => {
        alive = false;
      };
    }
    void getPageGeom(pdf, pageNumber)
      .then((geom) => {
        if (alive) setItems(geom.items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [pdf, pageNumber, ocr]);

  const current: PageTextPatch = patch ?? { added: [], removed: [] };
  const removedSet = useMemo(() => new Set(current.removed), [current.removed]);

  useEffect(() => {
    if (!editor) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editor]);

  // 框选工具拖完框：直接把那一块开成输入框，省掉「再在虚化层上拖一次」
  useEffect(() => {
    if (!pendingBox) return;
    const x0 = Math.min(pendingBox.x0, pendingBox.x1);
    const y0 = Math.min(pendingBox.y0, pendingBox.y1);
    const x1 = Math.max(pendingBox.x0, pendingBox.x1);
    const y1 = Math.max(pendingBox.y0, pendingBox.y1);
    setEditor({ id: null, x0, y0, x1, y1, text: '' });
  }, [pendingBox]);

  const toPoint = (clientX: number, clientY: number) => {
    const box = hostRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return { x: 0, y: 0 };
    return {
      x: ((clientX - box.left) / box.width) * pageWidth,
      y: ((clientY - box.top) / box.height) * pageHeight,
    };
  };

  const commit = () => {
    if (!editor) return;
    const text = editor.text.trim();
    setEditor(null);
    if (text === '') {
      // 新建但没写字：当作没画过；编辑已有块时清空即删除
      if (editor.id) onChange(removeBox(current, editor.id));
      return;
    }
    if (editor.id) {
      onChange(updateBox(current, editor.id, text));
      return;
    }
    const box: TextPatchBox = {
      id: newId(),
      x0: editor.x0,
      y0: editor.y0,
      x1: editor.x1,
      y1: editor.y1,
      text,
    };
    onChange(addBox(current, box));
  };

  const cancel = () => setEditor(null);

  return (
    <div
      ref={hostRef}
      className="pdf-textedit"
      role="application"
      aria-label="文本层补录：框选一块地方输入文字；点一下原有文字即删除（再点恢复）"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // 只有空白处（虚化层或本层）开始拖框：文字项、补字块与输入框都各自拦下了事件
        e.preventDefault();
        commit();
        const p = toPoint(e.clientX, e.clientY);
        dragRef.current = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        setDrag(dragRef.current);
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const from = dragRef.current;
        if (!from) return;
        const p = toPoint(e.clientX, e.clientY);
        dragRef.current = { ...from, x1: p.x, y1: p.y };
        setDrag(dragRef.current);
      }}
      onPointerUp={() => {
        const from = dragRef.current;
        dragRef.current = null;
        setDrag(null);
        if (!from) return;
        const rect = normalizeBox(from, pageWidth, pageHeight, MIN_BOX);
        if (rect.x1 - rect.x0 < MIN_BOX + 2 && rect.y1 - rect.y0 < MIN_BOX + 2) return;
        setEditor({ id: null, ...rect, text: '' });
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        setDrag(null);
      }}
    >
      <div className="pdf-textedit__veil" aria-hidden="true" />
      <svg
        className="pdf-textedit__items"
        viewBox={`0 0 ${pageWidth} ${pageHeight}`}
        preserveAspectRatio="none"
      >
        {items.map((item) => {
          const key = itemKey(item);
          const off = removedSet.has(key);
          return (
            <rect
              key={key}
              className={`pdf-textedit__item${off ? ' pdf-textedit__item--off' : ''}`}
              x={item.x0}
              y={item.y0}
              width={Math.max(1, item.x1 - item.x0)}
              height={Math.max(1, item.y1 - item.y0)}
              onPointerDown={(e) => {
                e.stopPropagation();
                onChange(toggleRemoved(current, key));
              }}
            >
              <title>{off ? `恢复「${item.str}」` : `删除「${item.str}」`}</title>
            </rect>
          );
        })}
      </svg>

      {current.added.map((box) => (
        <div
          key={box.id}
          className="pdf-textedit__box"
          style={{
            left: box.x0 * scale,
            top: box.y0 * scale,
            width: Math.max(8, (box.x1 - box.x0) * scale),
            height: Math.max(8, (box.y1 - box.y0) * scale),
          }}
        >
          <button
            type="button"
            className="pdf-textedit__box-open"
            title={`点击改字：「${box.text}」`}
            onClick={(e) => {
              e.stopPropagation();
              setEditor({ id: box.id, x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1, text: box.text });
            }}
          >
            {box.text}
          </button>
          <button
            type="button"
            className="pdf-textedit__box-del"
            title="删除这块补字"
            onClick={(e) => {
              e.stopPropagation();
              onChange(removeBox(current, box.id));
            }}
          >
            ×
          </button>
        </div>
      ))}

      {drag && (
        <div
          className="pdf-textedit__marquee"
          style={{
            left: Math.min(drag.x0, drag.x1) * scale,
            top: Math.min(drag.y0, drag.y1) * scale,
            width: Math.abs(drag.x1 - drag.x0) * scale,
            height: Math.abs(drag.y1 - drag.y0) * scale,
          }}
        />
      )}

      {editor && (
        <textarea
          ref={inputRef}
          className="pdf-textedit__input"
          value={editor.text}
          placeholder="输入这一块的字，回车确认"
          spellCheck={false}
          style={{
            left: editor.x0 * scale,
            top: editor.y0 * scale,
            width: Math.max(64, (editor.x1 - editor.x0) * scale),
            height: Math.max(28, (editor.y1 - editor.y0) * scale),
          }}
          onChange={(e) => setEditor({ ...editor, text: e.target.value })}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              cancel();
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              commit();
            }
          }}
          onBlur={commit}
        />
      )}
    </div>
  );
}

/**
 * 补上去的字：不在补字模式时也显示，否则「补完看不见」会让人以为没成功。
 * 只画字不画框，颜色跟随正文墨色，看上去像写在纸上的一行批注。
 */
export function PatchTextLayer({
  patch,
  scale,
  night,
}: {
  patch: PageTextPatch | null;
  scale: number;
  night: boolean;
}) {
  if (!patch || patch.added.length === 0) return null;
  return (
    <div className={`pdf-patchtext${night ? ' pdf-patchtext--night' : ''}`} aria-hidden="true">
      {patch.added.map((box) => {
        const height = (box.y1 - box.y0) * scale;
        return (
          <span
            key={box.id}
            style={{
              left: box.x0 * scale,
              top: box.y0 * scale,
              width: Math.max(8, (box.x1 - box.x0) * scale),
              height: Math.max(8, height),
              fontSize: Math.max(8, Math.min(height * 0.86, 40)),
              lineHeight: `${Math.max(8, height)}px`,
            }}
          >
            {box.text}
          </span>
        );
      })}
    </div>
  );
}
