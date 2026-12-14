/** 自输词典：全局一份（与文档无关），写入即回写平台层 */
import { create } from 'zustand';
import { getPlatform } from '../../platform';
import { newId } from '../../platform/types';
import {
  draftOf,
  emptyDraft,
  entryFromDraft,
  validateDraft,
  type DictDraft,
  type DictEntry,
} from '../../core/dictionary';

interface DictState {
  entries: DictEntry[];
  loaded: boolean;
  /**
   * 待聚焦的词条（批注链接跳转词典用，D-051）：词典页取走后立即清空，
   * 免得再次进入词典时重复跳转。
   */
  focusId: string | null;
  load: () => Promise<void>;
  /** 新建（id 为空）或更新（传 id），返回落库后的条目；校验不过抛错 */
  save: (draft: DictDraft, id?: string) => Promise<DictEntry>;
  remove: (id: string) => Promise<void>;
  /** 批量落库（导入用）：逐个写，最后只重排一次 state */
  importMany: (entries: readonly DictEntry[]) => Promise<void>;
  focus: (id: string | null) => void;
}

export const useDictionary = create<DictState>((set, get) => ({
  entries: [],
  loaded: false,
  focusId: null,

  async load() {
    const list = await (await getPlatform()).listDictEntries();
    set({ entries: list, loaded: true });
  },

  async save(draft, id) {
    const error = validateDraft(draft);
    if (error) throw new Error(error);
    const existing = id ? get().entries.find((e) => e.id === id) : undefined;
    const entry = entryFromDraft(draft, {
      id: existing?.id ?? newId(),
      createdAt: existing?.createdAt,
      now: Date.now(),
    });
    await (await getPlatform()).saveDictEntry(entry);
    set((state) => {
      const rest = state.entries.filter((e) => e.id !== entry.id);
      return { entries: [entry, ...rest], loaded: true };
    });
    return entry;
  },

  async remove(id) {
    await (await getPlatform()).deleteDictEntry(id);
    set((state) => ({ entries: state.entries.filter((e) => e.id !== id) }));
  },

  async importMany(entries) {
    if (entries.length === 0) return;
    const platform = await getPlatform();
    for (const entry of entries) {
      // 与 save 同一条路径：单条失败就整批中断，导入是「全有或全无」更可预期
      const error = validateDraft({
        kind: entry.kind,
        term: entry.term,
        pinyin: entry.pinyin,
        noteMd: entry.noteMd,
        example: entry.example,
        patternType: entry.patternType,
      });
      if (error) throw new Error(error);
      await platform.saveDictEntry(entry);
    }
    set((state) => {
      const incoming = new Set(entries.map((e) => e.id));
      return { entries: [...entries, ...state.entries.filter((e) => !incoming.has(e.id))], loaded: true };
    });
  },

  focus(id) {
    set({ focusId: id });
  },
}));

/** 编辑器打开时的初始草稿：新建按当前类别，编辑回填原条目 */
export function draftFor(entry: DictEntry | null, kind: DictDraft['kind']): DictDraft {
  return entry ? draftOf(entry) : emptyDraft(kind);
}
