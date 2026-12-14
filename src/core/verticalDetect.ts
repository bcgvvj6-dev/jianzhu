/**
 * 竖排页面的几何判定（D-121）。
 *
 * 起因：设置里只有一个布尔 `vertical`，默认 false，于是竖排书一打开就用横排选择模型——
 * 按阅读习惯竖着拖一列，判定全落空，一个字都选不中（P0-1）。
 *
 * 这里只做「这一页的字是横着排还是竖着排」的**几何**判定，不识别任何版式元素：
 * 版心、书口、夹注一律当普通文字（纲领 §0.1）。
 *
 * 三条判据，缺一不可：
 *  1. 正文列 ≥ 2 —— 单栏居中的诗、居中的标题不会被当成竖排；
 *  2. 正文列「高 / 宽」中位数 ≥ 4 —— 横排的双栏版面（列宽大、列高相近）过不了这一条；
 *  3. 字框「高 ≥ 0.6 × 宽」的占比 ≥ 0.5 —— 横排的文本项是「一行字」，宽远大于高；
 *     竖排的文本项是「一个字」或「一列字」，高不小于宽。
 *     阈值取 0.5 而不是更高：漏判（竖排页被当成横排）比误判（横排页被当成竖排）严重得多，
 *     实测真实竖排识别页的占比只有 0.72，留出余量。
 *
 * 已知误判：单字表格（字表、韵表）每列都是一串上下对齐的单字，会被判为竖排；
 * 用户可在阅读设置里改成「横排」覆盖判定。
 */
import {
  groupColumns,
  selectHorizontal,
  selectVertical,
  type HorizontalSelection,
  type Rect,
  type SelectOptions,
  type TextItemLike,
  type VerticalSelection,
} from './selection';
import type { VerticalMode } from './settings';

/** 参与判定的最少文本项：太少的页（扉页、空白页）保守判横排 */
const MIN_ITEMS = 8;
/** 一列至少要有几个文本项才算「正文列」 */
const MIN_ITEMS_PER_COLUMN = 4;
/** 至少几列 */
const MIN_COLUMNS = 2;
/** 正文列的高宽比下限 */
const MIN_RATIO = 4;
/** 「高 ≥ 0.6 × 宽」的字框占比下限 */
const MIN_TALL_SHARE = 0.5;
/** 字框算「竖瘦」的宽高比 */
const TALL_RATIO = 0.6;

export interface VerticalProbe {
  /** 参与判定的文本项数 */
  items: number;
  /** 正文列数 */
  columns: number;
  /** 正文列高宽比的中位数 */
  ratio: number;
  /** 竖瘦字框占比 */
  tallShare: number;
  vertical: boolean;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** 同一份文本项只判一次：拖拽时每个 pointermove 都会问一遍 */
const probeCache = new WeakMap<readonly TextItemLike[], VerticalProbe>();

/** 判定用的全部中间量，界面与冒烟拿它解释「为什么判成竖排」 */
export function probeVertical(items: readonly TextItemLike[]): VerticalProbe {
  const cached = probeCache.get(items);
  if (cached) return cached;
  const probe = computeProbe(items);
  probeCache.set(items, probe);
  return probe;
}

function computeProbe(items: readonly TextItemLike[]): VerticalProbe {
  const usable = items.filter(
    (it) => it.str.trim() !== '' && it.x1 - it.x0 > 0 && it.y1 - it.y0 > 0,
  );
  if (usable.length < MIN_ITEMS) {
    return { items: usable.length, columns: 0, ratio: 0, tallShare: 0, vertical: false };
  }

  const tall = usable.filter((it) => it.y1 - it.y0 >= (it.x1 - it.x0) * TALL_RATIO).length;
  const tallShare = tall / usable.length;

  const columns = groupColumns(usable).filter((col) => col.items.length >= MIN_ITEMS_PER_COLUMN);
  const ratio = median(
    columns.map((col) => {
      const ys = col.items.map((it) => it.y0);
      const ye = col.items.map((it) => it.y1);
      const height = Math.max(...ye) - Math.min(...ys);
      return height / Math.max(1, col.x1 - col.x0);
    }),
  );

  const vertical = columns.length >= MIN_COLUMNS && ratio >= MIN_RATIO && tallShare >= MIN_TALL_SHARE;
  return { items: usable.length, columns: columns.length, ratio, tallShare, vertical };
}

/** 这一页是否竖排 */
export function detectVertical(items: readonly TextItemLike[]): boolean {
  return probeVertical(items).vertical;
}

/**
 * 按设置模式给出**生效**方向：
 * `on` / `off` 是用户明确选的，永远照办；`auto` 才看几何。
 */
export function resolveVertical(mode: VerticalMode, items: readonly TextItemLike[]): boolean {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return detectVertical(items);
}

/**
 * 按方向模式取选区：横排页走 `selectHorizontal`，竖排页走 `selectVertical`。
 *
 * 早期版本在 `auto` 下还做过「横排选空就回退竖向」，实测下来这条路走不通：
 * 横排选空意味着拖拽区间里没有任何字符中心（含 25% 边界容差），而竖向要求列被覆盖 30% 以上——
 * 这两个条件在几何上互斥（30% 的覆盖率必然把中心罩进容差里）。真正解决「竖排书选不中」的是
 * 判定本身与边界容差，不是回退。
 */
export function selectForMode(
  items: readonly TextItemLike[],
  drag: Rect,
  mode: VerticalMode,
  options: SelectOptions = {},
): HorizontalSelection | VerticalSelection {
  return resolveVertical(mode, items)
    ? selectVertical(items, drag, options)
    : selectHorizontal(items, drag, options);
}
