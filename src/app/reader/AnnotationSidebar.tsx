/**
 * 批注侧栏：三个分类页签 × 四个范围分组；卡片可编辑笔记、改类别、删除、跳转。
 * 「书笺」不再单列概念——整本书的批注就是范围 = 全书的批注，入口在侧栏底部。
 * 编辑态只有一处（editingId）：点卡片任意处切换当前批注并退出上一条的编辑，
 * 点笔记区才进入编辑——避免「点了另一条却还在改上一条」。
 *
 * 自动保存（D-092）：写笔记时每停 600ms 落一次库，切卡片 / 切页签 / 关侧栏 /
 * 组件卸载都会先把待写的草稿冲掉。以前只有「保存」按钮，点到别处就整段丢，
 * 而侧栏里「点到别处」是最容易发生的误触。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CATEGORIES,
  CATEGORY_ORDER,
  SCOPE_ORDER,
  SCOPES,
  groupByScope,
  countByCategory,
  type Annotation,
  type Category,
} from '../../core/annotations';
import {
  dictEntryIdOf,
  linkIsOrphan,
  normalizeLabel,
  resolveNoteLabel,
  splitBlocksByLabels,
  validateLinkDraft,
  type AnnotationLink,
  type LinkTargetKind,
} from '../../core/links';
import { parseAnchor, quoteDrift, QUOTE_DRIFT_HINT } from '../../core/anchor';
import { parseNoteMarkdown, type Span } from '../../core/markdown';
import type { DocumentRecord } from '../../platform';
import { useAnnotations, useDocAnnotations } from '../store/annotations';
import { useDictionary } from '../store/dictionary';
import { useLinks, useDocLinks } from '../store/links';
import { LinkPanel } from './LinkPanel';

interface Props {
  docId: string;
  activeId: string | null;
  /** 侧栏宽度（px）；横向可拖动调节 */
  width?: number;
  onWidthChange?: (width: number) => void;
  /** 新建 / 定位到某条批注时由外部指定；token 变化即重新聚焦 */
  focus: { id: string; edit: boolean; token: number } | null;
  documents: readonly DocumentRecord[];
  onClose: () => void;
  onJump: (annotation: Annotation) => void;
  onActiveChange: (id: string | null) => void;
  onOpenLink: (link: AnnotationLink) => void;
  /** 为整本书加批注（已有则聚焦，不重复建） */
  onAnnotateBook: () => void;
  /** 锚点健康度：只含「漂了」与「丢了」的批注（B-007） */
  health?: Record<string, 'moved' | 'lost'>;
  /** 按引文重新定位 */
  onRelocate?: (annotation: Annotation) => void;
}

interface LinkEditorState {
  annotationId: string;
  label: string;
}

/**
 * 锚点切片是否把没选中的相邻行 / 列也包了进来（P2-4）。
 *
 * 锚点存连续切片（可重定位），引文存用户真正划中的那段——两者本来就可以不等。
 * 差得太多时给一句提示，否则用户按引文重定位看到「多出来的字」会以为找错了地方。
 */
function looseAnchor(a: Annotation): boolean {
  const anchor = parseAnchor(a.anchorJson);
  if (!anchor || !('text' in anchor) || typeof anchor.text !== 'string') return false;
  return quoteDrift(anchor.text, a.quoteText) > QUOTE_DRIFT_HINT;
}

function NoteBody({
  md,
  links,
  onOpenLink,
}: {
  md: string;
  links: readonly AnnotationLink[];
  onOpenLink: (link: AnnotationLink) => void;
}) {
  /**
   * 块级（可跨块）切分（B-045）：链接文字可能横跨粗体边界或段落，
   * 逐个 span 匹配永远命中不了，所以整段摊平后再回填。
   */
  const blocks = useMemo(() => {
    const parsed = parseNoteMarkdown(md);
    const segments = splitBlocksByLabels(
      parsed.map((block) => block.spans),
      links,
    );
    return parsed.map((block, i) => ({ block, segments: segments[i] ?? [] }));
  }, [md, links]);

  if (blocks.length === 0) return <p className="note note--empty">点击写笔记</p>;
  const renderSegment = (key: string, span: Span | undefined, text: string, linkId: string | null) => {
    const className = span?.bold ? 'is-bold' : span?.italic ? 'is-italic' : undefined;
    if (!linkId) {
      return span?.href ? (
        <a key={key} href={span.href} target="_blank" rel="noreferrer">{text}</a>
      ) : (
        <span key={key} className={className}>{text}</span>
      );
    }
    const link = links.find((l) => l.id === linkId);
    if (!link) return <span key={key} className={className}>{text}</span>;
    return (
      <button
        key={key}
        type="button"
        className={`note-link${className ? ` ${className}` : ''}`}
        title={`跳转到《${link.label}》`}
        onClick={(e) => {
          e.stopPropagation();
          onOpenLink(link);
        }}
      >
        {text}
      </button>
    );
  };

  return (
    <div className="note">
      {blocks.map(({ block, segments }, i) => {
        const children = segments.map((seg, j) =>
          renderSegment(`${i}-${j}`, block.spans[seg.span], seg.text, seg.linkId),
        );
        return block.type === 'quote' ? (
          <blockquote key={i}>{children}</blockquote>
        ) : (
          <p key={i}>{children}</p>
        );
      })}
    </div>
  );
}

export function AnnotationSidebar({
  docId,
  activeId,
  width,
  onWidthChange,
  focus,
  documents,
  onClose,
  onJump,
  onActiveChange,
  onOpenLink,
  onAnnotateBook,
  health,
  onRelocate,
}: Props) {
  const annotations = useDocAnnotations(docId);
  const links = useDocLinks(docId);
  const dictEntries = useDictionary((s) => s.entries);
  const update = useAnnotations((s) => s.update);
  const remove = useAnnotations((s) => s.remove);
  const createLink = useLinks((s) => s.create);
  const removeLink = useLinks((s) => s.remove);
  const [tab, setTab] = useState<Category>('explain');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [linkEditor, setLinkEditor] = useState<LinkEditorState | null>(null);
  const [linkHint, setLinkHint] = useState<{ annotationId: string; text: string } | null>(null);
  /** 批注搜索：引文与笔记都匹配（B-008） */
  const [search, setSearch] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** textarea 失焦后 selectionStart/End 未必保留，自己记住最后一次选区 */
  const lastSelection = useRef<{ id: string; start: number; end: number } | null>(null);

  const latest = useRef(annotations);
  latest.current = annotations;

  /** 待落库的草稿：自动保存的节流器只记最后一次输入 */
  const pendingRef = useRef<{ id: string; text: string } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  /**
   * 把待写的草稿落库。切卡片、切页签、关侧栏、组件卸载前都必须先调它——
   * 自动保存的定时器可能还没到点，用户却已经走了。
   */
  const flush = useCallback(async () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return;
    const target = latest.current.find((a) => a.id === pending.id);
    if (!target || target.noteMd === pending.text) return;
    setSaveState('saving');
    await update(docId, pending.id, { noteMd: pending.text });
    setSaveState('saved');
  }, [docId, update]);

  /** 输入时排队保存：600ms 内没有新输入就落库 */
  const queueSave = (id: string, text: string) => {
    pendingRef.current = { id, text };
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flush(), 600);
  };

  // 卸载（切文档 / 收起侧栏）前冲掉未落库的草稿
  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) void update(docId, pending.id, { noteMd: pending.text });
  }, [docId, update]);

  const docIds = useMemo(() => new Set(documents.map((d) => d.id)), [documents]);
  const dictIds = useMemo(() => new Set(dictEntries.map((e) => e.id)), [dictEntries]);
  const termOf = (id: string) => dictEntries.find((e) => e.id === id)?.term ?? '（已删除的词条）';
  const titleOf = (id: string) => documents.find((d) => d.id === id)?.title ?? '（已删除的文档）';

  /** 链接目标的展示名：词典显示词条，文档显示书名 */
  const targetLabelOf = (link: AnnotationLink): string => {
    const entryId = dictEntryIdOf(link);
    return entryId ? `词典 · ${termOf(entryId)}` : titleOf(link.targetDocId);
  };

  // 外部聚焦（新建 / 定位）：切到对应页签，按需进入编辑
  const focusToken = focus?.token;
  useEffect(() => {
    if (!focus) return;
    void flush();
    const target = latest.current.find((a) => a.id === focus.id);
    if (!target) return;
    setTab(target.category);
    setDraft(target.noteMd);
    setEditing(focus.edit ? target.id : null);
    // 只认 token：同一批注再次聚焦也应重新触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusToken]);

  // 当前批注变化（点页内高亮、目录跳转）→ 页签跟着走，否则卡片在别的页签里看不见
  useEffect(() => {
    if (!activeId) return;
    const target = latest.current.find((a) => a.id === activeId);
    if (target) setTab(target.category);
  }, [activeId]);

  const counts = useMemo(() => countByCategory(annotations), [annotations]);
  /** 搜索时跨类别查看：搜「训诂」不该因为停在「解释」页签就搜不到「疑难」里的那条 */
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q === '') return annotations.filter((a) => a.category === tab);
    return annotations.filter(
      (a) => a.quoteText.toLowerCase().includes(q) || a.noteMd.toLowerCase().includes(q),
    );
  }, [annotations, tab, search]);
  const groups = useMemo(() => groupByScope(visible), [visible]);

  const startEdit = (annotation: Annotation) => {
    void flush();
    setEditing(annotation.id);
    setDraft(annotation.noteMd);
    onActiveChange(annotation.id);
  };

  const save = async (annotation: Annotation) => {
    if (draft !== annotation.noteMd) await update(docId, annotation.id, { noteMd: draft });
    // 手动保存与自动保存可能同时挂着：清掉排队项，避免重复写
    pendingRef.current = null;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setEditing(null);
  };

  const changeCategory = async (annotation: Annotation, category: Category) => {
    void flush();
    await update(docId, annotation.id, { category });
    setEditing(null);
    setTab(category);
  };

  const clickCard = (annotation: Annotation) => {
    // 点别的卡片是最常见的误触：先把正在写的草稿落库，再切
    void flush();
    onActiveChange(annotation.id);
    setEditing(null);
  };

  /** 设为链接：优先取编辑框里的选区，其次取卡片内的浏览器选区 */
  const openLinkEditor = async (annotation: Annotation) => {
    let label = '';
    let noteMd = annotation.noteMd;
    if (editing === annotation.id) {
      // 编辑中的草稿先落库：否则按旧 noteMd 校验，必然报「笔记里找不到这段文字」
      if (draft !== annotation.noteMd) {
        await update(docId, annotation.id, { noteMd: draft });
        noteMd = draft;
      }
      const held = lastSelection.current;
      const ta = textareaRef.current;
      if (held && held.id === annotation.id && held.end > held.start) {
        label = draft.slice(held.start, held.end);
      } else if (ta && ta.selectionEnd > ta.selectionStart) {
        label = draft.slice(ta.selectionStart, ta.selectionEnd);
      }
    } else {
      const selection = window.getSelection();
      const text = selection?.toString() ?? '';
      const anchor = selection?.anchorNode;
      const card =
        anchor instanceof Element
          ? anchor.closest('[data-ann-card]')
          : anchor?.parentElement?.closest('[data-ann-card]');
      if (text !== '' && card?.getAttribute('data-ann-card') === annotation.id) label = text;
    }
    const normalized = resolveNoteLabel(noteMd, label);
    if (normalized === null) {
      setLinkHint({
        annotationId: annotation.id,
        text: normalizeLabel(label) === '' ? '先在笔记里选中要设为链接的文字' : '这段文字不在笔记正文里',
      });
      return;
    }
    setLinkHint(null);
    setLinkEditor({ annotationId: annotation.id, label: normalized });
  };

  const saveLink = (target: {
    label: string;
    targetKind: LinkTargetKind;
    targetDocId: string;
    targetAnchorJson: string;
  }): string | null => {
    const annotationId = linkEditor?.annotationId;
    const annotation = annotations.find((a) => a.id === annotationId);
    if (!annotationId || !annotation) return '批注已不存在';
    const draftLink = { annotationId, ...target };
    const check = validateLinkDraft(draftLink, {
      noteMd: annotation.noteMd,
      existingDocIds: docIds,
      existingDictIds: dictIds,
    });
    if (!check.ok) return check.reason;
    void createLink(docId, draftLink);
    setLinkEditor(null);
    return null;
  };

  return (
    <aside className="sidebar" aria-label="批注" style={width ? { width } : undefined}>
      {/* 侧栏左缘的竹节拉手：左右拖动调宽，双击回到默认 */}
      <div
        className="sidebar__grip"
        role="separator"
        aria-orientation="vertical"
        aria-label="调节侧栏宽度"
        aria-valuenow={Math.round(width ?? 340)}
        aria-valuemin={260}
        aria-valuemax={680}
        tabIndex={0}
        title="拖动调节宽度，双击恢复默认（方向键微调）"
        onKeyDown={(e) => {
          const step = e.shiftKey ? 48 : 12;
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          // 手柄在左侧：向左 = 变宽
          const delta = e.key === 'ArrowLeft' ? step : -step;
          onWidthChange?.((width ?? 340) + delta);
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          const startX = e.clientX;
          const startWidth = width ?? 340;
          const target = e.currentTarget;
          target.setPointerCapture?.(e.pointerId);
          const move = (ev: PointerEvent) => {
            const next = Math.min(
              Math.max(startWidth + (startX - ev.clientX), 260),
              Math.min(680, window.innerWidth * 0.7),
            );
            onWidthChange?.(next);
          };
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
        }}
        onDoubleClick={() => onWidthChange?.(340)}
      >
        <span className="sidebar__grip-knot" aria-hidden="true" />
      </div>
      <header className="sidebar__bar">
        <span className="sidebar__title">批注 · {annotations.length}</span>
        <button type="button" className="btn btn--ghost" onClick={onClose}>收起</button>
      </header>

      <nav className="sidebar__tabs" role="tablist">
        {CATEGORY_ORDER.map((category) => {
          const meta = CATEGORIES[category];
          return (
            <button
              key={category}
              type="button"
              role="tab"
              aria-selected={tab === category}
              className={`sidebar__tab${tab === category ? ' sidebar__tab--on' : ''}`}
              style={tab === category ? { borderColor: meta.color, color: meta.color } : undefined}
              onClick={() => {
                void flush();
                setTab(category);
              }}
            >
              <span className="sidebar__mark">{meta.mark}</span>
              {meta.label}
              <span className="sidebar__count">{counts[category]}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar__search">
        <input
          className="input"
          type="search"
          value={search}
          placeholder="搜引文或笔记"
          aria-label="搜索批注"
          onChange={(e) => setSearch(e.target.value)}
        />
        {search.trim() !== '' && (
          <button type="button" className="btn btn--mini btn--ghost" onClick={() => setSearch('')}>
            清空
          </button>
        )}
      </div>

      <div className="sidebar__body">
        {SCOPE_ORDER.map((scope) => {
          const list = groups[scope];
          if (list.length === 0) return null;
          return (
            <section key={scope} className="sidebar__group">
              <h3 className="sidebar__scope">
                {SCOPES[scope].label}
                <span>{list.length}</span>
              </h3>
              {/* 搜索结果是跨类别的，组内要能看出每条属于哪一类 */}
              {search.trim() !== '' && (
                <p className="sidebar__hint">含其它类别，卡片左侧色条即类别</p>
              )}
              {list.map((annotation) => {
                const meta = CATEGORIES[annotation.category];
                const isEditing = editing === annotation.id;
                const own = links.filter((l) => l.annotationId === annotation.id);
                return (
                  <article
                    key={annotation.id}
                    className={`card${activeId === annotation.id ? ' card--active' : ''}`}
                    data-ann-card={annotation.id}
                    style={{ borderLeftColor: meta.color }}
                    onClick={() => clickCard(annotation)}
                  >
                    <div className="card__head">
                      <span className="card__mark" style={{ color: meta.color }}>{meta.mark}</span>
                      <select
                        className="card__cat"
                        value={annotation.category}
                        onChange={(e) => void changeCategory(annotation, e.target.value as Category)}
                        aria-label="批注类别"
                      >
                        {CATEGORY_ORDER.map((c) => (
                          <option key={c} value={c}>{CATEGORIES[c].label}</option>
                        ))}
                      </select>
                      <span className="card__scope">{SCOPES[annotation.scope].label}</span>
                      <button
                        type="button"
                        className="card__jump"
                        title="把笔记里选中的文字设为链接"
                        /* 按下时不抢焦点：一失焦 textarea 的选区就没了，读出来只能是空 */
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void openLinkEditor(annotation)}
                      >
                        链
                      </button>
                      <button type="button" className="card__jump" onClick={() => onJump(annotation)}>定位</button>
                      <button
                        type="button"
                        className="card__del"
                        title="删除批注"
                        onClick={() => void remove(docId, annotation.id)}
                      >
                        ×
                      </button>
                    </div>

                    {annotation.quoteText && (
                      <p className="card__quote">
                        {annotation.quoteText}
                        {looseAnchor(annotation) && (
                          <span
                            className="card__quote-note"
                            title="锚点存的是连续一段文字（便于重新定位），其中含你没选中的相邻行 / 列的字"
                          >
                            含相邻行列
                          </span>
                        )}
                      </p>
                    )}

                    {health?.[annotation.id] && (
                      <p className={`card__health card__health--${health[annotation.id]}`}>
                        <span className="card__health-mark" aria-hidden="true">
                          {health[annotation.id] === 'lost' ? '失' : '移'}
                        </span>
                        {health[annotation.id] === 'lost' ? '原位置找不到这段文字' : '这段文字的位置变了'}
                        {onRelocate && (
                          <button
                            type="button"
                            className="btn btn--mini btn--ghost"
                            title="按引文在本书里重新找一遍，找到就更新位置"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRelocate(annotation);
                            }}
                          >
                            按引文重定位
                          </button>
                        )}
                      </p>
                    )}

                    {isEditing ? (
                      <div className="card__edit">
                        <textarea
                          ref={textareaRef}
                          className="card__textarea"
                          value={draft}
                          rows={5}
                          autoFocus
                          placeholder="支持 **粗体**、*斜体*、> 引用、[文字](链接)"
                          onChange={(e) => {
                            setDraft(e.target.value);
                            setSaveState('idle');
                            queueSave(annotation.id, e.target.value);
                          }}
                          onSelect={(e) => {
                            const ta = e.currentTarget;
                            lastSelection.current = {
                              id: annotation.id,
                              start: ta.selectionStart,
                              end: ta.selectionEnd,
                            };
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') void save(annotation);
                            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save(annotation);
                          }}
                        />
                        <div className="card__actions">
                          <button type="button" className="btn btn--mini" onClick={() => void save(annotation)}>保存</button>
                          <button
                            type="button"
                            className="btn btn--mini btn--ghost"
                            onClick={() => {
                              // 取消要连排队中的草稿一起撤掉，否则自动保存会在退出后又写回去
                              pendingRef.current = null;
                              if (timerRef.current !== null) {
                                clearTimeout(timerRef.current);
                                timerRef.current = null;
                              }
                              setDraft(annotation.noteMd);
                              setEditing(null);
                              setSaveState('idle');
                            }}
                          >
                            取消
                          </button>
                          <span className={`card__autosave${saveState === 'idle' ? '' : ' card__autosave--on'}`} aria-live="polite">
                            {saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '已自动保存' : '自动保存'}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div
                        className="card__note"
                        role="button"
                        tabIndex={0}
                        title="点击编辑笔记"
                        onClick={(e) => {
                          e.stopPropagation();
                          startEdit(annotation);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') startEdit(annotation);
                        }}
                      >
                        <NoteBody md={annotation.noteMd} links={own} onOpenLink={onOpenLink} />
                      </div>
                    )}

                    {own.length > 0 && (
                      <ul className="card__links">
                        {own.map((link) => {
                          const orphan = linkIsOrphan(link, { docIds, dictIds });
                          return (
                            <li key={link.id} className={`card__link${orphan ? ' card__link--orphan' : ''}`}>
                              <button
                                type="button"
                                className="card__link-go"
                                disabled={orphan}
                                title={orphan ? '目标已删除' : `跳到${link.targetKind === 'dict' ? '' : '《'}${targetLabelOf(link)}${link.targetKind === 'dict' ? '' : '》'}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!orphan) onOpenLink(link);
                                }}
                              >
                                ⇢ {link.label} → {link.targetKind === 'dict' ? targetLabelOf(link) : `《${targetLabelOf(link)}》`}
                              </button>
                              <button
                                type="button"
                                className="card__link-del"
                                title="删除链接"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void removeLink(docId, link.id);
                                }}
                              >
                                ×
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {linkHint?.annotationId === annotation.id && <p className="card__hint">{linkHint.text}</p>}

                    {linkEditor?.annotationId === annotation.id && (
                      <LinkPanel
                        label={linkEditor.label}
                        currentDocId={docId}
                        documents={documents}
                        onSave={saveLink}
                        onClose={() => setLinkEditor(null)}
                      />
                    )}
                  </article>
                );
              })}
            </section>
          );
        })}
        {visible.length === 0 && (
          <p className="sidebar__empty">
            {search.trim() !== ''
              ? '没有匹配的批注。'
              : '此分类暂无批注。选中文字后从浮动菜单添加。'}
          </p>
        )}
      </div>

      <footer className="sidebar__foot">
        <button type="button" className="btn btn--mini" onClick={onAnnotateBook}>＋ 全书批注</button>
      </footer>
    </aside>
  );
}
