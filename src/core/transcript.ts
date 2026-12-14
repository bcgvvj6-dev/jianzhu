/**
 * 文字层 → 纯文本：录文导出的「一行一行」在这里定。
 *
 * 为什么不能直接 `items.map(i => i.str).join('')`：
 * 一个 PDF 文字层的文本项是**排版碎片**（按字体、按字距切开的若干段），
 * 既不带换行也不带空格。直接拼起来，整页会变成一条几百字的长行——
 * 引文、诗句、目录全都粘成一团，导出物没法用。
 *
 * 所以这里做两件事：
 * 1. **分行**：复用选区那套聚行 / 聚列（`groupLines` / `groupColumns`），
 *    竖排按「列」当行（右起），横排按视觉行（自上而下）；
 * 2. **行内补空格**：只在几何上确实有空隙、且两侧都不是汉字时补一个空格——
 *    汉字之间不插空格（中文行内本来就不该有），西文被 PDF 切成两段的词
 *    （间隙为 0）也不会被拆开。
 *
 * 纯函数，不碰 DOM；`settings.vertical` 由调用方传入。
 */
import { groupColumns, groupLines, type TextItemLike } from './selection';

/** 汉字与中文标点：两侧都是它们时不补空格 */
const CJK = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\u3040-\u30FF\uF900-\uFAFF\uFF00-\uFFEF]/;

/** 行内空隙超过「较矮一方字高」的这个比例，才认为是词间空格 */
const SPACE_RATIO = 0.18;

function needsSpace(prev: TextItemLike, next: TextItemLike): boolean {
  const last = prev.str[prev.str.length - 1] ?? '';
  const first = next.str[0] ?? '';
  if (last === '' || first === '') return false;
  // 原文自带空白就别再加
  if (/\s/.test(last) || /\s/.test(first)) return false;
  // 汉字之间不补空格（中英混排的边界交给下面那条几何判断）
  if (CJK.test(last) || CJK.test(first)) return false;
  const height = Math.min(prev.y1 - prev.y0, next.y1 - next.y0);
  if (height <= 0) return false;
  return next.x0 - prev.x1 > height * SPACE_RATIO;
}

/** 一行（或竖排一列）的文本项 → 字符串 */
export function joinItems(items: readonly TextItemLike[]): string {
  let out = '';
  let prev: TextItemLike | null = null;
  for (const item of items) {
    if (item.str === '') continue;
    if (prev && needsSpace(prev, item)) out += ' ';
    out += item.str;
    prev = item;
  }
  return out;
}

export interface TranscriptOptions {
  /** 竖排（`settings.vertical`）：按列成行，右起 */
  vertical?: boolean;
}

/**
 * 一页文字项 → 多行文本。
 * 空白项先滤掉：聚行 / 聚列本身也会滤，但这里滤一次能让「整页无字」直接短路。
 */
export function pageItemsToText(items: readonly TextItemLike[], options: TranscriptOptions = {}): string {
  const usable = items.filter((item) => item.str.trim() !== '');
  if (usable.length === 0) return '';

  if (options.vertical) {
    // groupColumns 已经按 x 降序（右起）、列内按 y 升序
    return groupColumns(usable)
      .map((column) => joinItems(column.items))
      .filter((line) => line !== '')
      .join('\n');
  }

  return groupLines(usable)
    .map((line) => joinItems(line.items))
    .filter((line) => line !== '')
    .join('\n');
}
