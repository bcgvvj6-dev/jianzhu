import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  activateTab,
  closeTab,
  EMPTY_SESSION,
  openDictTab,
  openTab,
  pruneSession,
  restoreSession,
  updateTab,
  type Session,
} from '../../core/tabs';

interface SessionState extends Session {
  /** 打开文档（已有标签则切换），page 为新标签起始页；返回主标签 id */
  open: (docId: string, page?: number) => string;
  /** 打开自输词典（幂等：已有词典标签则切过去）；返回主标签 id */
  openDict: () => string;
  /** 关闭标签，返回被关闭标签的 docId（供调用方释放资源），不存在返回 null */
  close: (tabId: string) => string | null;
  activate: (tabId: string) => void;
  update: (tabId: string, patch: Partial<Pick<Session['tabs'][number], 'page' | 'scrollTop'>>) => void;
  prune: (existingDocIds: ReadonlySet<string>) => void;
  reset: () => void;
}

/** 标签会话：持久化到 localStorage，重开应用时恢复标签与各自位置 */
export const useSession = create<SessionState>()(
  persist(
    (set, get) => ({
      ...EMPTY_SESSION,
      open: (docId, page) => {
        const next = openTab(get(), docId, undefined, page);
        set(next);
        return next.activeId ?? '';
      },
      openDict: () => {
        const next = openDictTab(get());
        set(next);
        return next.activeId ?? '';
      },
      close: (tabId) => {
        const current = get();
        const target = current.tabs.find((t) => t.id === tabId);
        if (!target) return null;
        set(closeTab(current, tabId));
        return target.docId;
      },
      activate: (tabId) => set(activateTab(get(), tabId)),
      update: (tabId, patch) => set(updateTab(get(), tabId, patch)),
      prune: (ids) => set(pruneSession(get(), ids)),
      reset: () => set(EMPTY_SESSION),
    }),
    {
      name: 'jianzhu.session',
      version: 1,
      merge: (persisted, current) => ({ ...current, ...restoreSession(persisted) }),
    },
  ),
);
