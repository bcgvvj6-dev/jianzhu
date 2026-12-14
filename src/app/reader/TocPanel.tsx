/** 目录面板：点击跳转；右键 / 长按 / 笺钮 → 为此节批注 */
export interface TocItem {
  /** 扁平序号，节批注的 tocIndex 即此值 */
  index: number;
  title: string;
  /** 缩进层级（0 起） */
  depth: number;
  /** PDF 的页码；DOCX 无页码，留空 */
  page?: number;
}

interface Props {
  items: TocItem[];
  /** 当前所在目录项序号（PDF 按页反查，DOCX 按位置）；无则 null */
  currentIndex: number | null;
  loading: boolean;
  /** 传了才显示「编辑目录」（DOCX 走锚点编辑器，PDF 走页码编辑器） */
  onEdit?: () => void;
  /** 空目录提示：PDF 没有目录编辑入口，不能照搬 DOCX 的文案 */
  emptyHint?: string;
  onJump: (item: TocItem) => void;
  onAnnotateSection: (item: TocItem) => void;
  onClose: () => void;
}

export function TocPanel({ items, currentIndex, loading, onEdit, emptyHint, onJump, onAnnotateSection, onClose }: Props) {
  return (
    <aside className="toc" aria-label="目录">
      <header className="toc__bar">
        <span className="toc__title">目录</span>
        {onEdit && (
          <button type="button" className="btn btn--ghost" onClick={onEdit} title="编辑目录">
            编辑目录
          </button>
        )}
        <button type="button" className="btn btn--ghost" onClick={onClose}>收起</button>
      </header>
      <div className="toc__body">
        {loading && <p className="toc__empty">正在读取目录…</p>}
        {!loading && items.length === 0 && (
          <p className="toc__empty">
            {emptyHint ?? '还没有目录。点「编辑目录」按正则识别标题，或在正文里选中文字设为标题。'}
          </p>
        )}
        {items.map((item) => (
          <div
            key={item.index}
            className={`toc__item${item.index === currentIndex ? ' toc__item--on' : ''}`}
            style={{ paddingLeft: 10 + item.depth * 14 }}
            role="button"
            tabIndex={0}
            onClick={() => onJump(item)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onJump(item);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              onAnnotateSection(item);
            }}
          >
            <span className="toc__label" title={item.title}>{item.title}</span>
            {item.page !== undefined && <span className="toc__page">{item.page}</span>}
            <button
              type="button"
              className="toc__note"
              title="为此节批注"
              onClick={(e) => {
                e.stopPropagation();
                onAnnotateSection(item);
              }}
            >
              笺
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}
