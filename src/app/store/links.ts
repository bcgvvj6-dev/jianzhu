/** 当前文档的跨文档链接（按文档缓存，写入即回写到平台层） */
import { create } from 'zustand';
import { getPlatform } from '../../platform';
import type { AnnotationLink, LinkDraftInput } from '../../core/links';

interface LinkState {
  byDoc: Record<string, AnnotationLink[]>;
  load: (docId: string) => Promise<void>;
  create: (docId: string, input: LinkDraftInput) => Promise<AnnotationLink>;
  remove: (docId: string, id: string) => Promise<void>;
  forget: (docId: string) => void;
}

export const useLinks = create<LinkState>((set) => ({
  byDoc: {},

  async load(docId) {
    const list = await (await getPlatform()).listLinks(docId);
    set((state) => ({ byDoc: { ...state.byDoc, [docId]: list } }));
  },

  async create(docId, input) {
    const link = await (await getPlatform()).createLink(input);
    set((state) => ({ byDoc: { ...state.byDoc, [docId]: [...(state.byDoc[docId] ?? []), link] } }));
    return link;
  },

  async remove(docId, id) {
    await (await getPlatform()).deleteLink(id);
    set((state) => ({
      byDoc: { ...state.byDoc, [docId]: (state.byDoc[docId] ?? []).filter((l) => l.id !== id) },
    }));
  },

  forget(docId) {
    set((state) => {
      const next = { ...state.byDoc };
      delete next[docId];
      return { byDoc: next };
    });
  },
}));

const EMPTY: AnnotationLink[] = [];

export function useDocLinks(docId: string | undefined): AnnotationLink[] {
  return useLinks((s) => (docId ? (s.byDoc[docId] ?? EMPTY) : EMPTY));
}

/** 某条批注的链接列表（顺序即创建顺序） */
export function useAnnotationLinks(docId: string | undefined, annotationId: string | null): AnnotationLink[] {
  const all = useDocLinks(docId);
  if (!annotationId) return EMPTY;
  const list = all.filter((l) => l.annotationId === annotationId);
  return list.length === 0 ? EMPTY : list;
}
