/**
 * 竖向（右起）文字选择：把 pdf.js 的文本项聚成列，列按 x 降序，列内按 y 排序；
 * 用拖拽矩形与列求交得到字符范围。
 *
 * 坐标约定：全部为「归一化页坐标」——scale=1 的视口坐标，原点左上，y 向下，
 * 单位为 PDF 点。渲染时统一乘以当前缩放即可，禁止传入屏幕像素。
 */

import { charBoundaries, cleanText, needsSpaceBetween } from './text';

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TextItemLike {
  str: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Column {
  /** 从右到左的序号，0 = 最右列（竖排阅读的第一列） */
  index: number;
  x0: number;
  x1: number;
  items: TextItemLike[];
}

export interface VerticalSelection {
  columns: Column[];
  /** 按「右列优先、列内自上而下」拼接的文本，列之间不插分隔符 */
  text: string;
  /** 合并后的高亮矩形（同一列内相邻字符合并成一段） */
  rects: Rect[];
}

export interface SelectOptions {
  /** 判定同列所需的水平重叠比例（相对较窄的一方），默认 0.5 */
  overlapRatio?: number;
  /** 列命中拖拽矩形所需的最小水平覆盖比例，默认 0.3 */
  hitRatio?: number;
  /** 同列内相邻字符合并的最大垂直间隙（pt），默认 2 */
  mergeGap?: number;
  /**
   * 竖排：单个字符被选中的最小垂直覆盖比例，默认 0.5（擦边不算选中）。
   * 横排：误用为「行被命中的最小垂直覆盖比例」，默认 0 —— 横向拖拽天然是窄带，
   * 要求 50% 覆盖会一个字都选不中；横排的精度靠字符中心落在拖拽区间来保证。
   */
  charRatio?: number;
}

const DEFAULT_OVERLAP = 0.5;
const DEFAULT_HIT = 0.3;
const DEFAULT_MERGE_GAP = 2;
const DEFAULT_CHAR_RATIO = 0.5;

function isEmpty(item: TextItemLike): boolean {
  return item.str.trim() === '';
}

function normalizeRect(r: Rect): Rect {
  return {
    x0: Math.min(r.x0, r.x1),
    y0: Math.min(r.y0, r.y1),
    x1: Math.max(r.x0, r.x1),
    y1: Math.max(r.y0, r.y1),
  };
}

function overlap1d(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/** 两文本项是否同列：水平区间重叠占较窄一方的比例超过阈值 */
export function sameColumn(a: TextItemLike, b: TextItemLike, overlapRatio = DEFAULT_OVERLAP): boolean {
  const wa = a.x1 - a.x0;
  const wb = b.x1 - b.x0;
  const minWidth = Math.min(wa, wb);
  if (minWidth <= 0) return Math.abs((a.x0 + a.x1) / 2 - (b.x0 + b.x1) / 2) < 1;
  return overlap1d(a.x0, a.x1, b.x0, b.x1) / minWidth >= overlapRatio;
}

/**
 * 文本项聚列：先按 x0 排序，把与当前列代表区间同列的都并入；
 * 结果列按 x 降序（右起），列内按 y 升序（自上而下）。
 */
export function groupColumns(items: readonly TextItemLike[], options: SelectOptions = {}): Column[] {
  const overlapRatio = options.overlapRatio ?? DEFAULT_OVERLAP;
  const usable = items.filter((it) => !isEmpty(it)).slice().sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);

  const groups: TextItemLike[][] = [];
  let current: TextItemLike[] = [];
  let currentSpan: { x0: number; x1: number } | null = null;
  const spanProbe = (span: { x0: number; x1: number }): TextItemLike => ({ str: 'x', x0: span.x0, y0: 0, x1: span.x1, y1: 0 });

  for (const item of usable) {
    if (currentSpan && sameColumn(spanProbe(currentSpan), item, overlapRatio)) {
      // 与当前列水平区间同列（含长列里偶有偏移的字形）→ 并入
      current.push(item);
      currentSpan = { x0: Math.min(currentSpan.x0, item.x0), x1: Math.max(currentSpan.x1, item.x1) };
      continue;
    }
    if (current.length > 0) groups.push(current);
    current = [item];
    currentSpan = { x0: item.x0, x1: item.x1 };
  }
  if (current.length > 0) groups.push(current);

  return groups
    .map((group) => {
      const sorted = group.slice().sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
      return {
        index: 0,
        x0: Math.min(...sorted.map((it) => it.x0)),
        x1: Math.max(...sorted.map((it) => it.x1)),
        items: sorted,
      };
    })
    .sort((a, b) => b.x1 - a.x1 || b.x0 - a.x0)
    .map((col, i) => ({ ...col, index: i }));
}

function columnHit(col: Column, drag: Rect, hitRatio: number): boolean {
  const width = col.x1 - col.x0;
  if (width <= 0) return drag.x0 <= col.x0 && col.x0 <= drag.x1;
  if (overlap1d(col.x0, col.x1, drag.x0, drag.x1) / width >= hitRatio) return true;
  // 沿列直拖：竖排最自然的手势是顺着列从上往下划，拖拽矩形只有几个像素宽，
  // 按覆盖率算永远够不到 30%，整列一个字都选不中。矩形整条落在列里就算命中。
  return drag.x0 >= col.x0 && drag.x1 <= col.x1;
}

/** 同一列内把垂直相邻（间隙 ≤ mergeGap）的字符合并成矩形段 */
function mergeColumnRects(items: readonly TextItemLike[], mergeGap: number): Rect[] {
  const rects: Rect[] = [];
  let cur: Rect | null = null;
  for (const it of items) {
    if (!cur) {
      cur = { x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1 };
      continue;
    }
    if (it.y0 - cur.y1 <= mergeGap) {
      cur = {
        x0: Math.min(cur.x0, it.x0),
        y0: Math.min(cur.y0, it.y0),
        x1: Math.max(cur.x1, it.x1),
        y1: Math.max(cur.y1, it.y1),
      };
    } else {
      rects.push(cur);
      cur = { x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1 };
    }
  }
  if (cur) rects.push(cur);
  return rects;
}

/**
 * 取文本项中与拖拽区间相交（垂直覆盖 ≥ charRatio）的字符。
 * 整串文本项按字高比例切分，避免把整段文字都算进选区。
 */
function sliceItem(item: TextItemLike, drag: Rect, charRatio: number): TextItemLike | null {
  const len = item.str.length;
  const height = item.y1 - item.y0;
  if (len <= 1 || height <= 0) {
    const overlap = overlap1d(item.y0, item.y1, drag.y0, drag.y1);
    const coverage = height > 0 ? overlap / height : 0;
    return coverage >= charRatio ? item : null;
  }
  const charH = height / len;
  const first = Math.max(0, Math.ceil((drag.y0 - item.y0) / charH + charRatio - 1));
  const last = Math.min(len, Math.floor((drag.y1 - item.y0) / charH - charRatio) + 1);
  if (last <= first) return null;
  return {
    str: item.str.slice(first, last),
    x0: item.x0,
    y0: item.y0 + first * charH,
    x1: item.x1,
    y1: item.y0 + last * charH,
  };
}

/**
 * 竖向选择：拖拽矩形与列求交 → 列内取与矩形垂直相交的字符。
 * 返回的 columns 已是阅读顺序（右起），rects 按列序给出。
 */
export function selectVertical(
  items: readonly TextItemLike[],
  dragRect: Rect,
  options: SelectOptions = {},
): VerticalSelection {
  const drag = normalizeRect(dragRect);
  const hitRatio = options.hitRatio ?? DEFAULT_HIT;
  const mergeGap = options.mergeGap;
  const charRatio = options.charRatio ?? DEFAULT_CHAR_RATIO;
  const columns = groupColumns(items, options).filter((col) => columnHit(col, drag, hitRatio));

  const picked: Column[] = [];
  const rects: Rect[] = [];
  for (const col of columns) {
    const sliced: TextItemLike[] = [];
    for (const it of col.items) {
      const piece = sliceItem(it, drag, charRatio);
      if (piece) sliced.push(piece);
    }
    if (sliced.length === 0) continue;
    picked.push({ ...col, items: sliced });
    // 字高的一半以内视为同一段墨迹：Word 分散对齐会在字间留真空格，
    // 固定 2pt 的间隙阈值会把一段文字碎成一格一格的方块
    const charHeight = sliced.reduce((max, it) => Math.max(max, it.y1 - it.y0), 0);
    rects.push(...mergeColumnRects(sliced, mergeGap ?? Math.max(DEFAULT_MERGE_GAP, charHeight * 0.5)));
  }

  const text = cleanText(picked.map((col) => col.items.map((it) => it.str).join('')).join(''));
  return { columns: picked.map((col, i) => ({ ...col, index: i })), text, rects };
}

/* ---------- 横向（横排）选择 ---------- */

export interface Line {
  index: number;
  y0: number;
  y1: number;
  items: TextItemLike[];
}

export interface HorizontalSelection {
  lines: Line[];
  /** 按行优先、行内自左向右拼接的文本 */
  text: string;
  /** 合并后的高亮矩形（同一行内相邻字符合并成一段） */
  rects: Rect[];
}

/** 两文本项是否同一行：垂直重叠过半，或底边基本齐平（同基线的大小字/上下标混排） */
function sameLineBand(
  band: { y0: number; y1: number },
  item: TextItemLike,
  overlapRatio: number,
): boolean {
  const minH = Math.min(band.y1 - band.y0, item.y1 - item.y0);
  if (minH <= 0) return Math.abs(item.y0 - band.y0) < 1;
  const overlap = overlap1d(band.y0, band.y1, item.y0, item.y1);
  if (overlap <= 0) return false;
  if (overlap / minH >= overlapRatio) return true;
  // 基线对齐：题注里的小字号与正文大字号、上下标都靠这一条归到同一行
  return Math.abs(item.y1 - band.y1) <= Math.max(1, minH * 0.3) && overlap / minH >= 0.2;
}

/**
 * 文本项聚行：垂直区间重叠占较矮一方 ≥ overlapRatio 视为同一行。
 * 结果按 y 升序（自上而下），行内按 x 升序。
 */
export function groupLines(items: readonly TextItemLike[], options: SelectOptions = {}): Line[] {
  const overlapRatio = options.overlapRatio ?? DEFAULT_OVERLAP;
  const usable = items
    .filter((it) => !isEmpty(it))
    .slice()
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

  const groups: TextItemLike[][] = [];
  let current: TextItemLike[] = [];
  let band: { y0: number; y1: number } | null = null;

  for (const item of usable) {
    if (band && sameLineBand(band, item, overlapRatio)) {
      current.push(item);
      band = { y0: Math.min(band.y0, item.y0), y1: Math.max(band.y1, item.y1) };
      continue;
    }
    if (current.length > 0) groups.push(current);
    current = [item];
    band = { y0: item.y0, y1: item.y1 };
  }
  if (current.length > 0) groups.push(current);

  return groups
    .map((group) => {
      const sorted = group.slice().sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);
      return {
        index: 0,
        y0: Math.min(...sorted.map((it) => it.y0)),
        y1: Math.max(...sorted.map((it) => it.y1)),
        items: sorted,
      };
    })
    .sort((a, b) => a.y0 - b.y0 || (a.items[0]?.x0 ?? 0) - (b.items[0]?.x0 ?? 0))
    .map((line, i) => ({ ...line, index: i }));
}

/**
 * 字符中心判定用的边界容差：字符自身宽度的 25%，下限 0.5pt。
 *
 * 应用侧字框与页面上真正画出来的字形差着约 0.22em（P1-1），拖拽边界只要落在
 * 字形边缘，中心就会以零点几 pt 之差落到区间外——实测一次向左拖拽整列落空，
 * 差值仅 0.065pt。容差上限刻意小于半个字宽：邻居字的中心离边界至少半个字宽，
 * 所以放宽到 25% 不会把相邻的字一并选进来。
 */
const EDGE_TOL_RATIO = 0.25;
const MIN_EDGE_TOL = 0.5;

/**
 * 横向取字符：字符中心落在拖拽矩形的水平区间内（带边界容差）、且垂直覆盖 ≥ charRatio 才算选中。
 * 用字符中心而不是「有任何交叠」，避免擦边多选（这是原生选区飘移的根源）。
 */
function sliceItemHorizontal(item: TextItemLike, drag: Rect, lineRatio: number): TextItemLike | null {
  const height = item.y1 - item.y0;
  const band = drag.y1 - drag.y0;
  // 纯水平拖拽（垂直零位移）是常见手势，此时退化为「拖拽线落在该行内」
  const hit = band <= 0.5
    ? drag.y0 >= item.y0 && drag.y0 <= item.y1
    : overlap1d(item.y0, item.y1, drag.y0, drag.y1) > 0;
  if (!hit) return null;
  const vOverlap = height > 0 ? overlap1d(item.y0, item.y1, drag.y0, drag.y1) / height : 0;
  if (lineRatio > 0 && vOverlap < lineRatio) return null;

  const len = item.str.length;
  const width = item.x1 - item.x0;
  if (len <= 1 || width <= 0) {
    const cx = (item.x0 + item.x1) / 2;
    const tol = Math.max(MIN_EDGE_TOL, width * EDGE_TOL_RATIO);
    return cx >= drag.x0 - tol && cx <= drag.x1 + tol ? item : null;
  }
  // 按字种宽度切分（汉字 1em、字母 0.56em、窄标点 0.3em），
  // 等分宽度在中英混排时会让首尾各差一个字
  const bounds = charBoundaries(item.str, width);
  let first = -1;
  let last = -1;
  for (let i = 0; i < len; i++) {
    const center = item.x0 + (bounds[i]! + bounds[i + 1]!) / 2;
    const tol = Math.max(MIN_EDGE_TOL, (bounds[i + 1]! - bounds[i]!) * EDGE_TOL_RATIO);
    if (center >= drag.x0 - tol && center <= drag.x1 + tol) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return null;
  return {
    str: item.str.slice(first, last + 1),
    x0: item.x0 + bounds[first]!,
    y0: item.y0,
    x1: item.x0 + bounds[last + 1]!,
    y1: item.y1,
  };
}

/** 同一行内把水平相邻（间隙 ≤ mergeGap）的字符合并成矩形段 */
function mergeLineRects(items: readonly TextItemLike[], mergeGap: number): Rect[] {
  const rects: Rect[] = [];
  let cur: Rect | null = null;
  for (const it of items) {
    if (!cur) {
      cur = { x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1 };
      continue;
    }
    if (it.x0 - cur.x1 <= mergeGap) {
      cur = {
        x0: Math.min(cur.x0, it.x0),
        y0: Math.min(cur.y0, it.y0),
        x1: Math.max(cur.x1, it.x1),
        y1: Math.max(cur.y1, it.y1),
      };
    } else {
      rects.push(cur);
      cur = { x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1 };
    }
  }
  if (cur) rects.push(cur);
  return rects;
}

/** 行内拼接：只有西文/数字相邻、且空隙足以区分词时才补一个空格 */
function joinLine(items: readonly TextItemLike[], lineHeight: number): string {
  let out = '';
  let prev: TextItemLike | null = null;
  for (const it of items) {
    if (prev) {
      const gap = it.x0 - prev.x1;
      // 0.35 字高以上才当词间隙：小于这个量级的是字距，不是空格
      if (lineHeight > 0 && gap > lineHeight * 0.35 && needsSpaceBetween(prev.str, it.str)) out += ' ';
    }
    out += it.str;
    prev = it;
  }
  return out;
}

/**
 * 横向选择：拖拽矩形与行求交，行内取字符中心落在矩形内的字符。
 * 返回的 lines / rects 都已按阅读顺序排列。
 */
export function selectHorizontal(
  items: readonly TextItemLike[],
  dragRect: Rect,
  options: SelectOptions = {},
): HorizontalSelection {
  const drag = normalizeRect(dragRect);
  const lineRatio = options.charRatio ?? 0;
  const mergeGap = options.mergeGap;

  const picked: Line[] = [];
  const rects: Rect[] = [];
  for (const line of groupLines(items, options)) {
    const sliced: TextItemLike[] = [];
    for (const it of line.items) {
      const piece = sliceItemHorizontal(it, drag, lineRatio);
      if (piece) sliced.push(piece);
    }
    if (sliced.length === 0) continue;
    picked.push({ ...line, items: sliced });
    const gap = mergeGap ?? Math.max(DEFAULT_MERGE_GAP, (line.y1 - line.y0) * 0.5);
    rects.push(...mergeLineRects(sliced, gap));
  }

  const text = cleanText(picked.map((line) => joinLine(line.items, line.y1 - line.y0)).join(''));
  return { lines: picked.map((line, i) => ({ ...line, index: i })), text, rects };
}

/**
 * 阅读顺序：横排按行（自上而下、行内自左向右），竖排按列（右起、列内自上而下）。
 *
 * 文本项的传入顺序来自 PDF 内容流或 tesseract 的词序，**不保证是阅读顺序**：
 * 实测三份夹具（横排 PDF / 竖排 PDF / 竖排 OCR）恰好一致，但那是运气——
 * 脚注先出、页眉先出、识别按块出词的页面到处都是。页面文本索引按传入顺序拼，
 * 「同一行的字下标连续」「同一列的字下标连续」这些前提就都成了偶然，
 * 三击选行、锚点连续切片、键盘逐字移动会一起失效（P2-5）。
 *
 * 空白项会被 `groupLines` / `groupColumns` 丢掉——它们本来也不进索引
 * （`buildPageTextIndex` 里没有字符槽的项直接跳过），所以不丢信息。
 */
export function readingOrder(items: readonly TextItemLike[], vertical: boolean): TextItemLike[] {
  if (items.length <= 1) return [...items];
  const groups = vertical ? groupColumns(items) : groupLines(items);
  return groups.flatMap((group) => group.items);
}

/** 把若干矩形合成包围盒；空数组返回 null */
export function unionRect(rects: readonly Rect[]): Rect | null {  if (rects.length === 0) return null;
  return rects.reduce((acc, r) => ({
    x0: Math.min(acc.x0, r.x0),
    y0: Math.min(acc.y0, r.y0),
    x1: Math.max(acc.x1, r.x1),
    y1: Math.max(acc.y1, r.y1),
  }));
}

/** 两个矩形的 IoU，用于去重与冲突判断 */
export function rectIoU(a: Rect, b: Rect): number {
  const inter = overlap1d(a.x0, a.x1, b.x0, b.x1) * overlap1d(a.y0, a.y1, b.y0, b.y1);
  if (inter <= 0) return 0;
  const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
  const areaB = (b.x1 - b.x0) * (b.y1 - b.y0);
  const union = areaA + areaB - inter;
  return union <= 0 ? 0 : inter / union;
}
