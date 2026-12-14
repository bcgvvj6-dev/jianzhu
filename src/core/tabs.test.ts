import { describe, expect, it } from 'vitest';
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
} from './tabs';

let counter = 0;
const genId = () => `t${++counter}`;

const threeTabs = (): Session => {
  let s = openTab(EMPTY_SESSION, 'a', genId);
  s = openTab(s, 'b', genId);
  s = openTab(s, 'c', genId);
  return s;
};

describe('openTab', () => {
  it('空会话打开一个标签并成为主标签', () => {
    const s = openTab(EMPTY_SESSION, 'a', genId);
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0]).toMatchObject({ docId: 'a', page: 1, scrollTop: 0 });
    expect(s.activeId).toBe(s.tabs[0]!.id);
  });

  it('同一文档不重复开标签，而是切换为主动标签', () => {
    let s = threeTabs();
    s = activateTab(s, s.tabs[0]!.id);
    const docA = s.tabs[0]!.id;
    s = openTab(s, 'a', genId);
    expect(s.tabs).toHaveLength(3);
    expect(s.activeId).toBe(docA);
  });

  it('新标签总是成为主标签', () => {
    let s = threeTabs();
    s = activateTab(s, s.tabs[0]!.id);
    s = openTab(s, 'd', genId);
    expect(s.activeId).toBe(s.tabs[3]!.id);
  });

  it('可指定起始页（右起文档从末页开始），非法值回退 1', () => {
    const s = openTab(openTab(EMPTY_SESSION, 'a', genId, 12), 'b', genId, -4);
    expect(s.tabs[0]!.page).toBe(12);
    expect(s.tabs[1]!.page).toBe(1);
  });
});

describe('closeTab', () => {
  it('关闭非主标签不影响主标签', () => {
    const s = threeTabs();
    const r = closeTab(s, s.tabs[0]!.id);
    expect(r.tabs.map((t) => t.docId)).toEqual(['b', 'c']);
    expect(r.activeId).toBe(s.activeId);
  });

  it('关闭主标签时右侧相邻标签成为主标签', () => {
    const base = threeTabs();
    const s = activateTab(base, base.tabs[0]!.id);
    const r = closeTab(s, s.tabs[0]!.id);
    expect(r.activeId).toBe(s.tabs[1]!.id);
  });

  it('关闭最右侧主标签时左侧成为主标签', () => {
    const s = threeTabs();
    const r = closeTab(s, s.tabs[2]!.id);
    expect(r.activeId).toBe(s.tabs[1]!.id);
  });

  it('关闭最后一个标签得到空会话', () => {
    const s = openTab(EMPTY_SESSION, 'a', genId);
    expect(closeTab(s, s.tabs[0]!.id)).toEqual(EMPTY_SESSION);
  });

  it('关闭不存在的标签返回原会话', () => {
    const s = threeTabs();
    expect(closeTab(s, 'nope')).toBe(s);
  });

  it('任意操作后 activeId 要么为 null 要么指向现有标签', () => {
    let s = threeTabs();
    for (const t of s.tabs) s = closeTab(s, t.id);
    expect(s.tabs).toHaveLength(0);
    expect(s.activeId).toBeNull();
  });
});

describe('activateTab / updateTab', () => {
  it('activateTab 切换主标签', () => {
    const s = threeTabs();
    expect(activateTab(s, s.tabs[1]!.id).activeId).toBe(s.tabs[1]!.id);
  });

  it('activateTab 对未知 id 返回原会话', () => {
    const s = threeTabs();
    expect(activateTab(s, 'nope')).toBe(s);
  });

  it('updateTab 只改目标标签的页码与滚动位置', () => {
    const s = threeTabs();
    const r = updateTab(s, s.tabs[1]!.id, { page: 7, scrollTop: 320 });
    expect(r.tabs[1]).toMatchObject({ page: 7, scrollTop: 320 });
    expect(r.tabs[0]).toMatchObject({ page: 1, scrollTop: 0 });
    expect(r.activeId).toBe(s.activeId);
  });

  it('updateTab 对未知 id 返回原会话', () => {
    const s = threeTabs();
    expect(updateTab(s, 'nope', { page: 2 })).toBe(s);
  });
});

describe('restoreSession', () => {
  it('非法输入得到空会话', () => {
    expect(restoreSession(null)).toEqual(EMPTY_SESSION);
    expect(restoreSession('x')).toEqual(EMPTY_SESSION);
    expect(restoreSession({ tabs: 'a' })).toEqual(EMPTY_SESSION);
    expect(restoreSession({ tabs: [] })).toEqual(EMPTY_SESSION);
  });

  it('过滤畸形标签并修正页码', () => {
    const r = restoreSession({
      tabs: [null, { id: 1, docId: 'a' }, { id: 't1', docId: 'a', page: -3, scrollTop: -1 }, 'junk'],
    });
    expect(r.tabs).toEqual([{ id: 't1', docId: 'a', page: 1, scrollTop: 0 }]);
    expect(r.activeId).toBe('t1');
  });

  it('同一文档重复标签只保留第一个', () => {
    const r = restoreSession({ tabs: [{ id: 't1', docId: 'a' }, { id: 't2', docId: 'a' }] });
    expect(r.tabs.map((t) => t.id)).toEqual(['t1']);
  });

  it('activeId 不指向现有标签时回退到第一个', () => {
    const r = restoreSession({ tabs: [{ id: 't1', docId: 'a' }, { id: 't2', docId: 'b' }], activeId: 'zzz' });
    expect(r.activeId).toBe('t1');
  });

  it('合法会话原样恢复', () => {
    const raw = { tabs: [{ id: 't1', docId: 'a', page: 3, scrollTop: 10 }], activeId: 't1' };
    expect(restoreSession(raw)).toEqual(raw);
  });
});

describe('pruneSession', () => {
  it('剔除已删除文档的标签', () => {
    const s = threeTabs();
    const r = pruneSession(s, new Set(['a', 'c']));
    expect(r.tabs.map((t) => t.docId)).toEqual(['a', 'c']);
  });

  it('主标签被剔除时回退到第一个', () => {
    const s = threeTabs();
    const r = pruneSession(s, new Set(['a', 'b']));
    expect(r.activeId).toBe(s.tabs[0]!.id);
  });

  it('全部存在时返回原会话', () => {
    const s = threeTabs();
    expect(pruneSession(s, new Set(['a', 'b', 'c']))).toBe(s);
  });
});

describe('词典标签', () => {
  it('打开词典追加一个标签并成为主标签，重复打开只切换', () => {
    let s = openTab(EMPTY_SESSION, 'a', genId);
    s = openDictTab(s, genId);
    expect(s.tabs).toHaveLength(2);
    expect(s.tabs[1]).toMatchObject({ kind: 'dict', docId: '', page: 0 });
    const activeId = s.activeId;
    s = openDictTab(s, genId);
    expect(s.tabs).toHaveLength(2);
    expect(s.activeId).toBe(activeId);
  });

  it('词典标签不参与文档去重与页码修正', () => {
    const r = restoreSession({
      tabs: [
        { id: 'd1', kind: 'dict', docId: '', page: 9, scrollTop: 40 },
        { id: 'd2', kind: 'dict', docId: '', page: 0 },
        { id: 't1', docId: 'a', page: 2 },
      ],
    });
    expect(r.tabs).toEqual([
      { id: 'd1', kind: 'dict', docId: '', page: 0, scrollTop: 0 },
      { id: 't1', docId: 'a', page: 2, scrollTop: 0 },
    ]);
  });

  it('删书后词典标签仍在', () => {
    let s = openTab(EMPTY_SESSION, 'a', genId);
    s = openDictTab(s, genId);
    const pruned = pruneSession(s, new Set<string>());
    expect(pruned.tabs.map((t) => t.kind)).toEqual(['dict']);
    expect(pruned.activeId).toBe(pruned.tabs[0]!.id);
  });

  it('关闭词典标签不影响文档标签', () => {
    let s = openTab(EMPTY_SESSION, 'a', genId);
    s = openDictTab(s, genId);
    const dictId = s.tabs[1]!.id;
    const next = closeTab(s, dictId);
    expect(next.tabs).toHaveLength(1);
    expect(next.activeId).toBe(next.tabs[0]!.id);
  });
});
