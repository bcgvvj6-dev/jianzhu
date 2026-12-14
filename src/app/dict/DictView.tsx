/**
 * 自输词典页：字 / 词 / 句式三类，字词按拼音首字母（A–Z）分组，句式按类型分组。
 * 与文档无关，独立标签页打开；不改动任何书籍与批注数据。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DICT_KINDS,
  PATTERN_TYPES,
  emptyDraft,
  filterEntries,
  groupEntries,
  validateDraft,
  type DictDraft,
  type DictEntry,
  type DictKind,
  type InitialResolver,
  type PatternType,
} from '../../core/dictionary';
import {
  entriesToCsv,
  entriesToJson,
  exportFileName,
  formatOfFileName,
  mergeEntries,
  parseEntriesCsv,
  parseEntriesJson,
  type DictFileFormat,
} from '../../core/dictIo';
import { plainText } from '../../core/markdown';
import type { Theme } from '../../core/settings';
import { loadAppTheme } from '../theme';
import { getPlatform } from '../../platform';
import { newId } from '../../platform/types';
import { draftFor, useDictionary } from '../store';
import { effectiveDictTheme, loadDictTheme, saveDictTheme } from './dictTheme';
import { initialOfEntry, preloadPinyin } from './pinyin';

/** 编辑面板：新建（entry 为 null）或修改 */
function DictEditor({
  entry,
  initial,
  onClose,
}: {
  entry: DictEntry | null;
  initial: DictDraft;
  onClose: () => void;
}) {
  const save = useDictionary((s) => s.save);
  const remove = useDictionary((s) => s.remove);
  const [draft, setDraft] = useState<DictDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 删除需二次确认（Tauri 的窗口里 window.confirm 不可靠） */
  const [confirming, setConfirming] = useState(false);
  /** 指向该词条的批注链接数（B-043）：删除前提示，避免事后发现一片灰 */
  const [linkCount, setLinkCount] = useState<number | null>(null);
  const [linkDocs, setLinkDocs] = useState(0);
  const [checking, setChecking] = useState(false);

  const patch = (next: Partial<DictDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  /**
   * 切到「字」类时立刻收成一字（B-103）：以前要等按保存才报「「字」只能填一个字」，
   * 报错来得太晚。这里不静默截断，而是保留首字并说明一句——用户知道发生了什么。
   */
  const [trimmed, setTrimmed] = useState(false);
  const changeKind = (kind: DictKind) => {
    const tooLong = kind === 'char' && [...draft.term].length > 1;
    setTrimmed(tooLong);
    patch({
      kind,
      patternType: kind === 'pattern' ? (draft.patternType ?? 'judge') : null,
      term: tooLong ? [...draft.term][0]! : draft.term,
    });
  };

  const submit = async () => {
    const message = validateDraft(draft);
    if (message) {
      setError(message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await save(draft, entry?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const del = async () => {
    if (!entry) return;
    if (!confirming) {
      // 先数一遍有多少批注链接指向它（B-043）：删除前告知，免得事后才发现链接变灰
      setChecking(true);
      try {
        const links = await (await getPlatform()).listLinksToDict(entry.id);
        setLinkCount(links.length);
        setLinkDocs(new Set(links.map((l) => l.docId)).size);
      } catch {
        setLinkCount(0);
        setLinkDocs(0);
      } finally {
        setChecking(false);
      }
      setConfirming(true);
      return;
    }
    setBusy(true);
    try {
      await remove(entry.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="meta-dialog" role="dialog" aria-label={entry ? '编辑词条' : '新增词条'}>
      <div className="meta-dialog__box">
        <header className="meta-dialog__bar">
          <span className="meta-dialog__title">{entry ? '编辑词条' : '新增词条'}</span>
          <button type="button" className="btn btn--ghost" onClick={onClose}>关闭</button>
        </header>

        <div className="meta-dialog__body dict-editor__body">
          <label className="meta-dialog__field">
            <span>类别</span>
            <select
              className="input"
              value={draft.kind}
              onChange={(e) => changeKind(e.target.value as DictKind)}
            >
              {DICT_KINDS.map((k) => (
                <option key={k.value} value={k.value}>{k.label}</option>
              ))}
            </select>
          </label>

          {draft.kind === 'pattern' && (
            <label className="meta-dialog__field">
              <span>句式</span>
              <select
                className="input"
                value={draft.patternType ?? 'judge'}
                onChange={(e) => patch({ patternType: e.target.value as PatternType })}
              >
                {PATTERN_TYPES.map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </select>
            </label>
          )}

          <label className="meta-dialog__field">
            <span>内容</span>
            {/* 提示要落在输入框**下方**：与输入框同排会被挤成一条竖着的字（B-103） */}
            <span className="meta-dialog__control">
              <input
                className="input"
                type="text"
                // 「字」类只收一个字：在输入这一层就挡住，别让人写完一整条再被驳回
                maxLength={draft.kind === 'char' ? 1 : undefined}
                value={draft.term}
                placeholder={draft.kind === 'char' ? '一个字' : draft.kind === 'word' ? '两个字以上' : '句式，如「……者……也」'}
                onChange={(e) => {
                  setTrimmed(false);
                  patch({ term: e.target.value });
                }}
              />
              {draft.kind === 'char' && (
                <span className="field__hint">
                  {trimmed ? '「字」只收一个字，已保留首字；要收整词请切到「词」。' : '「字」类只收一个字。'}
                </span>
              )}
            </span>
          </label>

          {draft.kind !== 'pattern' && (
            <label className="meta-dialog__field">
              <span>拼音</span>
              <input
                className="input"
                type="text"
                value={draft.pinyin}
                placeholder="可留空，按首字自动归组"
                onChange={(e) => patch({ pinyin: e.target.value })}
              />
            </label>
          )}

          <label className="meta-dialog__field dict-editor__field--stack">
            <span>释义</span>
            <textarea
              className="input"
              rows={4}
              value={draft.noteMd}
              placeholder="释义、用法或按语"
              onChange={(e) => patch({ noteMd: e.target.value })}
            />
          </label>

          <label className="meta-dialog__field dict-editor__field--stack">
            <span>例句</span>
            <textarea
              className="input"
              rows={3}
              value={draft.example}
              placeholder="例句或出处"
              onChange={(e) => patch({ example: e.target.value })}
            />
          </label>

          {error && <div className="notice notice--error dict-editor__error">{error}</div>}
          {confirming && linkCount !== null && linkCount > 0 && (
            <div className="notice dict-editor__warn">
              有 {linkCount} 处批注链接（分布在 {linkDocs} 本书）指向这个词条，删除后这些链接会变灰失效；
              批注与笔记本身不受影响。
            </div>
          )}
        </div>

        <footer className="meta-dialog__foot">
          {entry ? (
            <button
              type="button"
              className={`btn btn--ghost dict-editor__del${confirming ? ' dict-editor__del--on' : ''}`}
              onClick={() => void del()}
              disabled={busy || checking}
            >
              {checking
                ? '检查链接…'
                : confirming
                  ? linkCount
                    ? `确认删除（${linkCount} 处链接失效）`
                    : '确认删除'
                  : '删除'}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="button" className="btn btn--primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </button>
        </footer>
      </div>
    </div>
  );
}

export function DictView({ onBack }: { onBack: () => void }) {
  const entries = useDictionary((s) => s.entries);
  const loaded = useDictionary((s) => s.loaded);
  const load = useDictionary((s) => s.load);
  const importMany = useDictionary((s) => s.importMany);
  const focusId = useDictionary((s) => s.focusId);
  const setFocus = useDictionary((s) => s.focus);
  const [kind, setKind] = useState<DictKind>('char');
  const [query, setQuery] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ entry: DictEntry | null; initial: DictDraft } | null>(null);
  /** 从批注链接跳进来时要闪一下的词条，1.6s 后自然消失 */
  const [flashId, setFlashId] = useState<string | null>(null);
  /** 词库到位后换一个首字母解析器，触发重排（启发式对个别字会错） */
  const [resolveInitial, setResolveInitial] = useState<InitialResolver>(() => initialOfEntry);
  /** 右上「⋯」菜单（导入导出） */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /** 词典主题：null = 跟随最近一次阅读（B-028） */
  const [theme, setTheme] = useState<Theme | null>(loadDictTheme);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const shownTheme = effectiveDictTheme(theme);
  // 词典自己选了「夜读」：整块界面转深色（打在 <html> 上，理由同 Reader）
  useEffect(() => {
    if (shownTheme !== 'night') return;
    document.documentElement.dataset.theme = 'dark';
    return () => {
      document.documentElement.dataset.theme = loadAppTheme();
    };
  }, [shownTheme]);

  /**
   * 菜单：点别处 / 按 Esc 收起。
   *
   * 这里必须用 pointerdown 而不是 click：菜单是由 click 打开的，而 React 18 会在
   * 离散事件里同步刷新副作用——用 click 注册会赶在这一次 click 冒泡到 window 之前
   * 就挂上监听，于是刚打开就被自己关掉。
   *
   * 但 pointerdown 比 click 早：点菜单项时，pointerdown 先到 window 把菜单卸载，
   * 随后的 click 就落在空气里——「点了没反应」。所以菜单内部的按下要放过，
   * 判定用 ref 里的节点（事件冒泡到 window 时元素仍在文档里）。
   */
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  useEffect(() => {
    if (loaded) return;
    void load().catch((err: unknown) => setLoadError(err instanceof Error ? err.message : String(err)));
  }, [loaded, load]);

  // 批注链接跳转过来：切到该词条所属类别、清掉筛选，滚到它并闪一下
  useEffect(() => {
    if (!focusId || !loaded) return;
    const entry = entries.find((e) => e.id === focusId);
    setFocus(null);
    if (!entry) return;
    setKind(entry.kind);
    setQuery('');
    setFlashId(entry.id);
    // 等这一帧的重排落地再滚，否则元素还在旧分组里
    const scroll = requestAnimationFrame(() => {
      document.getElementById(`dict-entry-${entry.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    const timer = setTimeout(() => setFlashId(null), 1600);
    return () => {
      cancelAnimationFrame(scroll);
      clearTimeout(timer);
    };
  }, [focusId, loaded, entries, setFocus]);

  useEffect(() => {
    let alive = true;
    void preloadPinyin().then(() => {
      if (alive) setResolveInitial(() => (entry: Pick<DictEntry, 'term' | 'pinyin'>) => initialOfEntry(entry));
    });
    return () => {
      alive = false;
    };
  }, []);

  const searching = query.trim() !== '';
  const groups = useMemo(() => {
    const matched = filterEntries(entries, query);
    // 搜索时跨类别（搜「训诂」不该因为在句式页就搜不到），无搜索时只看当前类别
    const kinds: DictKind[] = searching ? DICT_KINDS.map((k) => k.value) : [kind];
    return kinds.flatMap((k) => {
      const list = groupEntries(matched, k, resolveInitial);
      if (kinds.length === 1) return list;
      const prefix = DICT_KINDS.find((item) => item.value === k)?.label ?? '';
      return list.map((group) => ({ ...group, key: `${k}:${group.key}`, label: `${prefix} · ${group.label}` }));
    });
  }, [entries, query, kind, resolveInitial, searching]);

  const counts = useMemo(() => {
    const map = new Map<DictKind, number>();
    for (const entry of entries) map.set(entry.kind, (map.get(entry.kind) ?? 0) + 1);
    return map;
  }, [entries]);

  const total = groups.reduce((sum, group) => sum + group.entries.length, 0);

  /** 导出：JSON 保真备份，CSV 便于用表格软件维护（B-027） */
  const exportAs = (format: DictFileFormat) => {
    setMenu(null);
    const text = format === 'csv' ? entriesToCsv(entries) : entriesToJson(entries);
    const blob = new Blob([text], {
      type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = exportFileName(format, new Date());
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setNotice(`已导出 ${entries.length} 条（${format.toUpperCase()}）`);
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      const options = { now: Date.now(), makeId: () => newId() };
      const parsed =
        formatOfFileName(file.name) === 'csv' ? parseEntriesCsv(text, options) : parseEntriesJson(text, options);
      const outcome = mergeEntries(entries, parsed.entries, [], parsed.invalid);
      await importMany(outcome.added);
      const parts = [`新增 ${outcome.added.length} 条`];
      if (outcome.duplicates > 0) parts.push(`跳过重复 ${outcome.duplicates} 条`);
      if (outcome.invalid > 0) parts.push(`忽略坏行 ${outcome.invalid} 行`);
      setNotice(`导入完成：${parts.join('，')}`);
    } catch (err) {
      setNotice(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const pickTheme = (next: Theme | null) => {
    setTheme(next);
    saveDictTheme(next);
    setMenu(null);
  };

  return (
    <div className={`dict dict--${shownTheme}`}>
      <header className="dict__bar">
        <button type="button" className="btn btn--ghost" onClick={onBack} title="返回书架" aria-label="返回书架">
          ‹ 书架
        </button>
        <div className="dict__title">词典</div>
        <input
          className="input dict__search"
          type="search"
          value={query}
          placeholder="搜索词条、拼音、释义"
          aria-label="搜索词条"
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => setEditing({ entry: null, initial: emptyDraft(kind) })}
        >
          ＋ 新增
        </button>
        <button
          type="button"
          className="btn btn--ghost dict__more"
          aria-label="更多操作"
          aria-expanded={menu !== null}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenu(menu ? null : { x: rect.right - 160, y: rect.bottom + 6 });
          }}
        >
          ⋯
        </button>
      </header>

      <div className="dict__segs">
        <div className="seg dict__seg" role="group" aria-label="词条类别">
          {DICT_KINDS.map((item) => (
            <button
              key={item.value}
              type="button"
              className={`seg__btn dict__seg-btn${kind === item.value ? ' seg__btn--on' : ''}`}
              aria-pressed={kind === item.value}
              onClick={() => setKind(item.value)}
            >
              {item.label}
              <span className="dict__count">{counts.get(item.value) ?? 0}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn--ghost dict__theme"
          title={theme === null ? '跟随最近阅读的主题' : `已固定：${theme === 'night' ? '夜读' : '纸白'}`}
          onClick={() => {
            // 单击在「跟随 / 夜读 / 纸白」间轮转，免得再去菜单里找
            const next = theme === null ? 'night' : theme === 'night' ? 'paper' : null;
            pickTheme(next);
          }}
        >
          {theme === null ? `主题·跟随（${shownTheme === 'night' ? '夜' : '纸'}）` : theme === 'night' ? '主题·夜读' : '主题·纸白'}
        </button>
      </div>

      {notice && (
        <div className="dict__notice-bar" role="status">
          <span>{notice}</span>
          <button type="button" className="btn btn--ghost" onClick={() => setNotice(null)}>知道了</button>
        </div>
      )}

      <main className="dict__body">
        {loadError && <div className="notice notice--error dict__notice">读取词典失败：{loadError}</div>}
        {!loaded && !loadError && <div className="notice dict__notice">正在读取词典…</div>}

        {loaded && total === 0 && (
          <div className="empty dict__empty">
            <div className="empty__title">{query.trim() ? '没有匹配的词条' : '这一类还没有词条'}</div>
            <div className="empty__hint">
              {query.trim() ? '换个字试试，或清空搜索框。' : '点右上「＋ 新增」，记下第一条。'}
            </div>
          </div>
        )}

        {groups.map((group) => (
          <section className="dict__group" key={group.key}>
            <h3 className="dict__group-head">{group.label}</h3>
            {group.entries.map((entry) => (
              <article
                key={entry.id}
                id={`dict-entry-${entry.id}`}
                className={`dict__entry${flashId === entry.id ? ' dict__entry--flash' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => setEditing({ entry, initial: draftFor(entry, entry.kind) })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setEditing({ entry, initial: draftFor(entry, entry.kind) });
                  }
                }}
              >
                <div className="dict__entry-head">
                  <span className="dict__term">{entry.term}</span>
                  {entry.pinyin && <span className="dict__pinyin">{entry.pinyin}</span>}
                  {entry.kind === 'pattern' && entry.patternType && (
                    <span className="dict__tag">
                      {PATTERN_TYPES.find((p) => p.value === entry.patternType)?.label ?? '其他'}
                    </span>
                  )}
                </div>
                {entry.noteMd && <p className="dict__note">{plainText(entry.noteMd, 140)}</p>}
                {entry.example && <p className="dict__example">{entry.example}</p>}
              </article>
            ))}
          </section>
        ))}
      </main>

      {editing && (
        <DictEditor
          entry={editing.entry}
          initial={editing.initial}
          onClose={() => setEditing(null)}
        />
      )}

      {menu && (
        <div className="menu" ref={menuRef} style={{ left: menu.x, top: menu.y }} role="menu">
          <button type="button" className="menu__item" role="menuitem" onClick={() => exportAs('json')}>
            导出 JSON（备份）
          </button>
          <button type="button" className="menu__item" role="menuitem" onClick={() => exportAs('csv')}>
            导出 CSV（可用表格改）
          </button>
          <button
            type="button"
            className="menu__item"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              fileRef.current?.click();
            }}
          >
            导入 JSON / CSV…
          </button>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept=".json,.csv,application/json,text/csv"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void importFile(file);
        }}
      />
    </div>
  );
}
