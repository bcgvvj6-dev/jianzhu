/**
 * 锚点：批注在文档中的位置。
 * 铁律：只存与缩放无关的归一化坐标（scale=1 的视口坐标，原点左上，单位 PDF 点），
 * 禁止存屏幕像素；序列化后写入 annotations.anchor_json。
 *
 * 重定位顺序：坐标/CFI → prefix + text + suffix 模糊匹配 → failed(lost)。
 */
import type { Rect, TextItemLike } from './selection';
import { readingOrder, unionRect } from './selection';
import { detectVertical } from './verticalDetect';
import { isIdeograph } from './text';

export type PdfRectTuple = [number, number, number, number];

/**
 * 跨页选区里的一页（B-009）：跨页批注的锚点必然是多段几何，
 * 每页各存自己的矩形；`page` 仍记起始页，供跳转、角标与旧代码使用。
 */
export interface PdfSpan {
  page: number;
  rects: PdfRectTuple[];
}

export interface PdfTextAnchor {
  kind: 'pdf';
  page: number;
  rects: PdfRectTuple[];
  /** 跨页时每页的矩形；缺省即单页（旧数据与原样，不需要迁移） */
  pages?: PdfSpan[];
  prefix: string;
  suffix: string;
  text: string;
}

export interface CfiTextAnchor {
  kind: 'cfi';
  cfi: string;
  prefix: string;
  suffix: string;
  text: string;
}

export interface PageAnchor {
  kind: 'page';
  page: number;
}

export interface SectionAnchor {
  kind: 'section';
  tocIndex: number;
}

export interface BookAnchor {
  kind: 'book';
}

export type Anchor = PdfTextAnchor | CfiTextAnchor | PageAnchor | SectionAnchor | BookAnchor;
export type AnchorKind = Anchor['kind'];
export type AnnotationScope = 'text' | 'page' | 'section' | 'book';

/**
 * 词典锚点：只作为「批注链接的目标」，不是正文位置（D-051）。
 * 刻意不进 Anchor 联合——批注自身只标在书上，把词典塞进 Anchor 会让
 * 所有「锚点 → 位置」的分支都要处理一个永远不该出现的分支。
 */
export interface DictAnchor {
  kind: 'dict';
  entryId: string;
}

/** 链接目标可以是正文锚点，也可以是词典条目 */
export type LinkAnchor = Anchor | DictAnchor;

export type RelocateResult =
  | { status: 'exact'; page: number; rects: Rect[] }
  | { status: 'fuzzy'; page: number; rects: Rect[] }
  | { status: 'lost' };

export const CONTEXT_LENGTH = 30;

const SCHEMA: Record<AnchorKind, readonly string[]> = {
  pdf: ['kind', 'page', 'rects', 'pages', 'prefix', 'suffix', 'text'],
  cfi: ['kind', 'cfi', 'prefix', 'suffix', 'text'],
  page: ['kind', 'page'],
  section: ['kind', 'tocIndex'],
  book: ['kind'],
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** 归一化矩形元组：保证 x0≤x1、y0≤y1，保留两位小数，去掉退化矩形 */
export function normalizeRectTuples(rects: readonly Rect[]): PdfRectTuple[] {
  const out: PdfRectTuple[] = [];
  for (const r of rects) {
    const x0 = round2(Math.min(r.x0, r.x1));
    const y0 = round2(Math.min(r.y0, r.y1));
    const x1 = round2(Math.max(r.x0, r.x1));
    const y1 = round2(Math.max(r.y0, r.y1));
    if (x1 - x0 <= 0.01 || y1 - y0 <= 0.01) continue;
    out.push([x0, y0, x1, y1]);
  }
  return out;
}

export function tuplesToRects(rects: readonly PdfRectTuple[]): Rect[] {
  return rects.map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 }));
}

/** 取选中位置前/后各 ≤CONTEXT_LENGTH 个字符作为重定位上下文 */
export function contextAround(pageText: string, start: number, end: number, length = CONTEXT_LENGTH): { prefix: string; suffix: string } {
  const s = Math.max(0, Math.min(start, pageText.length));
  const e = Math.max(s, Math.min(end, pageText.length));
  return {
    prefix: pageText.slice(Math.max(0, s - length), s),
    suffix: pageText.slice(e, e + length),
  };
}

export interface MakePdfAnchorInput {
  page: number;
  rects: readonly Rect[];
  text: string;
  /** 页全文，用于裁出 prefix/suffix；缺省则用 text 自身兜底（上下文为空） */
  pageText?: string;
  /** 选区在 pageText 中的起止偏移；缺省按 text 在 pageText 中首次出现定位 */
  range?: { start: number; end: number };
  /** 跨页选区：每页各自的矩形；多于一项时写进 pages（起始页仍取最小页） */
  spans?: readonly { page: number; rects: readonly Rect[] }[];
}

export function makePdfAnchor(input: MakePdfAnchorInput): PdfTextAnchor | null {
  // 跨页：每页单独归一化，丢掉空页；一页都没有就不成锚点
  const spans: PdfSpan[] = [];
  for (const span of input.spans ?? []) {
    const rects = normalizeRectTuples(span.rects);
    if (rects.length === 0) continue;
    spans.push({ page: Math.max(1, Math.floor(span.page)), rects });
  }
  const first = spans.length > 0 ? spans[0]! : null;
  const rects = first ? first.rects : normalizeRectTuples(input.rects);
  const text = input.text.trim();
  if (rects.length === 0 || text === '') return null;
  let prefix = '';
  let suffix = '';
  const pageText = input.pageText;
  if (pageText) {
    let range = input.range;
    if (!range) {
      const at = pageText.indexOf(text);
      range = at >= 0 ? { start: at, end: at + text.length } : undefined;
    }
    if (range) ({ prefix, suffix } = contextAround(pageText, range.start, range.end));
  }
  const page = first ? first.page : Math.max(1, Math.floor(input.page));
  const anchor: PdfTextAnchor = { kind: 'pdf', page, rects, prefix, suffix, text };
  // 只有跨页才写 pages：单页锚点保持旧形状，数据库里不会多出一个字段
  if (spans.length > 1) anchor.pages = spans;
  return anchor;
}

/** 落在指定页的矩形：跨页锚点按页取，单页锚点只在起始页有 */
export function rectsOnPage(anchor: PdfTextAnchor, page: number): Rect[] {
  if (anchor.pages && anchor.pages.length > 0) {
    const span = anchor.pages.find((s) => s.page === page);
    return span ? tuplesToRects(span.rects) : [];
  }
  return page === anchor.page ? tuplesToRects(anchor.rects) : [];
}

/** 锚点覆盖的页（升序）；单页锚点返回一页 */
export function anchorPages(anchor: PdfTextAnchor): number[] {
  if (anchor.pages && anchor.pages.length > 0) return anchor.pages.map((s) => s.page).sort((a, b) => a - b);
  return [anchor.page];
}

export function makeCfiAnchor(cfi: string, text: string, prefix = '', suffix = ''): CfiTextAnchor {
  return { kind: 'cfi', cfi, prefix, suffix, text };
}

export function scopeOfAnchor(anchor: Anchor): AnnotationScope {
  switch (anchor.kind) {
    case 'pdf':
    case 'cfi':
      return 'text';
    case 'page':
      return 'page';
    case 'section':
      return 'section';
    case 'book':
      return 'book';
  }
}

export function serializeAnchor(anchor: Anchor | DictAnchor): string {
  return JSON.stringify(anchor);
}

function isNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

/** 解析并校验锚点；任何字段不符返回 null（旧数据损坏时按 lost 处理，不抛错） */
export function parseAnchor(json: string | null | undefined): Anchor | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  if (!isString(kind) || !(kind in SCHEMA)) return null;
  const extra = Object.keys(obj).filter((k) => !SCHEMA[kind as AnchorKind].includes(k));
  if (extra.length > 0) return null;

  switch (kind as AnchorKind) {
    case 'pdf': {
      const rects = obj.rects;
      if (!isNumber(obj.page) || obj.page < 1) return null;
      if (!Array.isArray(rects) || rects.length === 0) return null;
      const ok = rects.every(
        (r) => Array.isArray(r) && r.length === 4 && r.every(isNumber),
      );
      if (!ok) return null;
      if (!isString(obj.text) || !isString(obj.prefix) || !isString(obj.suffix)) return null;
      // 跨页段：字段必须完整，任何一段坏了整条锚点按无效处理（宁可 lost，不猜位置）
      let pages: PdfSpan[] | undefined;
      if (obj.pages !== undefined) {
        if (!Array.isArray(obj.pages) || obj.pages.length === 0) return null;
        const spans: PdfSpan[] = [];
        for (const raw of obj.pages) {
          if (!raw || typeof raw !== 'object') return null;
          const span = raw as Record<string, unknown>;
          if (!isNumber(span.page) || span.page < 1) return null;
          if (!Array.isArray(span.rects) || span.rects.length === 0) return null;
          if (!span.rects.every((r) => Array.isArray(r) && r.length === 4 && r.every(isNumber))) return null;
          spans.push({ page: Math.floor(span.page), rects: span.rects as PdfRectTuple[] });
        }
        pages = spans;
      }
      return {
        kind: 'pdf',
        page: Math.floor(obj.page),
        rects: rects as PdfRectTuple[],
        ...(pages ? { pages } : {}),
        prefix: obj.prefix,
        suffix: obj.suffix,
        text: obj.text,
      };
    }
    case 'cfi': {
      if (!isString(obj.cfi) || !isString(obj.text) || !isString(obj.prefix) || !isString(obj.suffix)) return null;
      return { kind: 'cfi', cfi: obj.cfi, text: obj.text, prefix: obj.prefix, suffix: obj.suffix };
    }
    case 'page': {
      if (!isNumber(obj.page) || obj.page < 1) return null;
      return { kind: 'page', page: Math.floor(obj.page) };
    }
    case 'section': {
      if (!isNumber(obj.tocIndex) || obj.tocIndex < 0) return null;
      return { kind: 'section', tocIndex: Math.floor(obj.tocIndex) };
    }
    case 'book':
      return { kind: 'book' };
  }
}

/** 解析词典锚点；字段不符或有多余字段一律返回 null */
export function parseDictAnchor(json: string | null | undefined): DictAnchor | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== 'dict') return null;
  const keys = Object.keys(obj);
  if (keys.length !== 2) return null;
  if (typeof obj.entryId !== 'string' || obj.entryId === '') return null;
  return { kind: 'dict', entryId: obj.entryId };
}

/** 链接目标锚点：先按正文锚点解析，再试词典锚点 */
export function parseLinkAnchor(json: string | null | undefined): LinkAnchor | null {
  return parseAnchor(json) ?? parseDictAnchor(json);
}

/**
 * 折叠所有空白并统一全角空格，再做 NFKC，用于模糊匹配。
 *
 * **为什么加 NFKC（D-126）**：刻本里「⽂」（康熙部首 U+2F00）与「文」是两个字面不同的码位，
 * 检索、锚点重定位都是按字符比，不做兼容归一就永远对不上。NFKC 同时把全角西文、兼容
 * 汉字（U+F900–FAFF）并到统一码位，副作用是「㈱」这类兼容字符会展开成多个字符——
 * 所以逐字归一、一个原字符的框按展开后的字数均分（见 `buildPageTextIndex`）。
 */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').replace(/[\s\u3000]+/g, '');
}

export interface PageTextIndex {
  /** 去掉空白后的页文本 */
  text: string;
  /** 每个字符一个矩形，与 text 一一对应 */
  rects: Rect[];
  /**
   * 字符之后是否是「词边界」（原文里的空白或文本项结尾）。
   * 文本本身抹掉了空白，双击选词要靠这份标记才不会被连成一串（B-013）。
   */
  breaks: boolean[];
}

export interface PageTextIndexOptions {
  /** 页面方向；缺省按几何判定（`detectVertical`） */
  vertical?: boolean;
  /**
   * `reading`（默认）按阅读顺序排，`source` 保持传入顺序。
   * 传入顺序来自内容流 / 识别词序，不保证是阅读顺序（P2-5）；`source` 只给旧锚点兜底用。
   */
  order?: 'reading' | 'source';
}

/**
 * 由文本项构建「每字一矩形」索引。横向文字按 x 均分字宽，竖向文字按 y 均分字高；
 * 依据文本项自身长宽比自动判断，避免调用方关心方向。
 * 原文的空白与文本项结尾记为词边界，供双击选词使用。
 *
 * **默认按阅读顺序排**（P2-5）：横排按行、竖排按列（`selection.ts#readingOrder`）。
 * 不排的话，「同一行的字下标连续」「同一列的字下标连续」只是碰巧成立——
 * 三击选行 / 选列、锚点连续切片、方向键逐字移动全都建立在这个前提上。
 *
 * **逐字做 NFKC**（D-126）：整串先归一的话，「㈱」这种兼容字符会一拆多，
 * 而框还是按原字分的，`text` 与 `rects` 就对不上号了。这里先按原字符切槽
 * （几何只认原字），再把一个原字符归一出来的每个字符均分它的槽。
 */
export function buildPageTextIndex(items: readonly TextItemLike[], options: PageTextIndexOptions = {}): PageTextIndex {
  const ordered =
    options.order === 'source'
      ? items
      : readingOrder(items, options.vertical ?? detectVertical(items));
  const text: string[] = [];
  const rects: Rect[] = [];
  const breaks: boolean[] = [];
  for (const item of ordered) {
    // 先按原字符切槽：空白只记词边界，不占槽
    const slots: { chars: string[]; boundaryBefore: boolean }[] = [];
    let boundary = false;
    for (const raw of item.str) {
      if (/\s/.test(raw)) {
        boundary = true;
        continue;
      }
      const normalized = raw.normalize('NFKC').replace(/[\s\u3000]+/g, '');
      if (normalized === '') continue;
      slots.push({ chars: [...normalized], boundaryBefore: boundary });
      boundary = false;
    }
    const n = slots.length;
    if (n === 0) continue;
    const w = item.x1 - item.x0;
    const h = item.y1 - item.y0;
    const vertical = h > w * 1.5 && n > 1;
    // 原字符的槽：横向按 x 均分，竖向按 y 均分
    const slotBox = (k: number): Rect =>
      n === 1
        ? { x0: item.x0, y0: item.y0, x1: item.x1, y1: item.y1 }
        : vertical
          ? { x0: item.x0, y0: item.y0 + (h / n) * k, x1: item.x1, y1: item.y0 + (h / n) * (k + 1) }
          : { x0: item.x0 + (w / n) * k, y0: item.y0, x1: item.x0 + (w / n) * (k + 1), y1: item.y1 };
    slots.forEach((slot, k) => {
      if (slot.boundaryBefore && breaks.length > 0) breaks[breaks.length - 1] = true;
      const box = slotBox(k);
      const m = slot.chars.length;
      slot.chars.forEach((ch, j) => {
        text.push(ch);
        if (m === 1) {
          rects.push(box);
        } else if (vertical) {
          const step = (box.y1 - box.y0) / m;
          rects.push({ x0: box.x0, y0: box.y0 + step * j, x1: box.x1, y1: box.y0 + step * (j + 1) });
        } else {
          const step = (box.x1 - box.x0) / m;
          rects.push({ x0: box.x0 + step * j, y0: box.y0, x1: box.x0 + step * (j + 1), y1: box.y1 });
        }
        breaks.push(false);
      });
    });
    // 文本项结尾天然是词边界：两个 item 之间没有空白字符，但也不该连成一个词
    if (breaks.length > 0) breaks[breaks.length - 1] = true;
  }
  return { text: text.join(''), rects, breaks };
}

export interface TextMatch {
  start: number;
  end: number;
  /** 命中前缀/后缀上下文越完整，分数越高 */
  score: number;
}

/**
 * 在源文本中查找选区：中心文本必须整体命中（空白已抹平，跨行断裂也能对上），
 * prefix/suffix 命中越多分数越高；两者都命中记 2（exact），否则记 1（fuzzy）。
 * 上下文为空时无法判定位置质量，同样记 1。
 */
export function findInText(index: PageTextIndex, anchor: Pick<PdfTextAnchor, 'text' | 'prefix' | 'suffix'>): TextMatch | null {
  const needle = normalizeText(anchor.text);
  if (needle === '') return null;
  const hay = index.text;
  const prefix = normalizeText(anchor.prefix);
  const suffix = normalizeText(anchor.suffix);
  const hasContext = prefix !== '' || suffix !== '';

  let best: TextMatch | null = null;
  for (let from = hay.indexOf(needle); from >= 0; from = hay.indexOf(needle, from + 1)) {
    const end = from + needle.length;
    const headOk = prefix === '' || hay.slice(Math.max(0, from - prefix.length), from).endsWith(prefix);
    const tailOk = suffix === '' || hay.slice(end, end + suffix.length) === suffix;
    const score = hasContext ? (headOk ? 1 : 0) + (tailOk ? 1 : 0) : 1;
    if (!best || score > best.score) best = { start: from, end, score };
    if (score >= 2) break;
  }
  return best;
}

/**
 * 在一页的文本项里找锚点：先按阅读顺序索引找，找不到（或不够准）再退回**传入顺序**。
 *
 * 为什么要兜底：索引改成按阅读顺序排之后，旧锚点存的那段连续切片可能是按
 * 传入顺序切的——两边顺序不一致时，那段文字在阅读顺序里根本不连续，
 * `findInText` 会直接判 lost，让用户看到一批「原位置找不到这段文字」。
 * 宁可多建一次索引，也不能因为换了个排序口径就把已有批注全判死。
 */
export function findInPageItems(
  items: readonly TextItemLike[],
  anchor: Pick<PdfTextAnchor, 'text' | 'prefix' | 'suffix'>,
  options: { vertical?: boolean } = {},
): { index: PageTextIndex; match: TextMatch } | null {
  const reading = buildPageTextIndex(items, options);
  const hit = findInText(reading, anchor);
  if (hit && hit.score >= 2) return { index: reading, match: hit };
  const source = buildPageTextIndex(items, { ...options, order: 'source' });
  const back = findInText(source, anchor);
  if (!back) return hit ? { index: reading, match: hit } : null;
  if (!hit || back.score > hit.score) return { index: source, match: back };
  return { index: reading, match: hit };
}

/** 把字符区间合并成高亮矩形（同列/同行相邻则合并） */
export function rectsForRange(index: PageTextIndex, start: number, end: number): Rect[] {
  const rects = index.rects.slice(Math.max(0, start), Math.max(start, end));
  if (rects.length === 0) return [];
  const merged: Rect[] = [];
  let cur: Rect = { ...rects[0]! };
  for (const r of rects.slice(1)) {
    const sameRow = Math.abs(r.y0 - cur.y0) < 1 && Math.abs(r.y1 - cur.y1) < 1;
    const sameCol = Math.abs(r.x0 - cur.x0) < 1 && Math.abs(r.x1 - cur.x1) < 1;
    if (sameRow) {
      cur = { x0: Math.min(cur.x0, r.x0), y0: Math.min(cur.y0, r.y0), x1: Math.max(cur.x1, r.x1), y1: Math.max(cur.y1, r.y1) };
    } else if (sameCol) {
      cur = { x0: Math.min(cur.x0, r.x0), y0: Math.min(cur.y0, r.y0), x1: Math.max(cur.x1, r.x1), y1: Math.max(cur.y1, r.y1) };
    } else {
      merged.push(cur);
      cur = { ...r };
    }
  }
  merged.push(cur);
  return merged;
}

export interface PageSource {
  page: number;
  items: readonly TextItemLike[];
}

/**
 * 重定位 PDF 锚点：先查锚点所在页，再全文逐页查；
 * 上下文完全命中记为 exact，否则 fuzzy，全无命中 lost。
 */
export function relocatePdfAnchor(anchor: PdfTextAnchor, pages: readonly PageSource[]): RelocateResult {
  if (pages.length === 0) return { status: 'lost' };
  const ordered = pages.slice().sort((a, b) => {
    const da = Math.abs(a.page - anchor.page);
    const db = Math.abs(b.page - anchor.page);
    return da - db;
  });
  for (const page of ordered) {
    const found = findInPageItems(page.items, anchor);
    if (!found) continue;
    const rects = rectsForRange(found.index, found.match.start, found.match.end);
    if (rects.length === 0) continue;
    return { status: found.match.score === 2 ? 'exact' : 'fuzzy', page: page.page, rects };
  }
  return { status: 'lost' };
}

/** 选区包围盒（供角标定位） */
export function anchorBounds(anchor: PdfTextAnchor): Rect | null {
  return unionRect(tuplesToRects(anchor.rects));
}

/** 指定页上的包围盒（跨页批注的角标画在起始页） */
export function anchorBoundsOnPage(anchor: PdfTextAnchor, page: number): Rect | null {
  return unionRect(rectsOnPage(anchor, page));
}

/**
 * 命中点对应的字符下标：先找「点落在矩形内」的字，找不到就取中心最近的字。
 * 用于双击选词、三击选行与键盘选择（B-013）——这些手势都没有矩形可算。
 */
export function charIndexAt(index: PageTextIndex, x: number, y: number): number {
  let nearest = -1;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < index.rects.length; i++) {
    const r = index.rects[i]!;
    if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) return i;
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    const d = Math.hypot(x - cx, y - cy);
    if (d < best) {
      best = d;
      nearest = i;
    }
  }
  return nearest;
}

const WORD_CHAR = /[A-Za-z0-9\u00C0-\u024F'’-]/;

export interface CharRange {
  start: number;
  end: number;
}

/**
 * 双击选词：汉字取连续表意字（不跨标点），西文数字取连续词字，标点只选一个。
 * 中文没有词边界，按「连续汉字」选最符合直觉——双击「训诂」不会把「训诂之学」全选。
 */
export function wordRangeAt(index: PageTextIndex, x: number, y: number): CharRange | null {
  const at = charIndexAt(index, x, y);
  if (at < 0) return null;
  const ch = index.text[at] ?? '';
  if (ch === '') return null;
  const base = index.rects[at]!;
  // 页文本索引抹掉了空白，跨行处「second」与「line」会连成一个词；
  // 用几何兜住：只在同一行（或竖排同一列）内扩，不靠字符串自身判断。
  const vertical = base.y1 - base.y0 > (base.x1 - base.x0) * 1.5;
  const onSameLine = (r: Rect): boolean => {
    if (vertical) {
      const w = Math.min(base.x1, r.x1) - Math.max(base.x0, r.x0);
      return w > Math.min(base.x1 - base.x0, r.x1 - r.x0) * 0.5;
    }
    const h = Math.min(base.y1, r.y1) - Math.max(base.y0, r.y0);
    return h > Math.min(base.y1 - base.y0, r.y1 - r.y0) * 0.5;
  };
  const same = (c: string): boolean => {
    if (ch === '') return false;
    if (isIdeograph(ch)) return isIdeograph(c);
    if (WORD_CHAR.test(ch)) return WORD_CHAR.test(c);
    return false;
  };
  if (!same(ch)) return { start: at, end: at + 1 };
  let start = at;
  let end = at + 1;
  // 词边界优先：原文里的空白与文本项结尾都在 breaks 里，比几何判断更准
  while (
    start > 0 &&
    !index.breaks[start - 1] &&
    same(index.text[start - 1] ?? '') &&
    onSameLine(index.rects[start - 1]!)
  ) start--;
  while (
    end < index.text.length &&
    !index.breaks[end - 1] &&
    same(index.text[end] ?? '') &&
    onSameLine(index.rects[end]!)
  ) end++;
  return { start, end };
}

/** 三击选行：与命中字垂直重叠过半的连续字（竖排时等同于选一列里的一段） */
export function rowRangeAt(index: PageTextIndex, x: number, y: number): CharRange | null {
  const at = charIndexAt(index, x, y);
  if (at < 0) return null;
  const base = index.rects[at]!;
  const sameRow = (r: Rect): boolean => {
    const top = Math.max(base.y0, r.y0);
    const bottom = Math.min(base.y1, r.y1);
    const overlap = bottom - top;
    return overlap > Math.min(base.y1 - base.y0, r.y1 - r.y0) * 0.5;
  };
  let start = at;
  let end = at + 1;
  while (start > 0 && sameRow(index.rects[start - 1]!)) start--;
  while (end < index.rects.length && sameRow(index.rects[end]!)) end++;
  // 行内顺序：下标连续即行内顺序（索引按阅读顺序排，同一行的字下标相邻）
  return { start, end };
}

/**
 * 竖排页的「一行」= 一列（P2-3）。
 *
 * 竖排的阅读单位是**列**，不是横带：三击、`Home`、`End` 若还按 y 取「同一行」，
 * 会选中一条横跨多列的横带，把几列毫不相干的字连成一段引文（实测竖排页三击得到的
 * 引文是「农羲是庖」这种跨列乱序）。
 *
 * 判据与 `rowRangeAt` 对称：横向区间重叠过半即同列。**前提是索引里同一列的字连续**——
 * 索引默认按阅读顺序排（竖排即按列排），所以这一条由 `buildPageTextIndex` 保证；
 * 传 `order: 'source'` 或遇到列内交错的内容流时，会退化成只选中相邻的几个字，不会选错整页。
 */
export function columnRangeAt(index: PageTextIndex, x: number, y: number): CharRange | null {
  const at = charIndexAt(index, x, y);
  if (at < 0) return null;
  const base = index.rects[at]!;
  const sameColumn = (r: Rect): boolean => {
    const left = Math.max(base.x0, r.x0);
    const right = Math.min(base.x1, r.x1);
    return right - left > Math.min(base.x1 - base.x0, r.x1 - r.x0) * 0.5;
  };
  let start = at;
  let end = at + 1;
  while (start > 0 && sameColumn(index.rects[start - 1]!)) start--;
  while (end < index.rects.length && sameColumn(index.rects[end]!)) end++;
  return { start, end };
}

/** 两点之间按阅读顺序取区间（Shift 扩选） */
export function rangeBetween(a: number, b: number): CharRange {
  return a <= b ? { start: a, end: b + 1 } : { start: b, end: a + 1 };
}

/** 键盘移动一格：给当前下标与步长，夹在文本范围内 */
export function stepIndex(index: PageTextIndex, at: number, step: number): number {
  if (index.text.length === 0) return 0;
  return Math.min(index.text.length - 1, Math.max(0, at + step));
}

/**
 * 上下方向键：找「上一行 / 下一行」里水平位置最近的字。
 * 页面上没有行结构，只能按矩形几何找：先按纵向距离分档，再比横向偏离。
 */
export function lineNeighbor(index: PageTextIndex, at: number, dir: -1 | 1): number {
  const base = index.rects[at];
  if (!base) return at;
  const baseY = (base.y0 + base.y1) / 2;
  const baseX = (base.x0 + base.x1) / 2;
  let best = at;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < index.rects.length; i++) {
    if (i === at) continue;
    const r = index.rects[i]!;
    const cy = (r.y0 + r.y1) / 2;
    const dy = (cy - baseY) * dir;
    if (dy <= 1) continue;
    const cx = (r.x0 + r.x1) / 2;
    // 行距优先：同一行的横向偏离再大也不该跳到更远的行
    const score = dy * 12 + Math.abs(cx - baseX);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * 选区命中的「首字～末字」在页面文本索引里的字符区间（D-118 / B-095）。
 *
 * 拖动选区是按行取交集的，逐行拼出来的串跳过了行与行之间的字，在页面里搜不到；
 * 而锚点靠 `findInText` 重定位，于是每条多行批注一生下来就是「找不到这段文字」。
 * 这里按矩形带（每行的选中部分）在 `index.rects` 里扫出首末字符下标，
 * 调用方拿它切连续文本，锚点从此可搜、可重定位。
 */
export function contiguousRangeOf(
  index: PageTextIndex,
  bands: readonly Rect[],
): { start: number; end: number } | null {
  if (bands.length === 0) return null;
  let start = -1;
  let end = -1;
  for (let i = 0; i < index.rects.length; i += 1) {
    const r = index.rects[i]!;
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    const inside = bands.some((b) => cx >= b.x0 - 1 && cx <= b.x1 + 1 && cy >= b.y0 - 1 && cy <= b.y1 + 1);
    if (!inside) continue;
    if (start < 0) start = i;
    end = i;
  }
  if (start < 0 || end < start) return null;
  return { start, end: end + 1 };
}

/**
 * 把索引区间还原成「带空白」的可读文本（D-118）。
 *
 * `index.text` 抹掉了空白，直接切片会得到 `equickbrownfox…` 这样一串粘在一起的字，
 * 卡片里既读不出、也不会换行（整段塞成一行还压到最小字号）。索引里本来就有
 * `breaks`（B-013 为双击选词留的）——按它把空格补回来即可，`findInText` 会再归一化，
 * 搜索与重定位不受影响。
 */
export function readableSlice(index: PageTextIndex, start: number, end: number): string {
  const from = Math.max(0, Math.min(start, index.text.length));
  const to = Math.max(from, Math.min(end, index.text.length));
  let out = '';
  for (let i = from; i < to; i += 1) {
    out += index.text[i];
    if (index.breaks[i]) out += ' ';
  }
  return out.replace(/\s+$/, '');
}

/**
 * 锚点切片比用户真正划中的引文多出多少（P2-4）。
 *
 * 锚点必须存**连续切片**才能被 `findInText` 搜到、可重定位（D-118），代价是：
 * 竖排多列（或横排多行）时切片会把中间没选中的字也包进来。卡片上的引文仍是用户
 * 真正划中的那段（`quoteText`），所以两者本来就可以不一致——这里把这个差量出来，
 * 超过 `QUOTE_DRIFT_HINT` 就在卡片上标一句「含相邻行列」，免得用户以为
 * 「按引文重定位」找错了地方。
 *
 * 返回 0 表示切片不比引文长（正常情形）；引文为空时返回 1 表示「无从比较」。
 */
export const QUOTE_DRIFT_HINT = 0.5;

export function quoteDrift(anchorText: string, quoteText: string): number {
  const slice = normalizeText(anchorText).length;
  const quote = normalizeText(quoteText).length;
  if (quote === 0) return slice > 0 ? 1 : 0;
  return Math.max(0, (slice - quote) / quote);
}
