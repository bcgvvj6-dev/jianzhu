import { useEffect, useState } from 'react';
import { releasePdf } from '../../renderers/pdf/loader';
import { useLibrary, useSession } from '../store';

export function TabBar() {
  const tabs = useSession((s) => s.tabs);
  const activeId = useSession((s) => s.activeId);
  const documents = useLibrary((s) => s.documents);
  const [el, setEl] = useState<HTMLElement | null>(null);

  // 主标签切换后滚到可见
  useEffect(() => {
    if (!el) return;
    el.querySelector('.tab--active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeId, el, tabs.length]);

  const handleClose = (tabId: string) => {
    const docId = useSession.getState().close(tabId);
    if (docId && !useSession.getState().tabs.some((t) => t.docId === docId)) {
      void releasePdf(docId);
    }
  };

  return (
    <nav className="tabbar" role="tablist" aria-label="已打开文档" ref={setEl}>
      {tabs.map((tab) => {
        const doc = documents.find((d) => d.id === tab.docId);
        const isDict = tab.kind === 'dict';
        const label = isDict ? '词典' : (doc?.title ?? '（文档已移除）');
        const active = tab.id === activeId;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            tabIndex={0}
            className={`tab${active ? ' tab--active' : ''}${isDict ? ' tab--dict' : ''}`}
            title={active ? `${label}（主标签）` : label}
            onClick={() => useSession.getState().activate(tab.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') useSession.getState().activate(tab.id);
            }}
          >
            <span className="tab__dot" aria-hidden="true" />
            <span className="tab__title">{label}</span>
            <button
              type="button"
              className="tab__close"
              aria-label={`关闭 ${label}`}
              onClick={(e) => {
                e.stopPropagation();
                handleClose(tab.id);
              }}
            >
              ×
            </button>
          </div>
        );
      })}
    </nav>
  );
}
