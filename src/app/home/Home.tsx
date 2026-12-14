import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { parseSettings } from '../../core/settings';
import { allCategories, categoriesOf, inCategory } from '../../core/categories';
import { convertHint } from '../../core/formats';
import { getPlatform, type DocumentRecord, type ImportProgress, type PickedFile } from '../../platform';
import { loadPdf } from '../../renderers/pdf/loader';
import { renderCoverPng } from '../../platform/importPdf';
import { useLibrary, useSession } from '../store';
import { copyText } from '../clipboard';
import { pushBack } from '../../core/backStack';
import { MetaDialog } from './MetaDialog';
import { SyncDialog } from './SyncDialog';
import { startAutoSync } from '../sync/auto';

type MenuState = { x: number; y: number; docId: string } | null;
/** 分类上的右键菜单：改名 / 并入 / 删除（B-038） */
type CatMenuState = { x: number; y: number; name: string } | null;

function useCoverUrl(doc: DocumentRecord): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    void getPlatform()
      .then((p) => p.coverUrl(doc))
      .then((u) => {
        if (alive) setUrl(u);
      });
    return () => {
      alive = false;
    };
  }, [doc]);
  return url;
}

function formatDate(ts: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function BookCard({ doc, grid, onOpen, onMenu }: {
  doc: DocumentRecord;
  grid: boolean;
  onOpen: (doc: DocumentRecord) => void;
  onMenu: (e: MouseEvent, doc: DocumentRecord) => void;
}) {
  const cover = useCoverUrl(doc);
  const meta = [doc.author, doc.pageCount ? `${doc.pageCount} 页` : doc.format === 'docx' ? 'DOCX' : '', formatDate(doc.lastReadAt) ? `读于 ${formatDate(doc.lastReadAt)}` : '']
    .filter(Boolean)
    .join(' · ');
  const cats = categoriesOf(doc);
  return (
    <div
      className={`book${grid ? ' book--grid' : ' book--list'}`}
      role="button"
      tabIndex={0}
      onClick={() => onOpen(doc)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(doc);
        }
      }}
      onContextMenu={(e) => onMenu(e, doc)}
    >
      <div className="book__cover">
        {cover ? <img src={cover} alt="" draggable={false} /> : <span className="book__cover-title">{doc.title}</span>}
        {/* 角标只显示主分类；其余分类见右键「书籍信息」，避免封面被贴满 */}
        {cats[0] && <span className="book__cat" title={`分类：${cats.join('、')}`}>{cats[0]}</span>}
        {cats.length > 1 && <span className="book__cat book__cat--more" title={cats.join('、')}>+{cats.length - 1}</span>}
      </div>
      <div className="book__body">
        <div className="book__title" title={doc.title}>{doc.title}</div>
        <div className="book__meta">{meta || (doc.format === 'pdf' ? 'PDF' : 'DOCX')}</div>
      </div>
    </div>
  );
}

export function Home({ onOpenReader }: { onOpenReader: () => void }) {
  const documents = useLibrary((s) => s.documents);
  const loaded = useLibrary((s) => s.loaded);
  const error = useLibrary((s) => s.error);
  const view = useLibrary((s) => s.view);
  const query = useLibrary((s) => s.query);
  const sort = useLibrary((s) => s.sort);
  const open = useSession((s) => s.open);
  const openDict = useSession((s) => s.openDict);
  const prune = useSession((s) => s.prune);
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  /** 导入阶段进度（B-023）：大 DOCX 转换时给出「第几本 · 在做什么 · 百分比」 */
  const [importStage, setImportStage] = useState<ImportProgress | null>(null);
  const [importErrors, setImportErrors] = useState<{ name: string; message: string }[]>([]);
  /** 格式转换指引弹层：只在「导入失败且这格式有得救」时出现 */
  const [formatHelp, setFormatHelp] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [menu, setMenu] = useState<MenuState>(null);
  const [catMenu, setCatMenu] = useState<CatMenuState>(null);
  const [metaDoc, setMetaDoc] = useState<DocumentRecord | null>(null);
  /** 分类改名/并入的输入框（自绘弹层：Tauri 里 window.prompt 不可靠） */
  const [catEdit, setCatEdit] = useState<{ from: string; mode: 'rename' | 'merge' } | null>(null);
  const [catDraft, setCatDraft] = useState('');
  /** 删书二次确认（级联删批注与覆盖层，必须挡住误点） */
  const [deleting, setDeleting] = useState<DocumentRecord | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  /** 换封面：指定页重新渲染（B-005） */
  const [coverFor, setCoverFor] = useState<DocumentRecord | null>(null);
  const [coverPage, setCoverPage] = useState('1');
  const [coverBusy, setCoverBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** 分类筛选：'__all__' 全部，'__none__' 未分类，其余为分类名 */
  const [catFilter, setCatFilter] = useState<string>('__all__');
  /** 同步设置弹层（P4）：地址 / 账号 / 密码 / 立即同步 */
  const [syncOpen, setSyncOpen] = useState(false);

  const { load, setView, setQuery, setSort, clearError, touch } = useLibrary.getState();

  useEffect(() => {
    void load();
  }, [load]);

  // 自动同步（P4）：启动一次、回到前台一次；开关在「同步」弹层里
  useEffect(() => startAutoSync(() => void useLibrary.getState().load()), []);

  // 书架加载完成后，剔除已删除/丢失文档的标签（加载前 documents 为空，不能据此清空会话）
  const loadedFlag = useLibrary((s) => s.loaded);
  useEffect(() => {
    if (loadedFlag) prune(new Set(documents.map((d) => d.id)));
  }, [loadedFlag, documents, prune]);

  const handleImport = useCallback(async (files: PickedFile[]) => {
    if (files.length === 0) return;
    setImporting(true);
    setImportStage(null);
    try {
      const outcome = await useLibrary.getState().importFiles(files, setImportStage);
      setImportErrors(outcome.errors);
      // 有代价的成功（如 DOCX 图片被丢）也要说清楚，不能悄悄吞掉（B-022）
      if (outcome.warnings.length > 0) setNotice(outcome.warnings.join('；'));
    } catch (err) {
      setImportErrors([{ name: '导入', message: err instanceof Error ? err.message : String(err) }]);
    } finally {
      setImporting(false);
      setImportStage(null);
    }
  }, []);

  // 拖拽导入（Windows 由 Tauri 事件提供路径，浏览器回退用 HTML5 drop）
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void getPlatform().then((p) => {
      const off = p.onDragDrop((ev) => {
        if (ev.type === 'over') setDragging(true);
        else if (ev.type === 'leave') setDragging(false);
        else {
          setDragging(false);
          void handleImport(ev.files);
        }
      });
      if (disposed) off();
      else unlisten = off;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [handleImport]);

  const pick = async () => {
    const files = await (await getPlatform()).pickFiles();
    await handleImport(files);
  };

  // Android 分享接收：启动时与回到前台时各扫一次收件箱（桌面端目录不存在，直接返回空）
  useEffect(() => {
    let busy = false;
    let disposed = false;
    const drain = async () => {
      if (busy || disposed) return;
      busy = true;
      try {
        const files = await (await getPlatform()).takeSharedFiles();
        if (files.length > 0 && !disposed) await handleImport(files);
      } catch {
        /* 收件箱不可读不影响书架 */
      } finally {
        busy = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void drain();
    };
    void drain();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [handleImport]);

  const openDoc = (doc: DocumentRecord) => {
    // 右起文档的首页在 PDF 末页
    const startPage = parseSettings(doc.settingsJson).direction === 'rtl' ? doc.pageCount : 1;
    open(doc.id, startPage);
    touch(doc.id);
    onOpenReader();
  };

  /** 书架右键「为此书批注」（B-011）：打开这本书并把意图带过去，由阅读器建/聚焦全书批注 */
  const annotateBook = (doc: DocumentRecord) => {
    useLibrary.getState().setIntent({ docId: doc.id, kind: 'book' });
    open(doc.id, 1);
    touch(doc.id);
    onOpenReader();
  };

  /** 现存的分类（按名称排序）；一本书可以属于多个分类（B-037） */
  const categories = useMemo(() => allCategories(documents), [documents]);

  /** 转换指引：只对「导入失败且这格式有得救」的文件算一次 */
  const formatHint = formatHelp ? convertHint(formatHelp) : null;

  const uncategorized = useMemo(() => documents.filter((d) => categoriesOf(d).length === 0).length, [documents]);

  const filtered = useMemo(() => {
    const byCat =
      catFilter === '__all__'
        ? documents
        : documents.filter((d) => (catFilter === '__none__' ? categoriesOf(d).length === 0 : inCategory(d, catFilter)));
    const q = query.trim().toLowerCase();
    if (!q) return byCat;
    // 分类也参与搜索：分类名往往就是「经部」这类检索词
    return byCat.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.author.toLowerCase().includes(q) ||
        categoriesOf(d).some((name) => name.toLowerCase().includes(q)),
    );
  }, [documents, query, catFilter]);

  // 分类被清空（改名/删书）后回到「全部」，否则会停在一个不存在的分类上看到空书架
  useEffect(() => {
    if (catFilter !== '__all__' && catFilter !== '__none__' && !categories.includes(catFilter)) {
      setCatFilter('__all__');
    }
  }, [categories, catFilter]);

  const closeMenu = () => {
    setMenu(null);
    setCatMenu(null);
  };
  useEffect(() => {
    if (!menu && !catMenu) return;
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', closeMenu);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', closeMenu);
    };
  }, [menu, catMenu]);

  /**
   * Android 返回键：书架上开着弹层 / 右键菜单时先关那一层，别一下退出应用。
   * 用 ref 存最新的关闭链，处理器只登记一次。
   */
  const closeTopRef = useRef<() => boolean>(() => false);
  closeTopRef.current = () => {
    if (catEdit) {
      setCatEdit(null);
      return true;
    }
    if (deleting) {
      setDeleting(null);
      return true;
    }
    if (coverFor) {
      setCoverFor(null);
      return true;
    }
    if (metaDoc) {
      setMetaDoc(null);
      return true;
    }
    if (formatHelp) {
      setFormatHelp(null);
      setCopiedCmd(false);
      return true;
    }
    if (syncOpen) {
      setSyncOpen(false);
      return true;
    }
    if (menu || catMenu) {
      closeMenu();
      return true;
    }
    return false;
  };
  useEffect(() => pushBack(() => closeTopRef.current()), []);

  const submitCategoryEdit = async () => {
    if (!catEdit) return;
    const to = catDraft.trim();
    setCatEdit(null);
    if (to === '') return;
    if (to === catEdit.from) return;
    await useLibrary.getState().renameCategory(catEdit.from, to);
    setCatFilter((current) => (current === catEdit.from ? to : current));
  };

  const removeCategory = async (name: string) => {
    setCatMenu(null);
    await useLibrary.getState().removeCategory(name);
    setCatFilter((current) => (current === name ? '__all__' : current));
  };

  const changeCover = async () => {
    if (!coverFor) return;
    const page = Math.min(Math.max(1, Number.parseInt(coverPage, 10) || 1), coverFor.pageCount || 1);
    setCoverBusy(true);
    try {
      const platform = await getPlatform();      const pdf = await loadPdf(coverFor.id, () => platform.readDocumentBytes(coverFor));
      const png = await renderCoverPng(pdf, page);
      await useLibrary.getState().setCover(coverFor.id, png);
      setCoverFor(null);
      setNotice(`封面已换成第 ${page} 页`);
    } catch (err) {
      setNotice(`换封面失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCoverBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setDelBusy(true);
    try {
      await useLibrary.getState().deleteDocument(deleting.id);
      setDeleting(null);
    } catch (err) {
      setNotice(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDelBusy(false);
    }
  };

  return (
    <div className="home" onDragOver={(e) => e.preventDefault()}>
      <header className="home__bar">
        <div className="brand">笺注</div>
        <input
          className="input home__search"
          type="search"
          placeholder="搜索书名或作者"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索书名或作者"
        />
        <select className="input" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="排序">
          <option value="lastRead">最近阅读</option>
          <option value="created">导入时间</option>
          <option value="title">书名</option>
        </select>
        <div className="seg" role="group" aria-label="视图">
          <button type="button" className={`seg__btn${view === 'grid' ? ' seg__btn--on' : ''}`} onClick={() => setView('grid')} title="网格">▦</button>
          <button type="button" className={`seg__btn${view === 'list' ? ' seg__btn--on' : ''}`} onClick={() => setView('list')} title="列表">☰</button>
        </div>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => {
            openDict();
            onOpenReader();
          }}
          title="自输词典"
        >
          词典
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => setSyncOpen(true)}
          title="同步：批注 / 笔记 / 补字走 WebDAV 在设备之间对齐"
        >
          同步
        </button>
        <button type="button" className="btn btn--primary" onClick={() => void pick()} disabled={importing}>
          {importing ? '导入中…' : '导入'}
        </button>
      </header>

      {(error || importErrors.length > 0) && (
        <div className="notice notice--error home__notice" role="alert">
          {error && <span>{error}</span>}
          {importErrors.map((e) => (
            <span key={e.name}>
              {e.name}：{e.message}
            </span>
          ))}
          {importErrors.some((e) => convertHint(e.name) !== null) && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => setFormatHelp(importErrors.find((e) => convertHint(e.name) !== null)!.name)}
            >
              怎么转换？
            </button>
          )}
          <button type="button" className="btn btn--ghost" onClick={() => { clearError(); setImportErrors([]); }}>
            关闭
          </button>
        </div>
      )}
      {notice && (
        <div className="notice home__notice" role="status">
          <span>{notice}</span>
          <button type="button" className="btn btn--ghost" onClick={() => setNotice(null)}>知道了</button>
        </div>
      )}

      {categories.length > 0 && (
        <div className="shelf-cats" role="group" aria-label="按分类筛选">
          <button
            type="button"
            className={`chip${catFilter === '__all__' ? ' chip--on' : ''}`}
            onClick={() => setCatFilter('__all__')}
          >
            全部<span className="chip__n">{documents.length}</span>
          </button>
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              className={`chip${catFilter === c ? ' chip--on' : ''}`}
              title="点击筛选；右键可改名、并入其它分类或删除"
              onClick={() => setCatFilter(c)}
              onContextMenu={(e) => {
                e.preventDefault();
                setCatMenu({ x: e.clientX, y: e.clientY, name: c });
              }}
            >
              {c}
              <span className="chip__n">{documents.filter((d) => inCategory(d, c)).length}</span>
            </button>
          ))}
          {uncategorized > 0 && (
            <button
              type="button"
              className={`chip${catFilter === '__none__' ? ' chip--on' : ''}`}
              onClick={() => setCatFilter('__none__')}
            >
              未分类<span className="chip__n">{uncategorized}</span>
            </button>
          )}
        </div>
      )}

      <main className={`shelf${view === 'list' ? ' shelf--list' : ''}`}>
        {!loaded && <div className="notice">正在读取书架…</div>}
        {loaded && documents.length === 0 && (
          <div className="empty">
            <div className="empty__mark" aria-hidden="true">
              <svg viewBox="0 0 104 124" fill="none">
                <g stroke="currentColor" strokeWidth="1.1">
                  <rect x="18" y="12" width="17" height="100" rx="1.5" transform="rotate(-1.2 18 12)" />
                  <rect x="43" y="9" width="17" height="104" rx="1.5" />
                  <rect x="68" y="12" width="17" height="100" rx="1.5" transform="rotate(1.2 68 12)" />
                  <path d="M18 62h17M43 58h17M68 62h17" strokeWidth="1.6" opacity="0.7" />
                  <path d="M43 34h17M43 82h17" strokeWidth="1.6" opacity="0.7" />
                </g>
                <g stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.85">
                  <path d="M10 30h84" />
                  <path d="M10 94h84" />
                </g>
                <circle cx="10" cy="30" r="2.6" fill="currentColor" />
                <circle cx="94" cy="30" r="2.6" fill="currentColor" />
                <circle cx="10" cy="94" r="2.6" fill="currentColor" />
                <circle cx="94" cy="94" r="2.6" fill="currentColor" />
              </svg>
            </div>
            <div className="empty__title">书架还是空的</div>
            <div className="empty__hint">导入 PDF 或 DOCX 开始阅读；也可以把文件直接拖进窗口。</div>
            <button type="button" className="btn btn--primary" onClick={() => void pick()}>
              导入文件
            </button>
          </div>
        )}
        {loaded && documents.length > 0 && filtered.length === 0 && (
          <div className="notice">
            {query.trim() ? '没有匹配的书' : '这个分类下还没有书'}
          </div>
        )}
        {filtered.map((doc) => (
          <BookCard key={doc.id} doc={doc} grid={view === 'grid'} onOpen={openDoc} onMenu={(e, d) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, docId: d.id }); }} />
        ))}
      </main>

      {dragging && <div className="drop-overlay">松开以导入</div>}
      {importing && (
        <div className="drop-overlay drop-overlay--busy">
          <div className="drop-overlay__stage">
            {importStage
              ? `${importStage.total > 1 ? `第 ${importStage.index}/${importStage.total} 本 · ` : ''}${importStage.stage} ${importStage.percent}%`
              : '正在导入…'}
          </div>
          {importStage && (
            <>
              <div className="drop-overlay__file">{importStage.fileName}</div>
              <div className="drop-overlay__bar">
                <span style={{ width: `${Math.min(100, Math.max(2, importStage.percent))}%` }} />
              </div>
            </>
          )}
        </div>
      )}

      {menu && (
        <div className="menu" style={{ left: menu.x, top: menu.y }} role="menu">
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              const doc = documents.find((d) => d.id === menu.docId);
              closeMenu();
              if (doc) openDoc(doc);
            }}
          >
            打开
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              const doc = documents.find((d) => d.id === menu.docId);
              closeMenu();
              if (doc) annotateBook(doc);
            }}
          >
            为此书批注
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              const doc = documents.find((d) => d.id === menu.docId);
              closeMenu();
              if (doc) setMetaDoc(doc);
            }}
          >
            书籍信息
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            disabled={documents.find((d) => d.id === menu.docId)?.format !== 'pdf'}
            title="用某一页重新渲染封面（只改应用内的封面，不动原件）"
            onClick={() => {
              const doc = documents.find((d) => d.id === menu.docId);
              closeMenu();
              if (!doc) return;
              setCoverPage('1');
              setCoverFor(doc);
            }}
          >
            换封面
          </button>
          <button
            type="button"
            className="menu__item menu__item--danger"
            role="menuitem"
            onClick={() => {
              const doc = documents.find((d) => d.id === menu.docId);
              closeMenu();
              if (doc) setDeleting(doc);
            }}
          >
            从书架删除
          </button>
        </div>
      )}

      {catMenu && (
        <div className="menu" style={{ left: catMenu.x, top: catMenu.y }} role="menu">
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              setCatDraft(catMenu.name);
              setCatEdit({ from: catMenu.name, mode: 'rename' });
              setCatMenu(null);
            }}
          >
            重命名
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              setCatDraft('');
              setCatEdit({ from: catMenu.name, mode: 'merge' });
              setCatMenu(null);
            }}
          >
            并入其它分类…
          </button>
          <button
            type="button"
            className="menu__item menu__item--danger"
            role="menuitem"
            onClick={() => void removeCategory(catMenu.name)}
          >
            删除这个分类（书保留）
          </button>
        </div>
      )}

      {catEdit && (
        <div className="meta-dialog" role="dialog" aria-label="分类">
          <div className="meta-dialog__box meta-dialog__box--narrow">
            <header className="meta-dialog__bar">
              <span className="meta-dialog__title">{catEdit.mode === 'rename' ? `重命名「${catEdit.from}」` : `把「${catEdit.from}」并入`}</span>
              <button type="button" className="btn btn--ghost" onClick={() => setCatEdit(null)}>关闭</button>
            </header>
            <div className="meta-dialog__body">
              <label className="meta-dialog__field">
                <span>{catEdit.mode === 'rename' ? '新名称' : '目标分类'}</span>
                <input
                  className="input"
                  type="text"
                  autoFocus
                  value={catDraft}
                  list="home-cat-names"
                  placeholder={catEdit.mode === 'rename' ? '如：经学' : '填一个已有分类名，或新名字'}
                  onChange={(e) => setCatDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitCategoryEdit();
                  }}
                />
              </label>
              <datalist id="home-cat-names">
                {categories.filter((c) => c !== catEdit.from).map((c) => <option key={c} value={c} />)}
              </datalist>
              <p className="meta-dialog__note">改名会作用到这个分类下的所有书；并入后原分类消失。书本身不受影响。</p>
            </div>
            <footer className="meta-dialog__foot">
              <span className="meta-dialog__hint">只改标签，不动文件</span>
              <button type="button" className="btn" onClick={() => setCatEdit(null)}>取消</button>
              <button type="button" className="btn btn--primary" disabled={catDraft.trim() === ''} onClick={() => void submitCategoryEdit()}>
                确定
              </button>
            </footer>
          </div>
        </div>
      )}

      {formatHint && (
        <div className="meta-dialog" role="dialog" aria-label="格式转换指引">
          <div className="meta-dialog__box">
            <header className="meta-dialog__bar">
              <span className="meta-dialog__title">怎么转换成 PDF</span>
              <button type="button" className="btn btn--ghost" onClick={() => { setFormatHelp(null); setCopiedCmd(false); }}>
                关闭
              </button>
            </header>
            <div className="meta-dialog__body">
              <p className="meta-dialog__note">{formatHelp}：{formatHint.reason}</p>
              <ol className="convert-steps">
                {formatHint.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {formatHint.command !== '' && (
                <div className="convert-cmd">
                  <code className="convert-cmd__code">{formatHint.command}</code>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={() => {
                      // 剪贴板在非安全上下文里会抛：copyText 内部有兜底，失败就保持「复制命令」
                      void copyText(formatHint.command).then(setCopiedCmd);
                    }}
                  >
                    {copiedCmd ? '已复制' : '复制命令'}
                  </button>
                </div>
              )}
              <p className="meta-dialog__note">
                推荐工具：{formatHint.tool}。转换在本机完成——笺注不联网、不上传文件，也不会替你下载工具。
              </p>
            </div>
            <footer className="meta-dialog__foot">
              <span className="meta-dialog__hint">转换后把 PDF 拖回书架即可</span>
              <button type="button" className="btn" onClick={() => { setFormatHelp(null); setCopiedCmd(false); }}>
                知道了
              </button>
            </footer>
          </div>
        </div>
      )}

      {deleting && (
        <div className="meta-dialog" role="dialog" aria-label="删除书籍">
          <div className="meta-dialog__box meta-dialog__box--narrow">
            <header className="meta-dialog__bar">
              <span className="meta-dialog__title">从书架删除</span>
              <button type="button" className="btn btn--ghost" onClick={() => setDeleting(null)}>关闭</button>
            </header>
            <div className="meta-dialog__body">
              <p className="meta-dialog__warn">
                将删除《{deleting.title}》以及它的全部批注、链接、手绘与贴图，应用内的原件副本一并清除。
              </p>
              <p className="meta-dialog__note">你磁盘上原来那份文件不受影响。此操作不可撤销。</p>
            </div>
            <footer className="meta-dialog__foot">
              <span className="meta-dialog__hint">{deleting.format === 'pdf' ? 'PDF' : 'DOCX'}</span>
              <button type="button" className="btn" onClick={() => setDeleting(null)}>取消</button>
              <button type="button" className="btn btn--danger" disabled={delBusy} onClick={() => void confirmDelete()}>
                {delBusy ? '删除中…' : '确认删除'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {coverFor && (
        <div className="meta-dialog" role="dialog" aria-label="换封面">
          <div className="meta-dialog__box meta-dialog__box--narrow">
            <header className="meta-dialog__bar">
              <span className="meta-dialog__title">换封面</span>
              <button type="button" className="btn btn--ghost" onClick={() => setCoverFor(null)}>关闭</button>
            </header>
            <div className="meta-dialog__body">
              <label className="meta-dialog__field">
                <span>取第几页</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={coverFor.pageCount || 1}
                  value={coverPage}
                  autoFocus
                  onChange={(e) => setCoverPage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void changeCover();
                  }}
                />
              </label>
              <p className="meta-dialog__note">
                共 {coverFor.pageCount} 页。封面只用于书架，按 160px 宽渲染，不改动 PDF 本身。
              </p>
            </div>
            <footer className="meta-dialog__foot">
              <span className="meta-dialog__hint">源文件只读</span>
              <button type="button" className="btn" onClick={() => setCoverFor(null)}>取消</button>
              <button type="button" className="btn btn--primary" disabled={coverBusy} onClick={() => void changeCover()}>
                {coverBusy ? '生成中…' : '生成封面'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {metaDoc && (
        <MetaDialog
          doc={metaDoc}
          categories={categories}
          onSave={(patch) => void useLibrary.getState().updateMeta(metaDoc.id, patch)}
          onClose={() => setMetaDoc(null)}
        />
      )}

      {syncOpen && (
        <SyncDialog
          onClose={() => setSyncOpen(false)}
          onApplied={() => void useLibrary.getState().load()}
        />
      )}
    </div>
  );
}
