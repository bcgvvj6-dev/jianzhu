import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mergeSettings, parseSettings, type ReaderSettings } from '../../core/settings';
import { categoriesOf, remapCategories } from '../../core/categories';
import { getPlatform } from '../../platform';
import type {
  DocumentMetaPatch,
  DocumentRecord,
  ImportOutcome,
  ImportProgressFn,
  PickedFile,
} from '../../platform';

export type SortKey = 'lastRead' | 'title' | 'created';
export type ViewMode = 'grid' | 'list';

/** 书架 → 阅读器的待办意图：右键「为此书批注」时带过去，阅读器消费一次 */
export type LibraryIntent = { docId: string; kind: 'book' };

interface LibraryState {
  documents: DocumentRecord[];
  loaded: boolean;
  error: string | null;
  view: ViewMode;
  query: string;
  sort: SortKey;
  intent: LibraryIntent | null;
  load: () => Promise<void>;
  importFiles: (files: PickedFile[], onProgress?: ImportProgressFn) => Promise<ImportOutcome>;
  updateSettings: (id: string, patch: Partial<ReaderSettings>) => Promise<void>;
  /** 元数据编辑（书架右键「书籍信息」） */
  updateMeta: (id: string, patch: DocumentMetaPatch) => Promise<void>;
  /** DOCX 目录编辑回写 */
  updateToc: (id: string, tocJson: string) => Promise<void>;
  /** 从书架删书：连带批注、链接、覆盖层与文件（B-003） */
  deleteDocument: (id: string) => Promise<void>;
  /** 换封面：指定页渲染成 PNG 后覆盖（B-005） */
  setCover: (id: string, png: Uint8Array) => Promise<void>;
  /** 多分类整体覆盖（B-037） */
  setCategories: (id: string, names: string[]) => Promise<void>;
  /** 分类改名 / 合并：把 from 全部改成 to（B-038） */
  renameCategory: (from: string, to: string) => Promise<void>;
  /** 分类删除：只去掉这个标签，不删书 */
  removeCategory: (name: string) => Promise<void>;
  /** 批量移动：把 from 分类下的书改成 to */
  moveCategory: (from: string, to: string) => Promise<void>;
  setIntent: (intent: LibraryIntent | null) => void;
  /** 取走待办意图（取后即清，避免二次触发） */
  takeIntent: (docId: string) => LibraryIntent | null;
  touch: (id: string) => void;
  setView: (view: ViewMode) => void;
  setQuery: (query: string) => void;
  setSort: (sort: SortKey) => void;
  clearError: () => void;
}

function sortDocuments(docs: DocumentRecord[], sort: SortKey): DocumentRecord[] {
  const sorted = [...docs];
  if (sort === 'title') {
    return sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
  }
  if (sort === 'created') {
    return sorted.sort((a, b) => b.createdAt - a.createdAt);
  }
  return sorted.sort((a, b) => (b.lastReadAt ?? b.createdAt) - (a.lastReadAt ?? a.createdAt));
}

export const useLibrary = create<LibraryState>()(
  persist(
    (set, get) => ({
      documents: [],
      loaded: false,
      error: null,
      view: 'grid',
      query: '',
      sort: 'lastRead',
      intent: null,

      load: async () => {
        try {
          const docs = sortDocuments(await (await getPlatform()).listDocuments(), get().sort);
          set({ documents: docs, loaded: true });
        } catch (err) {
          set({ loaded: true, error: `读取书架失败：${err instanceof Error ? err.message : String(err)}` });
        }
      },

      importFiles: async (files, onProgress) => {
        const outcome = await (await getPlatform()).importFiles(files, onProgress);
        if (outcome.docs.length > 0) {
          set({ documents: sortDocuments([...outcome.docs, ...get().documents.filter((d) => !outcome.docs.some((n) => n.id === d.id))], get().sort) });
        }
        return outcome;
      },

      updateSettings: async (id, patch) => {
        const current = get().documents.find((d) => d.id === id);
        if (!current) return;
        const settings = mergeSettings(parseSettings(current.settingsJson), patch);
        const settingsJson = JSON.stringify(settings);
        set({ documents: get().documents.map((d) => (d.id === id ? { ...d, settingsJson } : d)) });
        await (await getPlatform()).updateDocumentSettings(id, settingsJson);
      },

      updateMeta: async (id, patch) => {
        const clean: DocumentMetaPatch = {};
        if (patch.title !== undefined) clean.title = patch.title.trim() || '未命名';
        if (patch.author !== undefined) clean.author = patch.author.trim();
        if (patch.publisher !== undefined) clean.publisher = patch.publisher.trim();
        if (patch.isbn !== undefined) clean.isbn = patch.isbn.trim();
        if (patch.category !== undefined) clean.category = patch.category.trim();
        if (patch.pageCount !== undefined && patch.pageCount > 0) clean.pageCount = patch.pageCount;
        if (patch.categories !== undefined) {
          clean.categories = [...new Set(patch.categories.map((n) => n.trim()).filter((n) => n !== ''))];
          clean.category = clean.categories[0] ?? '';
        }
        set({
          documents: get().documents.map((d) =>
            d.id === id
              ? {
                  ...d,
                  ...clean,
                  ...(clean.categories ? { categories: clean.categories } : {}),
                }
              : d,
          ),
        });
        await (await getPlatform()).updateDocumentMeta(id, clean);
      },

      updateToc: async (id, tocJson) => {
        set({ documents: get().documents.map((d) => (d.id === id ? { ...d, tocJson } : d)) });
        await (await getPlatform()).updateDocumentToc(id, tocJson);
      },

      deleteDocument: async (id) => {
        await (await getPlatform()).deleteDocument(id);
        set({ documents: get().documents.filter((d) => d.id !== id) });
      },

      setCover: async (id, png) => {
        const coverPath = await (await getPlatform()).setDocumentCover(id, png);
        set({ documents: get().documents.map((d) => (d.id === id ? { ...d, coverPath } : d)) });
      },

      setCategories: async (id, names) => {
        const clean = [...new Set(names.map((n) => n.trim()).filter((n) => n !== ''))];
        set({
          documents: get().documents.map((d) =>
            d.id === id ? { ...d, categories: clean, category: clean[0] ?? '' } : d,
          ),
        });
        await (await getPlatform()).setDocumentCategories(id, clean);
      },

      renameCategory: async (from, to) => {
        await get().moveCategory(from, to);
      },

      removeCategory: async (name) => {
        const platform = await getPlatform();
        const affected = get().documents.filter((d) => categoriesOf(d).includes(name));
        for (const doc of affected) {
          const next = remapCategories(categoriesOf(doc), name, null);
          await platform.setDocumentCategories(doc.id, next);
        }
        set({
          documents: get().documents.map((d) =>
            categoriesOf(d).includes(name)
              ? (() => {
                  const next = remapCategories(categoriesOf(d), name, null);
                  return { ...d, categories: next, category: next[0] ?? '' };
                })()
              : d,
          ),
        });
      },

      moveCategory: async (from, to) => {
        const target = to.trim();
        if (target === '' || target === from) return;
        const platform = await getPlatform();
        const affected = get().documents.filter((d) => categoriesOf(d).includes(from));
        for (const doc of affected) {
          const next = remapCategories(categoriesOf(doc), from, target);
          await platform.setDocumentCategories(doc.id, next);
        }
        set({
          documents: get().documents.map((d) =>
            categoriesOf(d).includes(from)
              ? (() => {
                  const next = remapCategories(categoriesOf(d), from, target);
                  return { ...d, categories: next, category: next[0] ?? '' };
                })()
              : d,
          ),
        });
      },

      setIntent: (intent) => set({ intent }),
      takeIntent: (docId) => {
        const current = get().intent;
        if (!current || current.docId !== docId) return null;
        set({ intent: null });
        return current;
      },

      touch: (id) => {        const lastReadAt = Date.now();
        set({ documents: get().documents.map((d) => (d.id === id ? { ...d, lastReadAt } : d)) });
        void (async () => (await getPlatform()).touchDocument(id))();
      },

      setView: (view) => set({ view }),
      setQuery: (query) => set({ query }),
      setSort: (sort) => set({ sort, documents: sortDocuments(get().documents, sort) }),
      clearError: () => set({ error: null }),
    }),
    {
      name: 'jianzhu.library',
      partialize: (state) => ({ view: state.view, sort: state.sort }),
    },
  ),
);
