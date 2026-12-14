/**
 * 字形模型（B-079 / D-106）：人工补字的规范化落库形状。
 *
 * 为什么不用「文字层补丁」当真值：补丁里的坐标是 PDF 点空间，换设备、换分辨率、
 * 将来做双平面同步都对不上。glyph 表存的是相对页面宽高的 0~1 归一化坐标，
 * 还带五态与 rev —— 补字是人工真值，得能跨设备合并、能看出谁改过。
 *
 * 但运行时的选区 / 锚点 / 检索仍然只吃 `TextItemLike[]`（D-090）。所以这里
 * 提供的是**投影**：`patchToGlyphs` 把界面的增 / 删落成字形，`glyphsToPatch`
 * 把字形反投影回补丁。两条路都在 core 里且互逆，界面层无需知道存储换了。
 *
 * 删掉一个误认的字用 `state = 'rejected'` 表示，几何与原文从 `itemKey` 解析；
 * `ocrText` 直接存原来的键，保证「删 → 恢复」往返无损（见下方说明）。
 */
import { itemKey, parseItemKey, type PageTextPatch, type TextPatchBox } from './textPatch';
import type { TextItemLike } from './selection';

/** 五态按方案 §8 的合并优先级从高到低排列 */
export const GLYPH_STATES = ['confirmed', 'uncertain', 'missing', 'draft', 'rejected'] as const;
export type GlyphState = (typeof GLYPH_STATES)[number];

/** 与迁移 v6 的 glyph 表一一对应（列名 camelCase） */
export interface Glyph {
  id: string;
  docId: string;
  /** 1 起算的页码；DOCX 不落字形（无页坐标） */
  pageNo: number;
  x: number;
  y: number;
  w: number;
  h: number;
  columnIdx: number | null;
  rowIdx: number | null;
  isInlineNote: boolean;
  ocrText: string | null;
  ocrConf: number | null;
  text: string | null;
  state: GlyphState;
  rev: number;
  updatedAt: number;
  deviceId: string;
}

/** 同页内合并时的优先级：confirmed > uncertain > missing > draft > rejected */
export const GLYPH_STATE_RANK: Record<GlyphState, number> = {
  confirmed: 4,
  uncertain: 3,
  missing: 2,
  draft: 1,
  rejected: 0,
};

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** PDF 点空间 → 归一化 0~1；页面尺寸取不到时用 1 兜底，绝不产出 NaN */
export function normalizeRect(rect: Rect, pageWidth: number, pageHeight: number) {
  const pw = Math.max(1, pageWidth);
  const ph = Math.max(1, pageHeight);
  return {
    x: r6(clamp01(rect.x0 / pw)),
    y: r6(clamp01(rect.y0 / ph)),
    w: r6(clamp01((Math.max(rect.x0, rect.x1) - rect.x0) / pw)),
    h: r6(clamp01((Math.max(rect.y0, rect.y1) - rect.y0) / ph)),
  };
}

/** 归一化 → PDF 点空间；与 `normalizeRect` 互逆（六位小数，round1 的 0.1 容差稳得住） */
export function denormalizeRect(glyph: Pick<Glyph, 'x' | 'y' | 'w' | 'h'>, pageWidth: number, pageHeight: number): Rect {
  return {
    x0: r6(glyph.x * pageWidth),
    y0: r6(glyph.y * pageHeight),
    x1: r6((glyph.x + glyph.w) * pageWidth),
    y1: r6((glyph.y + glyph.h) * pageHeight),
  };
}

/** 被误认项的拒绝字形 id：由键确定，删 / 恢复往返不会换 id */
export const rejectedGlyphId = (key: string) => `rej:${key}`;

export interface GlyphContext {
  docId: string;
  pageNo: number;
  pageWidth: number;
  pageHeight: number;
  now: number;
  deviceId?: string;
}

/**
 * 一页补丁 → 字形列表。`prev` 用来沿用旧字形的 id / rev / 列行号，
 * 让「改一个字」不会变成「删掉再新建」——同步端靠 id 认人。
 */
export function patchToGlyphs(
  patch: PageTextPatch | null | undefined,
  ctx: GlyphContext,
  prev: readonly Glyph[] = [],
): Glyph[] {
  const out: Glyph[] = [];
  const oldById = new Map(prev.map((g) => [g.id, g]));
  for (const box of patch?.added ?? []) {
    if (box.text.trim() === '' || box.x1 <= box.x0 || box.y1 <= box.y0) continue;
    const rect = normalizeRect(box, ctx.pageWidth, ctx.pageHeight);
    const old = oldById.get(box.id);
    out.push({
      id: box.id,
      docId: ctx.docId,
      pageNo: ctx.pageNo,
      ...rect,
      columnIdx: old?.columnIdx ?? null,
      rowIdx: old?.rowIdx ?? null,
      isInlineNote: old?.isInlineNote ?? false,
      ocrText: old?.ocrText ?? null,
      ocrConf: old?.ocrConf ?? null,
      text: box.text,
      state: old && old.state !== 'rejected' ? old.state : 'confirmed',
      rev: old?.rev ?? 0,
      updatedAt: ctx.now,
      deviceId: old?.deviceId ?? ctx.deviceId ?? '',
    });
  }
  for (const key of patch?.removed ?? []) {
    if (typeof key !== 'string' || key === '') continue;
    const parsed = parseItemKey(key);
    const rect = parsed ? normalizeRect(parsed, ctx.pageWidth, ctx.pageHeight) : { x: 0, y: 0, w: 0, h: 0 };
    const id = rejectedGlyphId(key);
    const old = oldById.get(id);
    out.push({
      id,
      docId: ctx.docId,
      pageNo: ctx.pageNo,
      ...rect,
      columnIdx: old?.columnIdx ?? null,
      rowIdx: old?.rowIdx ?? null,
      isInlineNote: false,
      // 直接存键：反投影时原样吐回，浮点往返不会把 itemKey 的 0.1 量化磨掉
      ocrText: key,
      ocrConf: old?.ocrConf ?? null,
      text: parsed?.str ?? null,
      state: 'rejected',
      rev: old?.rev ?? 0,
      updatedAt: ctx.now,
      deviceId: old?.deviceId ?? ctx.deviceId ?? '',
    });
  }
  return out;
}

/** 一页字形 → 补丁。只投影能进入文字层的字形；拒绝项变回 removed 键 */
export function glyphsToPatch(
  glyphs: readonly Glyph[],
  pageWidth: number,
  pageHeight: number,
): PageTextPatch {
  const added: TextPatchBox[] = [];
  const removed: string[] = [];
  for (const g of glyphs) {
    if (g.state === 'rejected') {
      if (g.ocrText) removed.push(g.ocrText);
      continue;
    }
    if (!g.text || g.text.trim() === '' || g.w <= 0 || g.h <= 0) continue;
    added.push({ id: g.id, text: g.text, ...denormalizeRect(g, pageWidth, pageHeight) });
  }
  return { added, removed };
}

/** 一书的字形 → 每页补丁；尺寸缺失的页先给空补丁，尺寸就绪后会重算 */
export function glyphPatches(
  glyphs: readonly Glyph[],
  sizeOf: (pageNo: number) => { width: number; height: number } | null | undefined,
): Map<number, PageTextPatch> {
  const byPage = new Map<number, Glyph[]>();
  for (const g of glyphs) {
    const list = byPage.get(g.pageNo);
    if (list) list.push(g);
    else byPage.set(g.pageNo, [g]);
  }
  const out = new Map<number, PageTextPatch>();
  for (const [page, list] of byPage) {
    const size = sizeOf(page);
    if (!size || size.width <= 0 || size.height <= 0) continue;
    const patch = glyphsToPatch(list, size.width, size.height);
    if (patch.added.length > 0 || patch.removed.length > 0) out.set(page, patch);
  }
  return out;
}

/**
 * 双平面合并（P4 用，本轮只提供纯函数与单测，不接线）：
 * 先比状态优先级，再比 rev，最后比 deviceId —— 与方案 §8 的字段级 LWW 一致。
 */
export function mergeGlyph(a: Glyph, b: Glyph): Glyph {
  if (a.id !== b.id) throw new Error('mergeGlyph: different ids');
  const rankA = GLYPH_STATE_RANK[a.state];
  const rankB = GLYPH_STATE_RANK[b.state];
  if (rankA !== rankB) return rankA > rankB ? a : b;
  if (a.rev !== b.rev) return a.rev > b.rev ? a : b;
  return a.deviceId >= b.deviceId ? a : b;
}

/** 从缓存读回一行：坏字段只丢这一行，不让整本书打不开 */
export function parseGlyph(raw: unknown): Glyph | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id === '' || typeof o.docId !== 'string') return null;
  if (!num(o.pageNo) || !num(o.x) || !num(o.y) || !num(o.w) || !num(o.h)) return null;
  const state = typeof o.state === 'string' && (GLYPH_STATES as readonly string[]).includes(o.state)
    ? (o.state as GlyphState)
    : 'draft';
  return {
    id: o.id,
    docId: o.docId,
    pageNo: o.pageNo!,
    x: o.x as number,
    y: o.y as number,
    w: o.w as number,
    h: o.h as number,
    columnIdx: num(o.columnIdx) ? (o.columnIdx as number) : null,
    rowIdx: num(o.rowIdx) ? (o.rowIdx as number) : null,
    isInlineNote: o.isInlineNote === true,
    ocrText: typeof o.ocrText === 'string' ? o.ocrText : null,
    ocrConf: num(o.ocrConf) ? (o.ocrConf as number) : null,
    text: typeof o.text === 'string' ? o.text : null,
    state,
    rev: num(o.rev) ? (o.rev as number) : 0,
    updatedAt: num(o.updatedAt) ? (o.updatedAt as number) : 0,
    deviceId: typeof o.deviceId === 'string' ? o.deviceId : '',
  };
}

/** rejected 字形在反投影时只认 ocrText；:text 仅作人读注释，旧数据缺它也照常恢复 */
export function rejectedKeyOf(glyph: Glyph): string | null {
  return glyph.state === 'rejected' ? glyph.ocrText : null;
}

/** 供选区等处以 `TextItemLike` 形状复用被删项的键（与 itemKey 同一判据） */
export function keyOfRemoved(item: TextItemLike): string {
  return itemKey(item);
}

/**
 * 写库时判断「内容是否真的变了」：坐标按六位小数比，避免投影往返的
 * 0.0002 点误差把 rev 一路推高。没变就沿用原 rev 与时间戳。
 */
export function glyphContentEqual(a: Glyph, b: Glyph): boolean {
  const coord = (g: Glyph) => [g.x, g.y, g.w, g.h].map((v) => v.toFixed(6)).join(',');
  return (
    coord(a) === coord(b) &&
    a.text === b.text &&
    a.state === b.state &&
    a.ocrText === b.ocrText &&
    a.columnIdx === b.columnIdx &&
    a.rowIdx === b.rowIdx &&
    a.isInlineNote === b.isInlineNote
  );
}

/** 写前把 rev 抬上去：内容没变沿用原值，变了 +1，新增从 0 起 */
export function bumpGlyphRevs(old: readonly Glyph[], incoming: readonly Glyph[], now: number): Glyph[] {
  const byId = new Map(old.map((g) => [g.id, g]));
  return incoming.map((g) => {
    const prev = byId.get(g.id);
    if (prev && glyphContentEqual(prev, g)) return prev;
    return { ...g, rev: (prev?.rev ?? -1) + 1, updatedAt: now };
  });
}
