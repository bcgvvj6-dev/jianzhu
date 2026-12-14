/**
 * 目录编辑（DOCX）：正则批量识别 + 手动改标题/层级/删除 + 以选中文字设标题。
 * 只改 documents.toc_json，不动正文（铁律：批注与目录编辑都不修改源文件）。
 */
import { useState } from 'react';
import {
  HEADING_PATTERN_PRESETS,
  detectHeadingsByPattern,
  isValidPattern,
  type DocxBlock,
  type TocEntry,
} from '../../core/docx';
import { DEFAULT_HEADING_PATTERN } from '../../platform/docxConvert';
import { loadTocPattern, saveTocPattern } from '../store/uiPrefs';

interface Props {
  entries: readonly TocEntry[];
  blocks: readonly DocxBlock[];
  /** 从正文当前选区取文字与段落 id */
  onPickSelection: () => { text: string; blockId: string | null };
  onSave: (entries: TocEntry[]) => void;
  onClose: () => void;
}

function reindex(entries: readonly TocEntry[]): TocEntry[] {
  return entries.map((entry, i) => ({ ...entry, index: i }));
}

export function TocEditor({ entries, blocks, onPickSelection, onSave, onClose }: Props) {
  const [draft, setDraft] = useState<TocEntry[]>(() => reindex(entries));
  /** 上次用的正则（B-025）：改过一次就不用每次重打 */
  const [pattern, setPattern] = useState(() => loadTocPattern(DEFAULT_HEADING_PATTERN));
  const [notice, setNotice] = useState<string | null>(null);
  /** 拖拽排序（B-039）：记住正被拖的行与悬停目标 */
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const patch = (anchorId: string, change: Partial<TocEntry>) => {
    setDraft((list) => list.map((e) => (e.anchorId === anchorId ? { ...e, ...change } : e)));
  };

  const remove = (anchorId: string) => {
    setDraft((list) => list.filter((e) => e.anchorId !== anchorId));
  };

  /** 把 from 挪到 to 的位置（拖拽落点），顺带重排序号 */
  const dropOn = (to: string) => {
    const from = dragId;
    setDragId(null);
    setOverId(null);
    if (!from || from === to) return;
    setDraft((list) => {
      const i = list.findIndex((e) => e.anchorId === from);
      const j = list.findIndex((e) => e.anchorId === to);
      if (i < 0 || j < 0) return list;
      const next = [...list];
      const [moved] = next.splice(i, 1);
      next.splice(j, 0, moved!);
      return reindex(next);
    });
  };

  const scan = () => {
    if (!isValidPattern(pattern)) {
      setNotice('正则写错了（或为空），换一条再试。');
      return;
    }
    saveTocPattern(pattern);
    const found = detectHeadingsByPattern(blocks, pattern);
    const known = new Set(draft.map((e) => e.anchorId));
    const added = found
      .filter((f) => !known.has(f.anchorId))
      .map((f) => ({ index: 0, title: f.title, level: f.level, anchorId: f.anchorId }));
    if (added.length === 0) {
      setNotice('没有识别到新标题。可调整正则，或直接在正文选中文字设为标题。');
      return;
    }
    setDraft((list) => reindex([...list, ...added]));
    setNotice(`识别到 ${added.length} 条新标题。`);
  };

  const pickSelection = () => {
    const { text, blockId } = onPickSelection();
    if (!blockId || text === '') {
      setNotice('请先在正文中选中要作为标题的文字。');
      return;
    }
    if (draft.some((e) => e.anchorId === blockId)) {
      setNotice('这一段已经是目录项了。');
      return;
    }
    const title = text.length > 40 ? text.slice(0, 40) : text;
    setDraft((list) => reindex([...list, { index: 0, title, level: 1, anchorId: blockId }]));
    setNotice(`已加入「${title}」。`);
  };

  return (
    <div className="meta-dialog" role="dialog" aria-label="编辑目录">
      <div className="meta-dialog__box toc-editor">
        <header className="meta-dialog__bar">
          <span className="meta-dialog__title">编辑目录</span>
          <button type="button" className="btn btn--ghost" onClick={onClose}>关闭</button>
        </header>

        <div className="toc-editor__tools">
          <select
            className="input toc-editor__preset"
            value=""
            aria-label="正则预设"
            onChange={(e) => {
              const preset = HEADING_PATTERN_PRESETS.find((p) => p.pattern === e.target.value);
              if (preset) setPattern(preset.pattern);
            }}
          >
            <option value="">用内置规则…</option>
            {HEADING_PATTERN_PRESETS.map((preset) => (
              <option key={preset.pattern} value={preset.pattern}>{preset.label}</option>
            ))}
          </select>
          <input
            className="input"
            type="text"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            aria-label="标题识别正则"
            title="按正则识别标题（会记住上次这条）"
          />
          <button type="button" className="btn" onClick={scan}>正则识别</button>
          <button type="button" className="btn" onClick={pickSelection}>选中文字设为标题</button>
        </div>

        {notice && <p className="toc-editor__notice">{notice}</p>}

        <div className="toc-editor__list">
          {draft.length === 0 && <p className="toc__empty">目录为空。用上面的工具识别或添加标题。</p>}
          {draft.map((entry) => (
            <div
              className={`toc-editor__row${dragId === entry.anchorId ? ' toc-editor__row--drag' : ''}${overId === entry.anchorId ? ' toc-editor__row--over' : ''}`}
              key={entry.anchorId}
              draggable
              onDragStart={() => setDragId(entry.anchorId)}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (overId !== entry.anchorId) setOverId(entry.anchorId);
              }}
              onDrop={(e) => {
                e.preventDefault();
                dropOn(entry.anchorId);
              }}
            >
              <span className="toc-editor__grip" aria-hidden="true">⋮⋮</span>
              <select
                className="input toc-editor__level"
                value={entry.level}
                aria-label="层级"
                onChange={(e) => patch(entry.anchorId, { level: Number(e.target.value) })}
              >
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>{n} 级</option>
                ))}
              </select>
              <input
                className="input toc-editor__title"
                type="text"
                value={entry.title}
                aria-label="标题"
                onChange={(e) => patch(entry.anchorId, { title: e.target.value })}
              />
              <button
                type="button"
                className="btn btn--ghost"
                title="删除该目录项"
                onClick={() => remove(entry.anchorId)}
              >
                删除
              </button>
            </div>
          ))}
        </div>

        <footer className="meta-dialog__foot">
          <span className="toc-editor__count">{draft.length} 项</span>
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="button" className="btn btn--primary" onClick={() => onSave(reindex(draft))}>保存</button>
        </footer>
      </div>
    </div>
  );
}
