/**
 * 设链接面板：把笔记里选中的文字指向别处（D-023 / D-051 / B-018）。
 *
 * 三种定位方式：
 * - 按页：最稳，永远能用；
 * - 按节：存 `section` 锚点，目录改了也能跟着走（PDF 目标，且该 PDF 有可读目录）；
 * - 按批注：借目标文档里已有的文字批注当靶子，存 `pdf` / `cfi` 文本级锚点——
 *   用户不必手打页码，也能指到「某一段话」而不是「某一页」。
 *
 * 同书内的链接（「见上文某节」）也允许：目标列表里第一项就是本书。
 */
import { useEffect, useMemo, useState } from 'react';
import { parseAnchor, serializeAnchor, type Anchor } from '../../core/anchor';
import { DICT_KINDS, filterEntries, type DictKind } from '../../core/dictionary';
import type { LinkTargetKind } from '../../core/links';
import { getPlatform, type DocumentRecord } from '../../platform';
import { loadPdf } from '../../renderers/pdf/loader';
import { loadOutline, type OutlineItem } from '../../renderers/pdf/outline';
import { useDictionary } from '../store';

interface Target {
  label: string;
  targetKind: LinkTargetKind;
  targetDocId: string;
  targetAnchorJson: string;
}

interface Props {
  label: string;
  currentDocId: string;
  documents: readonly DocumentRecord[];
  onSave: (target: Target) => string | null;
  onClose: () => void;
}

const KIND_LABEL: Record<DictKind, string> = { char: '字', word: '词', pattern: '句式' };

/** 定位方式：页 / 节 / 文本（借目标文档的现成批注） */
type LocateMode = 'page' | 'section' | 'text';

interface TextTarget {
  id: string;
  anchorJson: string;
  caption: string;
}

/** 批注锚点 → 一句人话；不是文本锚点返回 null（页/书/节批注不能当文本级靶子） */
function captionOf(annotation: { anchorJson: string; quoteText: string }): string | null {
  const anchor: Anchor | null = parseAnchor(annotation.anchorJson);
  if (!anchor) return null;
  if (anchor.kind === 'pdf') return `第 ${anchor.page} 页 · ${annotation.quoteText.slice(0, 24)}`;
  if (anchor.kind === 'cfi') return `正文 · ${annotation.quoteText.slice(0, 24)}`;
  return null;
}

export function LinkPanel({ label, currentDocId, documents, onSave, onClose }: Props) {
  const entries = useDictionary((s) => s.entries);
  const loaded = useDictionary((s) => s.loaded);
  const loadDict = useDictionary((s) => s.load);

  /**
   * 本书排在最后：跨文献引用是绝大多数情况，默认目标应当是另一本书；
   * 「见本书某节」要选一下，但也只是往下挪一格。
   */
  const targets = useMemo(
    () => [...documents].sort((a, b) => (a.id === currentDocId ? 1 : b.id === currentDocId ? -1 : 0)),
    [documents, currentDocId],
  );
  const [kind, setKind] = useState<LinkTargetKind>('doc');
  const [targetDocId, setTargetDocId] = useState(
    () => targets.find((d) => d.id !== currentDocId)?.id ?? targets[0]?.id ?? '',
  );
  const [mode, setMode] = useState<LocateMode>('page');
  const [page, setPage] = useState('1');
  const [sectionIndex, setSectionIndex] = useState<number | null>(null);
  const [toc, setToc] = useState<OutlineItem[]>([]);
  const [tocLoading, setTocLoading] = useState(false);
  const [textTargets, setTextTargets] = useState<TextTarget[]>([]);
  const [textLoading, setTextLoading] = useState(false);
  const [textId, setTextId] = useState('');
  const [dictQuery, setDictQuery] = useState('');
  const [entryId, setEntryId] = useState('');
  const [reason, setReason] = useState<string | null>(null);

  const targetDoc = targets.find((d) => d.id === targetDocId) ?? null;
  const isDocxTarget = targetDoc?.format === 'docx';

  // 词典可能还没读过（本次会话没开过词典标签）
  useEffect(() => {
    if (!loaded) void loadDict().catch(() => undefined);
  }, [loaded, loadDict]);

  const dictOptions = useMemo(() => filterEntries(entries, dictQuery), [entries, dictQuery]);
  const currentEntry = entries.find((e) => e.id === entryId) ?? null;

  // 目标文档目录：按节模式要用它，按页模式只用它把页码填对
  useEffect(() => {
    if (kind !== 'doc' || !targetDoc) return;
    if (targetDoc.format === 'docx') {
      setToc([]);
      setTocLoading(false);
      return;
    }
    let alive = true;
    setToc([]);
    setTocLoading(true);
    (async () => {
      const platform = await getPlatform();
      const pdf = await loadPdf(targetDoc.id, () => platform.readDocumentBytes(targetDoc));
      const items = await loadOutline(pdf);
      if (!alive) return;
      setToc(items);
      setTocLoading(false);
    })().catch(() => {
      if (alive) setTocLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [kind, targetDoc]);

  // 文本级目标：把目标文档里已有的文字批注列出来当靶子
  useEffect(() => {
    if (kind !== 'doc' || mode !== 'text' || !targetDoc) return;
    let alive = true;
    setTextLoading(true);
    setTextTargets([]);
    setTextId('');
    (async () => {
      const platform = await getPlatform();
      const list = await platform.listAnnotations(targetDoc.id);
      if (!alive) return;
      const options: TextTarget[] = [];
      for (const annotation of list) {
        const caption = captionOf(annotation);
        if (caption) options.push({ id: annotation.id, anchorJson: annotation.anchorJson, caption });
      }
      setTextTargets(options);
      setTextLoading(false);
    })().catch(() => {
      if (alive) setTextLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [kind, mode, targetDoc]);

  const switchDoc = (id: string) => {
    setTargetDocId(id);
    setPage('1');
    setSectionIndex(null);
    setTextId('');
    setReason(null);
  };

  const submit = () => {
    if (kind === 'dict') {
      if (!entryId) {
        setReason('请选择一个词条');
        return;
      }
      const error = onSave({
        label,
        targetKind: 'dict',
        targetDocId: '',
        targetAnchorJson: serializeAnchor({ kind: 'dict', entryId }),
      });
      if (error) setReason(error);
      return;
    }

    if (mode === 'section') {
      if (sectionIndex === null) {
        setReason('请选择目标章节');
        return;
      }
      const error = onSave({
        label,
        targetKind: 'doc',
        targetDocId,
        targetAnchorJson: serializeAnchor({ kind: 'section', tocIndex: sectionIndex }),
      });
      if (error) setReason(error);
      return;
    }

    if (mode === 'text') {
      const picked = textTargets.find((t) => t.id === textId);
      if (!picked) {
        setReason('请选择一条目标批注');
        return;
      }
      const error = onSave({
        label,
        targetKind: 'doc',
        targetDocId,
        targetAnchorJson: picked.anchorJson,
      });
      if (error) setReason(error);
      return;
    }

    const n = Number.parseInt(page, 10);
    if (!Number.isFinite(n) || n < 1) {
      setReason('请填写目标页码');
      return;
    }
    const error = onSave({
      label,
      targetKind: 'doc',
      targetDocId,
      targetAnchorJson: serializeAnchor({ kind: 'page', page: n }),
    });
    if (error) setReason(error);
  };

  const maxPage = targetDoc?.pageCount ?? 0;
  const canSubmit =
    kind === 'dict' ? entryId !== '' : targets.length > 0 && (mode !== 'section' || sectionIndex !== null);

  /** 按节模式对 DOCX 目标不可用：目录要从正文解析，面板里不该为此读整本 docx */
  const sectionDisabled = isDocxTarget || (!tocLoading && toc.length === 0);

  return (
    <div className="link-panel" role="dialog" aria-label="设为链接">
      <header className="link-panel__bar">
        <span className="link-panel__title">设为链接</span>
        <button type="button" className="btn btn--ghost" onClick={onClose}>关闭</button>
      </header>

      <p className="link-panel__label" title={label}>「{label}」</p>

      <div className="seg link-panel__seg" role="group" aria-label="链接目标种类">
        <button
          type="button"
          className={`seg__btn${kind === 'doc' ? ' seg__btn--on' : ''}`}
          aria-pressed={kind === 'doc'}
          onClick={() => {
            setKind('doc');
            setReason(null);
          }}
        >
          书中文档
        </button>
        <button
          type="button"
          className={`seg__btn${kind === 'dict' ? ' seg__btn--on' : ''}`}
          aria-pressed={kind === 'dict'}
          onClick={() => {
            setKind('dict');
            setReason(null);
          }}
        >
          词典词条
        </button>
      </div>

      {kind === 'doc' &&
        (targets.length === 0 ? (
          <p className="link-panel__empty">书架里还没有文档，无法建立链接。</p>
        ) : (
          <>
            <label className="link-panel__field">
              <span>目标文档</span>
              <select className="input" value={targetDocId} onChange={(e) => switchDoc(e.target.value)}>
                {targets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                    {d.id === currentDocId ? '（本书）' : ''}
                  </option>
                ))}
              </select>
            </label>

            <div className="seg link-panel__seg" role="group" aria-label="定位方式">
              {([
                ['page', '按页'],
                ['section', '按节'],
                ['text', '按批注'],
              ] as const).map(([value, text]) => (
                <button
                  key={value}
                  type="button"
                  className={`seg__btn${mode === value ? ' seg__btn--on' : ''}`}
                  aria-pressed={mode === value}
                  disabled={value === 'section' && sectionDisabled}
                  onClick={() => {
                    setMode(value);
                    setReason(null);
                  }}
                >
                  {text}
                </button>
              ))}
            </div>

            {mode === 'page' && (
              <>
                <label className="link-panel__field">
                  <span>按目录定位</span>
                  <select
                    className="input"
                    value=""
                    disabled={tocLoading || toc.length === 0}
                    onChange={(e) => {
                      const item = toc.find((t) => String(t.index) === e.target.value);
                      if (item) setPage(String(item.page));
                    }}
                  >
                    <option value="">
                      {isDocxTarget ? 'DOCX 不分页' : tocLoading ? '读取目录…' : toc.length === 0 ? '无目录' : '选择一节（可选）'}
                    </option>
                    {toc.map((item) => (
                      <option key={item.index} value={item.index}>
                        {'　'.repeat(item.depth)}{item.title}（第 {item.page} 页）
                      </option>
                    ))}
                  </select>
                </label>

                <label className="link-panel__field">
                  <span>目标页码</span>
                  <input
                    className="input input--page"
                    type="number"
                    min={1}
                    max={maxPage || undefined}
                    value={page}
                    onChange={(e) => {
                      setPage(e.target.value);
                      setReason(null);
                    }}
                  />
                  {maxPage > 0 && <em className="link-panel__hint">共 {maxPage} 页</em>}
                </label>
              </>
            )}

            {mode === 'section' && (
              <label className="link-panel__field">
                <span>目标章节</span>
                <select
                  className="input"
                  value={sectionIndex === null ? '' : String(sectionIndex)}
                  onChange={(e) => {
                    setSectionIndex(e.target.value === '' ? null : Number(e.target.value));
                    setReason(null);
                  }}
                >
                  <option value="">
                    {isDocxTarget ? 'DOCX 目录请在书内编辑' : tocLoading ? '读取目录…' : '选择一节'}
                  </option>
                  {toc.map((item) => (
                    <option key={item.index} value={item.index}>
                      {'　'.repeat(item.depth)}{item.title}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {mode === 'text' && (
              <label className="link-panel__field">
                <span>目标批注</span>
                <select
                  className="input"
                  value={textId}
                  disabled={textLoading || textTargets.length === 0}
                  onChange={(e) => {
                    setTextId(e.target.value);
                    setReason(null);
                  }}
                >
                  <option value="">
                    {textLoading
                      ? '读取批注…'
                      : textTargets.length === 0
                        ? '该书还没有文字批注'
                        : '选择一处文字'}
                  </option>
                  {textTargets.map((t) => (
                    <option key={t.id} value={t.id}>{t.caption}</option>
                  ))}
                </select>
              </label>
            )}

            <p className="link-panel__note">
              {mode === 'section'
                ? '按节链接跟着目录走：书里节序变了也能指对。'
                : mode === 'text'
                  ? '按批注链接指到具体一段话，比页码稳；目标批注改了位置也能跟上。'
                  : '按页最稳，不依赖目录与批注是否还在。'}
            </p>
          </>
        ))}

      {kind === 'dict' && (
        <>
          <label className="link-panel__field">
            <span>筛选</span>
            <input
              className="input"
              type="search"
              value={dictQuery}
              placeholder="按内容、拼音或释义筛选"
              onChange={(e) => setDictQuery(e.target.value)}
            />
          </label>
          <label className="link-panel__field">
            <span>目标词条</span>
            <select
              className="input"
              value={entryId}
              onChange={(e) => {
                setEntryId(e.target.value);
                setReason(null);
              }}
            >
              <option value="">{entries.length === 0 ? '词典还是空的' : dictOptions.length === 0 ? '没有匹配的词条' : '选择一个词条'}</option>
              {dictOptions.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {KIND_LABEL[entry.kind]} · {entry.term}
                </option>
              ))}
            </select>
          </label>
          {currentEntry && (
            <p className="link-panel__note">
              {currentEntry.pinyin && `${currentEntry.pinyin} · `}
              {DICT_KINDS.find((k) => k.value === currentEntry.kind)?.label}
              {currentEntry.noteMd && ` · ${currentEntry.noteMd.slice(0, 40)}`}
            </p>
          )}
          <p className="link-panel__note">点开链接会新标签打开词典，并定位到该词条。</p>
        </>
      )}

      {reason && <p className="link-panel__error">{reason}</p>}

      <div className="link-panel__actions">
        <button type="button" className="btn" disabled={!canSubmit} onClick={submit}>保存链接</button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>取消</button>
      </div>
    </div>
  );
}
