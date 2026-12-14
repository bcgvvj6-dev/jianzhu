/** 当前文档的批注列表（按文档缓存，写入即回写到平台层） */
import { create } from 'zustand';
import { getPlatform } from '../../platform';
import type { AnnotationDraftInput, AnnotationPatch } from '../../platform/types';
import type { Annotation } from '../../core/annotations';

interface AnnotationState {
  byDoc: Record<string, Annotation[]>;
  loadingDocId: string | null;
  load: (docId: string) => Promise<void>;
  create: (input: AnnotationDraftInput) => Promise<Annotation>;
  update: (docId: string, id: string, patch: AnnotationPatch) => Promise<Annotation | null>;
  remove: (docId: string, id: string) => Promise<void>;
  /** 文档被删除时清理缓存 */
  forget: (docId: string) => void;
}

export const useAnnotations = create<AnnotationState>((set) => ({
  byDoc: {},
  loadingDocId: null,

  async load(docId) {
    set({ loadingDocId: docId });
    const list = await (await getPlatform()).listAnnotations(docId);
    set((state) => ({ byDoc: { ...state.byDoc, [docId]: list }, loadingDocId: null }));
  },

  async create(input) {
    const annotation = await (await getPlatform()).createAnnotation(input);
    set((state) => ({
      byDoc: { ...state.byDoc, [input.docId]: [annotation, ...(state.byDoc[input.docId] ?? [])] },
    }));
    return annotation;
  },

  async update(docId, id, patch) {
    const updated = await (await getPlatform()).updateAnnotation(id, patch);
    if (updated) {
      set((state) => ({
        byDoc: { ...state.byDoc, [docId]: (state.byDoc[docId] ?? []).map((a) => (a.id === id ? updated : a)) },
      }));
    }
    return updated;
  },

  async remove(docId, id) {
    await (await getPlatform()).deleteAnnotation(id);
    set((state) => ({
      byDoc: { ...state.byDoc, [docId]: (state.byDoc[docId] ?? []).filter((a) => a.id !== id) },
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

const EMPTY: Annotation[] = [];

export function useDocAnnotations(docId: string | undefined): Annotation[] {
  return useAnnotations((s) => (docId ? (s.byDoc[docId] ?? EMPTY) : EMPTY));
}
