/**
 * 选区浮动菜单：先选类别（解释/疑难/衍生），再选范围（词句/本页/本节/全书）提交。
 * 选中文字不会自动落一条批注——两个选择都点过才写入，避免误触产生垃圾批注。
 *
 * 引文可改（D-065）：扫描件经 OCR 之后，字是「认」出来的，形近字、繁简、标点都可能错；
 * 而批注要引的是**书上那句正确的话**。所以引文在这里是一个可编辑的草稿：
 * 改的是给人看、给检索用的那串字，锚点仍按最初选中的位置与原文定位——
 * 位置归几何，文字归人。两者分开，改字不会把批注改丢。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CATEGORY_ORDER, CATEGORIES, type Category } from '../../core/annotations';
import type { AnnotationScope } from '../../core/anchor';

interface Props {
  at: { x: number; y: number };
  text: string;
  page: number;
  /** 多段选中（Ctrl 拖动追加）合并后的段数，>1 时在引文旁标注 */
  parts?: number;
  /** 跨页选中覆盖的页数（>1 时标注「跨 2 页」） */
  pages?: number;
  /** 引文来自 OCR：提示「可能认错」的措辞与普通文本层不同 */
  fromOcr?: boolean;
  /** 文档有目录时才能按节标注 */
  canSection: boolean;
  /** DOCX 没有稳定页码，页批注不适用 */
  canPage?: boolean;
  onCommit: (category: Category, scope: AnnotationScope, quote: string) => void;
  onCopy: (quote: string) => void;
  onClose: () => void;
}

const MENU_WIDTH = 292;

const SCOPE_BUTTONS: { scope: AnnotationScope; label: string; title: string }[] = [
  { scope: 'text', label: '词句', title: '把选中的文字设为批注' },
  { scope: 'page', label: '本页', title: '为当前整页批注' },
  { scope: 'section', label: '本节', title: '为所在章节批注' },
  { scope: 'book', label: '全书', title: '为整本书批注' },
];

export function SelectionMenu({
  at,
  text,
  page,
  parts = 1,
  pages = 1,
  fromOcr = false,
  canSection,
  canPage = true,
  onCommit,
  onCopy,
  onClose,
}: Props) {
  const [category, setCategory] = useState<Category>('explain');
  const [quote, setQuote] = useState(text);
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [height, setHeight] = useState(132);

  // 多段追加时同一个菜单会被复用，引文要跟着换
  useEffect(() => {
    setQuote(text);
    setEditing(false);
  }, [text]);

  // 点外部或 Esc 关闭，避免菜单一直挂在页面上。
  // 只听 pointerdown：触屏长按选词后抬指，Chromium 会补发一次兼容 mousedown，
  // 挂在 mousedown 上就会把刚弹出的菜单当场关掉（Android 上表现为「长按选不中」）。
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      // 按住 Ctrl 再拖是在已有选区上追加片段（D-053），菜单必须留在原处
      if (e.ctrlKey || e.metaKey) return;
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // 编辑态会变高，位置得跟着重算，否则贴近底边时会被截断
  useLayoutEffect(() => {
    if (ref.current) setHeight(ref.current.offsetHeight);
  }, [editing, quote]);

  useEffect(() => {
    if (editing) areaRef.current?.focus();
  }, [editing]);

  const left = Math.max(8, Math.min(at.x - MENU_WIDTH / 2, window.innerWidth - MENU_WIDTH - 8));
  const top = at.y + 12 + height > window.innerHeight ? Math.max(8, at.y - height - 12) : at.y + 12;
  const edited = quote.trim() !== '' && quote !== text;
  const quoteShown = editing ? quote : quote.length > 34 ? `${quote.slice(0, 34)}…` : quote;

  return (
    <div
      ref={ref}
      className="sel-menu"
      style={{ left, top, width: MENU_WIDTH }}
      role="menu"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button type="button" className="sel-menu__close" onClick={onClose} aria-label="关闭">×</button>

      {editing ? (
        <div className="sel-menu__edit">
          <textarea
            ref={areaRef}
            className="sel-menu__area"
            value={quote}
            rows={3}
            spellCheck={false}
            onChange={(e) => setQuote(e.target.value)}
            onKeyDown={(e) => {
              // Enter 收笔、Shift+Enter 换行：引文多数是一句话，不必打断去点按钮
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                setEditing(false);
              }
              if (e.key === 'Escape') {
                e.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <div className="sel-menu__edit-foot">
            <span className="sel-menu__edit-hint">位置不变，只改引文</span>
            <button type="button" className="sel-menu__mini" onClick={() => setQuote(text)} disabled={quote === text}>
              还原
            </button>
            <button type="button" className="sel-menu__mini sel-menu__mini--on" onClick={() => setEditing(false)}>
              好
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="sel-menu__quote"
          title={fromOcr ? '识别可能有误，点这里改正引文' : '点这里改正引文'}
          onClick={() => setEditing(true)}
        >
          <span className="sel-menu__quote-text">{quoteShown}</span>
          {parts > 1 && <span className="sel-menu__parts">{pages > 1 ? `跨 ${pages} 页 · ${parts} 段` : `${parts} 段`}</span>}
          <span className="sel-menu__pen" aria-hidden="true">改</span>
        </button>
      )}

      {fromOcr && !editing && (
        <div className="sel-menu__ocr">文字由识别得到，形近字与标点请核对</div>
      )}
      {edited && !editing && (
        <div className="sel-menu__edited">引文已改，批注按原位置定位</div>
      )}

      <div className="sel-menu__row sel-menu__cats" role="radiogroup" aria-label="批注类别">
        {CATEGORY_ORDER.map((c) => {
          const meta = CATEGORIES[c];
          const on = category === c;
          return (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={on}
              className={`sel-menu__cat${on ? ' sel-menu__cat--on' : ''}`}
              style={on ? { borderColor: meta.color, color: meta.color } : undefined}
              title={meta.hint}
              onClick={() => setCategory(c)}
            >
              <span className="sel-menu__mark">{meta.mark}</span>
              {meta.label}
            </button>
          );
        })}
      </div>

      <div className="sel-menu__row sel-menu__scopes">
        {SCOPE_BUTTONS.map(({ scope, label, title }) => {
          if (scope === 'page' && !canPage) return null;
          return (
            <button
              key={scope}
              type="button"
              className="sel-menu__item"
              title={scope === 'section' && !canSection ? '本文档无目录，无法按节批注' : title}
              disabled={scope === 'section' && !canSection}
              onClick={() => onCommit(category, scope, quote)}
            >
              {scope === 'page' ? `${label} ${page}` : label}
            </button>
          );
        })}
        <button type="button" className="sel-menu__item sel-menu__item--plain" onClick={() => onCopy(quote)}>
          复制
        </button>
      </div>
    </div>
  );
}
