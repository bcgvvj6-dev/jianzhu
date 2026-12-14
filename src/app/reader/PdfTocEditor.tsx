/**
 * PDF 目录编辑（D-048）：PDF 没有内嵌书签、或书签是乱码/层级错乱时，手动维护一份目录。
 * 只写 documents.toc_json，不动源文件。
 *
 * 与 DOCX 目录编辑器分开：DOCX 按正文锚点（anchorId / CFI）定位，还能正则识别标题；
 * PDF 只能按页码定位，没有可识别的正文结构，所以这里只有「页码 + 标题 + 层级」三件事。
 */
import { useState } from 'react';
import { flatTocToPdfToc, normalizePdfToc, type PdfTocItem } from '../../core/pdfToc';
import type { OutlineItem } from '../../renderers/pdf/outline';

interface Props {
  /** 当前自定义目录（可能为空） */
  items: readonly PdfTocItem[];
  /** PDF 内嵌书签，作为「导入」来源 */
  outline: readonly OutlineItem[];
  pageCount: number;
  currentPage: number;
  onSave: (items: PdfTocItem[]) => void;
  onClose: () => void;
}

interface Row extends PdfTocItem {
  key: number;
}

let nextKey = 1;
const toRows = (items: readonly PdfTocItem[]): Row[] => items.map((i) => ({ ...i, key: nextKey++ }));

export function PdfTocEditor({ items, outline, pageCount, currentPage, onSave, onClose }: Props) {
  const [rows, setRows] = useState<Row[]>(() => toRows(items));
  const [notice, setNotice] = useState<string | null>(null);
  /** 拖拽排序（B-039）：几十条目录靠上下移太慢 */
  const [dragKey, setDragKey] = useState<number | null>(null);
  const [overKey, setOverKey] = useState<number | null>(null);

  const patch = (key: number, change: Partial<PdfTocItem>) => {
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)));
  };

  const move = (key: number, dir: -1 | 1) => {
    setRows((list) => {
      const i = list.findIndex((r) => r.key === key);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return list;
      const next = [...list];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  };

  const dropOn = (to: number) => {
    const from = dragKey;
    setDragKey(null);
    setOverKey(null);
    if (from === null || from === to) return;
    setRows((list) => {
      const i = list.findIndex((r) => r.key === from);
      const j = list.findIndex((r) => r.key === to);
      if (i < 0 || j < 0) return list;
      const next = [...list];
      const [moved] = next.splice(i, 1);
      next.splice(j, 0, moved!);
      return next;
    });
  };

  /** 从正文选区取标题（B-040）：PDF 文字层是真 DOM，选区首行就能当标题 */
  const pickSelection = () => {
    const raw = (window.getSelection()?.toString() ?? '').trim();
    const title = raw.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
    if (title === '') {
      setNotice('请先在正文里选中标题文字，再点这个按钮。');
      return;
    }
    const page = Math.min(Math.max(1, currentPage), Math.max(1, pageCount));
    const text = title.length > 40 ? title.slice(0, 40) : title;
    setRows((list) => [...list, { key: nextKey++, title: text, page, level: 1 }]);
    setNotice(`已加入「${text}」（第 ${page} 页），需要的话改页码。`);
  };

  const addCurrent = () => {
    const page = Math.min(Math.max(1, currentPage), Math.max(1, pageCount));
    setRows((list) => [...list, { key: nextKey++, title: `第 ${page} 页`, page, level: 1 }]);
    setNotice(`已添加第 ${page} 页，改个标题即可。`);
  };

  const importOutline = () => {
    const found = flatTocToPdfToc(outline);
    if (found.length === 0) {
      setNotice('这份 PDF 没有内嵌书签，只能手动添加。');
      return;
    }
    const known = new Set(rows.map((r) => `${r.page}|${r.title}`));
    const added = found.filter((f) => !known.has(`${f.page}|${f.title}`));
    if (added.length === 0) {
      setNotice('内嵌书签已全部在列表里。');
      return;
    }
    setRows((list) => [...list, ...toRows(added)]);
    setNotice(`从内嵌书签导入 ${added.length} 条。`);
  };

  return (
    <div className="meta-dialog" role="dialog" aria-label="编辑目录">
      <div className="meta-dialog__box toc-editor">
        <header className="meta-dialog__bar">
          <span className="meta-dialog__title">编辑目录</span>
          <button type="button" className="btn btn--ghost" onClick={onClose}>关闭</button>
        </header>

        <div className="toc-editor__tools">
          <button type="button" className="btn" onClick={addCurrent}>添加当前页</button>
          <button
            type="button"
            className="btn"
            title="把正文里选中的文字作为标题（页码取当前页）"
            // 点按钮会清掉选区，按住时先拦下默认行为
            onPointerDown={(e) => e.preventDefault()}
            onClick={pickSelection}
          >
            从选区取标题
          </button>
          <button type="button" className="btn" onClick={importOutline}>从内嵌书签导入</button>
          <button type="button" className="btn" onClick={() => { setRows([]); setNotice('已清空，保存后生效。'); }}>
            清空
          </button>
          <span className="toc-editor__hint">目录只按页码定位，不改源文件。</span>
        </div>

        {notice && <p className="toc-editor__notice">{notice}</p>}

        <div className="toc-editor__list">
          {rows.length === 0 && (
            <p className="toc__empty">目录为空。点「添加当前页」把现在这一页记成目录项，或从内嵌书签导入。</p>
          )}
          {rows.map((row, i) => (
            <div
              className={`toc-editor__row${dragKey === row.key ? ' toc-editor__row--drag' : ''}${overKey === row.key ? ' toc-editor__row--over' : ''}`}
              key={row.key}
              draggable
              onDragStart={() => setDragKey(row.key)}
              onDragEnd={() => {
                setDragKey(null);
                setOverKey(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (overKey !== row.key) setOverKey(row.key);
              }}
              onDrop={(e) => {
                e.preventDefault();
                dropOn(row.key);
              }}
            >
              <span className="toc-editor__grip" aria-hidden="true">⋮⋮</span>
              <select
                className="input toc-editor__level"
                value={row.level}
                aria-label="层级"
                onChange={(e) => patch(row.key, { level: Number(e.target.value) })}
              >
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>{n} 级</option>
                ))}
              </select>
              <input
                className="input toc-editor__page"
                type="number"
                min={1}
                max={Math.max(1, pageCount)}
                value={row.page}
                aria-label="页码"
                onChange={(e) => patch(row.key, { page: Number(e.target.value) })}
              />
              <input
                className="input toc-editor__title"
                type="text"
                value={row.title}
                aria-label="标题"
                placeholder="如：卷一 正名篇"
                onChange={(e) => patch(row.key, { title: e.target.value })}
              />
              <button
                type="button"
                className="btn btn--ghost"
                title="上移"
                aria-label="上移"
                disabled={i === 0}
                onClick={() => move(row.key, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                title="下移"
                aria-label="下移"
                disabled={i === rows.length - 1}
                onClick={() => move(row.key, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                title="删除该目录项"
                onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))}
              >
                删除
              </button>
            </div>
          ))}
        </div>

        <footer className="meta-dialog__foot">
          <span className="toc-editor__count">{rows.length} 项</span>
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => onSave(normalizePdfToc(rows, pageCount))}
          >
            保存
          </button>
        </footer>
      </div>
    </div>
  );
}
