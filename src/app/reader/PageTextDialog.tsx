/**
 * 整页文字校对（B-055）。
 *
 * 扫描件的识别结果只在单条批注里能改引文，整页错字多时无处下手。
 * 这里把该页识别文本按行（竖排按列）摊开给人改；保存后按原有行框 / 列框重新排字，
 * 位置大致落回原处，仍可选中、批注、检索。竖排页段数与列数不一致时拒绝保存并说明原因
 * （P1-6：按横带均分会把整页挤成一列，且不可逆）。
 */
import { useState } from 'react';

interface Props {
  page: number;
  text: string;
  onSave: (text: string) => Promise<boolean>;
  onClose: () => void;
}

export function PageTextDialog({ page, text, onSave, onClose }: Props) {
  const [draft, setDraft] = useState(text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lines = draft.split('\n').filter((line) => line.trim() !== '').length;
  const origin = text.split('\n').filter((line) => line.trim() !== '').length;
  const changed = draft !== text;

  const submit = async () => {
    if (draft.trim() === '') {
      setError('整页不能为空；若想放弃这一页的识别，用「清除」而不是清空文字。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ok = await onSave(draft);
      if (!ok) {
        setError('这一页还没有识别结果，无法回写。');
        setBusy(false);
        return;
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="meta-dialog" role="dialog" aria-label="整页校对">
      <div className="meta-dialog__box page-text">
        <header className="meta-dialog__bar">
          <span className="meta-dialog__title">第 {page} 页 · 校对文字</span>
          <button type="button" className="btn btn--ghost" onClick={onClose}>关闭</button>
        </header>

        <div className="page-text__body">
          <p className="page-text__hint">
            一行一段（竖排页一列一段，段数需与列数一致）。改完保存后按原行 / 原列位置重新排字，
            仍可选中与批注；行数由 {origin} 变为 {lines}。
          </p>
          <textarea
            className="input page-text__area"
            value={draft}
            spellCheck={false}
            aria-label="整页文字"
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
          />
          {error && <div className="notice notice--error page-text__error">{error}</div>}
        </div>

        <footer className="meta-dialog__foot">
          <span className="toc-editor__count">{changed ? '有改动' : '未改动'}</span>
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="button" className="btn btn--primary" onClick={() => void submit()} disabled={busy || !changed}>
            {busy ? '保存中…' : '保存'}
          </button>
        </footer>
      </div>
    </div>
  );
}
