export interface Tab {
  id: string;
  /**
   * 标签种类：缺省为文档标签（兼容阶段 0–3 的持久化数据），
   * 'dict' 为自输词典标签（不绑定文档，docId 为空串）。
   */
  kind?: 'doc' | 'dict';
  docId: string;
  /** 最近阅读页（从 1 开始） */
  page: number;
  /** 滚动模式下的滚动位置 */
  scrollTop: number;
}

/** 标签会话：tabs 非空时有且只有一个主标签（activeId 指向其中之一） */
export interface Session {
  tabs: Tab[];
  activeId: string | null;
}

export const EMPTY_SESSION: Session = { tabs: [], activeId: null };

type IdGenerator = () => string;

const defaultGenId: IdGenerator = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function newId(): string {
  return defaultGenId();
}

/** 词典标签的 docId 占位：空串（真实文档 id 不会为空） */
export const DICT_DOC_ID = '';

export function isDictTab(tab: Tab | undefined | null): boolean {
  return tab?.kind === 'dict';
}

/** 打开词典：已有词典标签就切过去，否则追加一个并设为主标签 */
export function openDictTab(session: Session, genId: IdGenerator = defaultGenId): Session {
  const existing = session.tabs.find((t) => t.kind === 'dict');
  if (existing) return { tabs: session.tabs, activeId: existing.id };
  const tab: Tab = { id: genId(), kind: 'dict', docId: DICT_DOC_ID, page: 0, scrollTop: 0 };
  return { tabs: [...session.tabs, tab], activeId: tab.id };
}

export function activeTab(session: Session): Tab | undefined {
  return session.tabs.find((t) => t.id === session.activeId);
}

/** 打开文档：已有同文档标签则直接设为主标签，否则追加新标签（起始页 page）并设为主标签 */
export function openTab(session: Session, docId: string, genId: IdGenerator = defaultGenId, page = 1): Session {
  const existing = session.tabs.find((t) => t.docId === docId);
  if (existing) return { tabs: session.tabs, activeId: existing.id };
  const tab: Tab = { id: genId(), docId, page: Math.max(1, Math.floor(page) || 1), scrollTop: 0 };
  return { tabs: [...session.tabs, tab], activeId: tab.id };
}

/** 关闭标签；若关闭的是主标签，优先让右侧相邻标签成为主标签 */
export function closeTab(session: Session, tabId: string): Session {
  const index = session.tabs.findIndex((t) => t.id === tabId);
  if (index === -1) return session;
  const tabs = session.tabs.filter((t) => t.id !== tabId);
  if (session.activeId !== tabId) return { tabs, activeId: session.activeId };
  const next = tabs[index] ?? tabs[index - 1] ?? null;
  return { tabs, activeId: next ? next.id : null };
}

export function activateTab(session: Session, tabId: string): Session {
  if (!session.tabs.some((t) => t.id === tabId)) return session;
  return { tabs: session.tabs, activeId: tabId };
}

export function updateTab(
  session: Session,
  tabId: string,
  patch: Partial<Pick<Tab, 'page' | 'scrollTop'>>,
): Session {
  if (!session.tabs.some((t) => t.id === tabId)) return session;
  return { ...session, tabs: session.tabs.map((t) => (t.id === tabId ? { ...t, ...patch } : t)) };
}

/** 从持久化数据恢复会话：校验形状、去重文档、保证 activeId 指向现有标签 */
export function restoreSession(raw: unknown): Session {
  if (!raw || typeof raw !== 'object') return EMPTY_SESSION;
  const { tabs, activeId } = raw as { tabs?: unknown; activeId?: unknown };
  if (!Array.isArray(tabs)) return EMPTY_SESSION;
  const seen = new Set<string>();
  const valid: Tab[] = [];
  let dictSeen = false;
  for (const item of tabs) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    if (typeof t.id !== 'string') continue;
    if (t.kind === 'dict') {
      if (dictSeen) continue;
      dictSeen = true;
      valid.push({ id: t.id, kind: 'dict', docId: DICT_DOC_ID, page: 0, scrollTop: 0 });
      continue;
    }
    if (typeof t.docId !== 'string' || t.docId === '' || seen.has(t.docId)) continue;
    seen.add(t.docId);
    const page = typeof t.page === 'number' && t.page >= 1 ? Math.floor(t.page) : 1;
    const scrollTop = typeof t.scrollTop === 'number' && t.scrollTop >= 0 ? t.scrollTop : 0;
    valid.push({ id: t.id, docId: t.docId, page, scrollTop });
  }
  if (valid.length === 0) return EMPTY_SESSION;
  const active = typeof activeId === 'string' && valid.some((t) => t.id === activeId) ? activeId : valid[0]!.id;
  return { tabs: valid, activeId: active };
}

/** 剔除已不存在文档的标签（删书后调用） */
export function pruneSession(session: Session, existingDocIds: ReadonlySet<string>): Session {
  const tabs = session.tabs.filter((t) => t.kind === 'dict' || existingDocIds.has(t.docId));
  if (tabs.length === session.tabs.length) return session;
  const activeId = tabs.some((t) => t.id === session.activeId) ? session.activeId : (tabs[0]?.id ?? null);
  return { tabs, activeId };
}
