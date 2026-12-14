/**
 * 覆盖层（手绘 / 贴图）缓存。
 * 一页一条 ink 记录：data_json 存该页全部笔画，落笔即追加；
 * 橡皮一次手势按轨迹擦除（可把一笔擦成多段），合并成一次读写。
 */
import { create } from 'zustand';
import { getPlatform, newId } from '../../platform';
import {
  eraseStrokes,
  parseInkData,
  serializeImageData,
  serializeInkData,
  type ErasePoint,
  type ImageRect,
  type InkStroke,
  type Overlay,
} from '../../core/overlays';

/** 一页的撤销栈：只存 dataJson 快照，不进数据库（B-019/B-031） */
interface InkHistory {
  past: string[];
  future: string[];
}

interface OverlayState {
  byDoc: Record<string, Overlay[]>;
  /** 撤销/重做只在本次会话内有效：它是操作手感，不是数据，重启后从头开始 */
  history: Record<string, InkHistory>;
  load: (docId: string) => Promise<void>;
  appendStroke: (docId: string, pageIndex: number, stroke: InkStroke) => Promise<void>;
  /** 橡皮一次手势：按轨迹擦除，擦空的记录直接删掉（D-043） */
  eraseInk: (
    docId: string,
    pageIndex: number,
    trace: readonly ErasePoint[],
    radius: number,
    /** 只擦某一类笔（B-033） */
    accept?: (stroke: InkStroke) => boolean,
  ) => Promise<void>;
  /** 撤销/重做上一笔或上一次擦除（B-019/B-031） */
  undoInk: (docId: string, pageIndex: number) => Promise<void>;
  redoInk: (docId: string, pageIndex: number) => Promise<void>;
  /** 清空本页笔迹，可撤销 */
  clearInk: (docId: string, pageIndex: number) => Promise<void>;
  /** 内部用：压入快照 / 恢复快照 */
  pushHistory: (docId: string, pageIndex: number, dataJson: string) => void;
  restoreInk: (docId: string, pageIndex: number, dataJson: string) => Promise<void>;
  addImage: (docId: string, pageIndex: number, bytes: Uint8Array, ext: string, rect: ImageRect) => Promise<Overlay>;
  moveImage: (docId: string, id: string, rect: ImageRect) => Promise<void>;
  /** 重新指定贴图文件（B-020）：换盘或文件被清掉后，指向新选的一张图 */
  replaceImage: (docId: string, id: string, bytes: Uint8Array, ext: string) => Promise<void>;
  remove: (docId: string, id: string) => Promise<void>;
  forget: (docId: string) => void;
}

function patchList(list: Overlay[], overlay: Overlay): Overlay[] {
  const at = list.findIndex((o) => o.id === overlay.id);
  if (at < 0) return [...list, overlay];
  const next = list.slice();
  next[at] = overlay;
  return next;
}

const HISTORY_LIMIT = 40;

function historyKey(docId: string, pageIndex: number): string {
  return `${docId}:${pageIndex}`;
}

export const useOverlays = create<OverlayState>((set, get) => ({
  byDoc: {},
  history: {},

  /** 记下改动前的快照；同一页最多 40 步，够画错几十笔回退 */
  pushHistory(docId, pageIndex, dataJson) {
    const key = historyKey(docId, pageIndex);
    set((state) => {
      const current = state.history[key] ?? { past: [], future: [] };
      const past = [...current.past, dataJson].slice(-HISTORY_LIMIT);
      return { history: { ...state.history, [key]: { past, future: [] } } };
    });
  },

  async load(docId) {
    const list = await (await getPlatform()).listOverlays(docId);
    set((state) => ({ byDoc: { ...state.byDoc, [docId]: list } }));
  },

  async appendStroke(docId, pageIndex, stroke) {
    const platform = await getPlatform();
    const list = get().byDoc[docId] ?? [];
    const existing = list.find((o) => o.kind === 'ink' && o.pageIndex === pageIndex);
    const data = existing ? parseInkData(existing.dataJson) : { strokes: [] };
    get().pushHistory(docId, pageIndex, existing?.dataJson ?? serializeInkData({ strokes: [] }));
    data.strokes.push(stroke);
    const dataJson = serializeInkData(data);
    if (existing) {
      await platform.updateOverlayData(existing.id, dataJson);
      set((state) => ({
        byDoc: { ...state.byDoc, [docId]: patchList(state.byDoc[docId] ?? [], { ...existing, dataJson }) },
      }));
      return;
    }
    const overlay = await platform.createOverlay({ docId, kind: 'ink', pageIndex, dataJson, filePath: '' });
    set((state) => ({ byDoc: { ...state.byDoc, [docId]: [...(state.byDoc[docId] ?? []), overlay] } }));
  },

  async eraseInk(docId, pageIndex, trace, radius, accept) {
    const platform = await getPlatform();
    const list = get().byDoc[docId] ?? [];
    const existing = list.find((o) => o.kind === 'ink' && o.pageIndex === pageIndex);
    if (!existing) return;
    const data = parseInkData(existing.dataJson);
    const next = eraseStrokes(data.strokes, trace, radius, accept);
    // 一个字都没擦到就别写库（橡皮划过空白处很常见）
    if (next.length === data.strokes.length && next.every((s, i) => s === data.strokes[i])) return;
    get().pushHistory(docId, pageIndex, existing.dataJson);
    if (next.length === 0) {
      await platform.deleteOverlay(existing.id);
      set((state) => ({
        byDoc: { ...state.byDoc, [docId]: (state.byDoc[docId] ?? []).filter((o) => o.id !== existing.id) },
      }));
      return;
    }
    const dataJson = serializeInkData({ strokes: next });
    await platform.updateOverlayData(existing.id, dataJson);
    set((state) => ({
      byDoc: { ...state.byDoc, [docId]: patchList(state.byDoc[docId] ?? [], { ...existing, dataJson }) },
    }));
  },

  async undoInk(docId, pageIndex) {
    const key = historyKey(docId, pageIndex);
    const entry = get().history[key];
    const previous = entry?.past[entry.past.length - 1];
    if (previous === undefined) return;
    const platform = await getPlatform();
    const list = get().byDoc[docId] ?? [];
    const existing = list.find((o) => o.kind === 'ink' && o.pageIndex === pageIndex);
    const currentJson = existing?.dataJson ?? serializeInkData({ strokes: [] });
    if (existing) {
      const empty = parseInkData(previous).strokes.length === 0;
      if (empty) {
        await platform.deleteOverlay(existing.id);
        set((state) => ({
          byDoc: { ...state.byDoc, [docId]: (state.byDoc[docId] ?? []).filter((o) => o.id !== existing.id) },
        }));
      } else {
        await platform.updateOverlayData(existing.id, previous);
        set((state) => ({
          byDoc: { ...state.byDoc, [docId]: patchList(state.byDoc[docId] ?? [], { ...existing, dataJson: previous }) },
        }));
      }
    } else if (parseInkData(previous).strokes.length > 0) {
      // 上一版有笔画但记录已被删（全擦之后撤销）：重新建一条
      const created = await platform.createOverlay({ docId, kind: 'ink', pageIndex, dataJson: previous, filePath: '' });
      set((state) => ({ byDoc: { ...state.byDoc, [docId]: [...(state.byDoc[docId] ?? []), created] } }));
    }
    set((state) => {
      const cur = state.history[key] ?? { past: [], future: [] };
      return {
        history: {
          ...state.history,
          [key]: { past: cur.past.slice(0, -1), future: [...cur.future, currentJson] },
        },
      };
    });
  },

  async redoInk(docId, pageIndex) {
    const key = historyKey(docId, pageIndex);
    const entry = get().history[key];
    const next = entry?.future[entry.future.length - 1];
    if (next === undefined) return;
    await get().restoreInk(docId, pageIndex, next);
    set((state) => {
      const cur = state.history[key] ?? { past: [], future: [] };
      return {
        history: { ...state.history, [key]: { past: [...cur.past, next], future: cur.future.slice(0, -1) } },
      };
    });
  },

  /** 把一页写成指定快照：撤销/重做与清页共用 */
  async restoreInk(docId, pageIndex, dataJson) {
    const platform = await getPlatform();
    const list = get().byDoc[docId] ?? [];
    const existing = list.find((o) => o.kind === 'ink' && o.pageIndex === pageIndex);
    if (parseInkData(dataJson).strokes.length === 0) {
      if (!existing) return;
      await platform.deleteOverlay(existing.id);
      set((state) => ({
        byDoc: { ...state.byDoc, [docId]: (state.byDoc[docId] ?? []).filter((o) => o.id !== existing.id) },
      }));
      return;
    }
    if (existing) {
      await platform.updateOverlayData(existing.id, dataJson);
      set((state) => ({
        byDoc: { ...state.byDoc, [docId]: patchList(state.byDoc[docId] ?? [], { ...existing, dataJson }) },
      }));
      return;
    }
    const created = await platform.createOverlay({ docId, kind: 'ink', pageIndex, dataJson, filePath: '' });
    set((state) => ({ byDoc: { ...state.byDoc, [docId]: [...(state.byDoc[docId] ?? []), created] } }));
  },

  async clearInk(docId, pageIndex) {
    const list = get().byDoc[docId] ?? [];
    const existing = list.find((o) => o.kind === 'ink' && o.pageIndex === pageIndex);
    if (!existing) return;
    get().pushHistory(docId, pageIndex, existing.dataJson);
    await get().restoreInk(docId, pageIndex, serializeInkData({ strokes: [] }));
  },

  async addImage(docId, pageIndex, bytes, ext, rect) {
    const platform = await getPlatform();
    const id = newId();
    const filePath = await platform.saveOverlayImage(docId, id, bytes, ext);
    const overlay = await platform.createOverlay({
      id,
      docId,
      kind: 'image',
      pageIndex,
      dataJson: serializeImageData(rect),
      filePath,
    });
    set((state) => ({ byDoc: { ...state.byDoc, [docId]: [...(state.byDoc[docId] ?? []), overlay] } }));
    return overlay;
  },

  async moveImage(docId, id, rect) {
    const platform = await getPlatform();
    const existing = (get().byDoc[docId] ?? []).find((o) => o.id === id);
    if (!existing) return;
    const dataJson = serializeImageData(rect);
    await platform.updateOverlayData(id, dataJson);
    set((state) => ({
      byDoc: { ...state.byDoc, [docId]: patchList(state.byDoc[docId] ?? [], { ...existing, dataJson }) },
    }));
  },

  async replaceImage(docId, id, bytes, ext) {
    const platform = await getPlatform();
    const existing = (get().byDoc[docId] ?? []).find((o) => o.id === id);
    if (!existing) return;
    const filePath = await platform.saveOverlayImage(docId, id, bytes, ext);
    await platform.updateOverlayFile(id, filePath);
    set((state) => ({
      byDoc: { ...state.byDoc, [docId]: patchList(state.byDoc[docId] ?? [], { ...existing, filePath }) },
    }));
  },

  async remove(docId, id) {
    await (await getPlatform()).deleteOverlay(id);
    set((state) => ({
      byDoc: { ...state.byDoc, [docId]: (state.byDoc[docId] ?? []).filter((o) => o.id !== id) },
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

const EMPTY: Overlay[] = [];

export function useDocOverlays(docId: string | undefined): Overlay[] {
  return useOverlays((s) => (docId ? (s.byDoc[docId] ?? EMPTY) : EMPTY));
}

/** 某页的覆盖层（含 ink 合并后的数据，交给渲染层解析） */
export function overlaysForPage(list: readonly Overlay[], pageIndex: number): Overlay[] {
  return list.filter((o) => o.pageIndex === pageIndex);
}
