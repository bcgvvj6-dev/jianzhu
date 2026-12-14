/**
 * 识别结果的后处理：把 tesseract 的 block/paragraph/line/word 树压平成
 * 「一词一项」的文本项，同时做几件确定性的清洗。
 *
 * 这里的取舍很明确：**只做不会误伤的修正**。
 * OCR 的错字有两大类——「认错了形近字」（如 己/已/巳）和「切错了边界」。
 * 前者只能靠语言模型或人工，硬套替换表会把对的字改错（"末" 改 "未" 之类）；
 * 后者可以靠几何与置信度识别出来，交给人去改。所以：
 *  - 置信度极低的碎片直接丢（它们几乎必然是噪声，不是字）；
 *  - 几何上重复的框去重（重影、双栏误分）；
 *  - 中文旁边的半角标点统一成全角（这个几乎不会错，且能显著改善可读性）；
 *  - 低置信度的词保留，但带 conf 出去，界面上标出来让人核对。
 */
import { groupColumns, sameColumn, type TextItemLike } from '../core/selection';
import { cleanText, stripGlyphs } from '../core/text';
import { detectVertical } from '../core/verticalDetect';
import type { OcrPage, OcrWord } from './types';

/** tesseract 的 bbox 树：只声明用得到的字段 */
export interface RawWord {
  text?: string;
  confidence?: number;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}
export interface RawLine {
  words?: RawWord[];
  text?: string;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}
export interface RawParagraph {
  lines?: RawLine[];
}
export interface RawBlock {
  paragraphs?: RawParagraph[];
}

export interface FlattenInput {
  blocks: RawBlock[] | null | undefined;
  /** 处理图坐标 → PDF 点 */
  toPage: (x: number, y: number) => { x: number; y: number };
  page: number;
  width: number;
  height: number;
  lang: string;
  psm: number;
  elapsed: number;
  /**
   * 整页平均置信度（tesseract 自带）。
   * **只用于方向判定与日志**：页面上的 `OcrPage.confidence` 一律按留下来的词重算（P2-6）。
   */
  confidence: number;
  /**
   * 这一页是否竖排。不传就按词框几何自己判（`detectVertical`）——
   * 方向决定「相邻」是什么意思：横排看同一行，竖排看同一列（P1-7）。
   */
  vertical?: boolean;
}

/** 低于此置信度的词不丢，但会被标为待核对 */
export const LOW_CONF = 68;
/** 低于此置信度的碎片丢弃：连一个完整笔画都没认出来 */
const DROP_CONF = 18;

/**
 * 中文旁的半角标点转全角。
 * OCR 对「，」和「,」的区分常常只靠后处理，而中文正文用半角逗号很刺眼。
 * 只在左右任一侧是汉字/假名时才转，纯西文与代码片段不受影响。
 */
const CJK = /[\u3400-\u4DBF\u4E00-\u9FFF\u3040-\u30FF\uF900-\uFAFF]/;
const HALF_TO_FULL: Record<string, string> = {
  ',': '，', ';': '；', ':': '：', '!': '！', '?': '？',
  '(': '（', ')': '）', '<': '《', '>': '》',
};

export function unifyCjkPunctuation(text: string): string {
  if (text === '') return text;
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const full = HALF_TO_FULL[chars[i]!];
    if (!full) continue;
    const prev = chars[i - 1] ?? '';
    const next = chars[i + 1] ?? '';
    if (CJK.test(prev) || CJK.test(next)) chars[i] = full;
  }
  return chars.join('');
}

/**
 * 整页级标点统一：OCR 常把「，」切成一个独立的 word（`,`），
 * 此时词内邻字判断看不到上下文，只能靠整页语种来判断。
 * 中文页（汉字占比 ≥ 20%）里孤立的半角标点几乎必然是误识，统一转全角。
 */
export function unifyPagePunctuation(items: TextItemLike[]): TextItemLike[] {
  const all = items.map((it) => it.str).join('');
  if (all === '') return items;
  const chars = [...all];
  const cjk = chars.filter((c) => CJK.test(c)).length;
  const chinesePage = cjk / Math.max(1, chars.length) >= 0.2;
  return items.map((it) => {
    let str = unifyCjkPunctuation(it.str);
    if (chinesePage && str.length === 1 && HALF_TO_FULL[str]) str = HALF_TO_FULL[str]!;
    return str === it.str ? it : { ...it, str };
  });
}

/** 两个框是否几乎重合（同一处文字被识别了两遍） */
function nearSame(a: OcrWord, b: OcrWord): boolean {
  const w = Math.min(a.x1 - a.x0, b.x1 - b.x0);
  const h = Math.min(a.y1 - a.y0, b.y1 - b.y0);
  if (w <= 0 || h <= 0) return false;
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return ox > w * 0.6 && oy > h * 0.6 && a.text === b.text;
}

/** 从 tesseract 的树里取出所有词，丢弃几何上不可能的框 */
export function flattenWords(blocks: RawBlock[] | null | undefined): OcrWord[] {
  const out: OcrWord[] = [];
  if (!blocks) return out;
  for (const block of blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const w of line.words ?? []) {
          const text = cleanText(stripGlyphs(w.text ?? ''));
          const box = w.bbox;
          if (!box || text === '') continue;
          const conf = typeof w.confidence === 'number' ? w.confidence : 0;
          if (conf < DROP_CONF) continue;
          const width = box.x1 - box.x0;
          const height = box.y1 - box.y0;
          // 宽度为 0 或高宽比离谱的框（版面线、装订阴影）不是字
          if (width <= 1 || height <= 1) continue;
          // 版面线、装订阴影：一个方向远长于另一个方向的「框」不是字
          if (height > width * 12 || width > height * 12) continue;
          out.push({ text, x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1, conf });
        }
      }
    }
  }
  return out;
}

/** 去重：保留置信度更高的那个 */
export function dedupeWords(words: readonly OcrWord[]): OcrWord[] {
  const kept: OcrWord[] = [];
  for (const w of words) {
    const dup = kept.findIndex((k) => nearSame(k, w));
    if (dup < 0) kept.push(w);
    else if (w.conf > kept[dup]!.conf) kept[dup] = w;
  }
  return kept;
}

/** 方向：标点邻接、聚行、回写都按它走 */
export interface DirectionOptions {
  /** 竖排页：相邻 = 同一列（x 区间重叠），不是同一行 */
  vertical?: boolean;
}

/** 词 → 选区算法吃的文本项（同一份几何，不复制坐标逻辑） */
function asItem(w: OcrWord): TextItemLike {
  return { str: w.text, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 };
}

/** 孤立标点：只有一个标点符号的「词」 */
const ORPHAN_PUNCT = /^[.,;:'"!?·、，。；：·"'）】》]$/;

/** 两框是否同一列：直接问选区那套规则，别在这里另写一份 */
function sameColumnBox(a: OcrWord, b: OcrWord): boolean {
  return sameColumn(asItem(a), asItem(b));
}

/**
 * 去掉孤立的单标点（扫描噪点常被认成句点或逗号），但保留成句的标点。
 *
 * **方向必须传对**（P1-7）：横排的「相邻」是同一行（y 中心接近），竖排的「相邻」是同一列
 * （x 区间重叠）。竖排相邻两字的 Δy ≈ 一个字高，按 y 判永远「不同行」，于是
 * 「古 ， 者」里的逗号会被当噪点删掉，用户只看到「古者」——静默丢字。
 * 竖排这一支与数组顺序无关：tesseract 给的词序在竖排页上不可信，直接在整页里找同列的词。
 */
export function dropOrphanPunctuation(words: readonly OcrWord[], options: DirectionOptions = {}): OcrWord[] {
  if (words.length < 3) return words.slice();
  const vertical = options.vertical === true;
  return words.filter((w, i) => {
    if (!ORPHAN_PUNCT.test(w.text)) return true;
    if (vertical) {
      // 同一列里还有别的字 → 它不是孤立的噪点
      if (words.some((other) => other !== w && sameColumnBox(other, w))) return true;
      return w.conf >= LOW_CONF;
    }
    const prev = words[i - 1];
    const next = words[i + 1];
    // 前后都没有同行的字，且置信度不高 → 噪声
    if (!prev && !next) return false;
    const sameLine = (a: OcrWord | undefined) => a && Math.abs((a.y0 + a.y1) / 2 - (w.y0 + w.y1) / 2) < (w.y1 - w.y0);
    return Boolean(sameLine(prev) || sameLine(next)) || w.conf >= LOW_CONF;
  });
}

/** 整页平均置信度：按词长加权，短词少算，避免单个符号拉低均值 */
export function averageConfidence(words: readonly OcrWord[]): number {
  if (words.length === 0) return 0;
  let sum = 0;
  let weight = 0;
  for (const w of words) {
    const n = Math.max(1, [...w.text].length);
    sum += w.conf * n;
    weight += n;
  }
  return weight === 0 ? 0 : sum / weight;
}

export function buildOcrPage(input: FlattenInput): OcrPage {
  const raw = dedupeWords(flattenWords(input.blocks));
  const words: OcrWord[] = [];
  for (const w of raw) {
    const a = input.toPage(w.x0, w.y0);
    const b = input.toPage(w.x1, w.y1);
    words.push({ ...w, text: unifyCjkPunctuation(w.text), x0: a.x, y0: a.y, x1: b.x, y1: b.y });
  }
  // 方向用**最终留下来这批词**的几何判：竖排页的词框是竖瘦的，横排页是扁的（D-121 同一套判据）
  const vertical = input.vertical ?? detectVertical(words.map(asItem));
  const cleaned = dropOrphanPunctuation(words, { vertical });
  const items = unifyPagePunctuation(
    cleaned.map((w) => ({
      str: w.text,
      x0: w.x0,
      y0: w.y0,
      x1: w.x1,
      y1: w.y1,
    })),
  );
  return {
    page: input.page,
    width: input.width,
    height: input.height,
    items,
    words: cleaned,
    // P2-6：一律按**留下来那批词**算，不再优先取 tesseract 的整页均值。
    // 那个均值包含已被 flattenWords / dropOrphanPunctuation 丢掉的词——它们恰恰是最不可信的一批，
    // 算进去会让说明条上的「置信度」与用户眼前看到的字对不上（低置信提示因此时灵时不灵）。
    confidence: averageConfidence(cleaned),
    lang: input.lang,
    psm: input.psm,
    elapsed: input.elapsed,
    at: Date.now(),
  };
}

/* ---------- 整页校对（B-055） ---------- */

/** 一行：同一行的词（按 x 排序）与合成框 */
export interface OcrLine {
  words: OcrWord[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * 按「纵向中心落在同一带」把词聚成行，行内按 x 排序。
 * 阈值取该词自身高度的一半——扫描件常有轻微倾斜，取值太死会把一行拆成两行。
 */
export function groupLines(words: readonly OcrWord[]): OcrLine[] {
  const sorted = [...words].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
  const lines: OcrLine[] = [];
  for (const word of sorted) {
    const center = (word.y0 + word.y1) / 2;
    const half = Math.max(1, (word.y1 - word.y0) / 2);
    const last = lines[lines.length - 1];
    const lastCenter = last ? (last.y0 + last.y1) / 2 : Number.NaN;
    if (last && Math.abs(center - lastCenter) <= half) {
      last.words.push(word);
      last.x0 = Math.min(last.x0, word.x0);
      last.y0 = Math.min(last.y0, word.y0);
      last.x1 = Math.max(last.x1, word.x1);
      last.y1 = Math.max(last.y1, word.y1);
      continue;
    }
    lines.push({ words: [word], x0: word.x0, y0: word.y0, x1: word.x1, y1: word.y1 });
  }
  for (const line of lines) line.words.sort((a, b) => a.x0 - b.x0);
  return lines;
}

/** 汉字与中文标点（含全角标点区）：两侧都是它们就不补空格 */
const CJK_ANY = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\u3040-\u30FF\uF900-\uFAFF\uFF00-\uFFEF]/;

/** 两个词之间要不要补空格：两侧都是汉字 / 中文标点就不补（中文行内不该出现空格） */
function joiner(prev: string, next: string): string {
  if (prev === '' || next === '') return '';
  const last = prev[prev.length - 1] ?? '';
  const first = next[0] ?? '';
  // 全角标点也算「中文侧」：否则「古，者」会被拼成「古 ，者」
  return CJK_ANY.test(last) && CJK_ANY.test(first) ? '' : ' ';
}

/** 一行（或竖排一列）的词 → 字符串 */
function joinWords(words: readonly OcrWord[]): string {
  return words.reduce((acc, word, i) => {
    const prev = i > 0 ? words[i - 1]!.text : '';
    return acc + (i === 0 ? '' : joiner(prev, word.text)) + word.text;
  }, '');
}

/**
 * 按列聚词（竖排的「行」）：右起，列内自上而下。
 *
 * 复用选区那套 `groupColumns`，只是把它吐出的 `TextItemLike` 换回带置信度的词——
 * 回写时要沿用原列的置信度，聚行本身用不上 conf。
 */
export function groupWordColumns(words: readonly OcrWord[]): OcrWord[][] {
  const items: TextItemLike[] = words.map(asItem);
  const back = new Map<TextItemLike, OcrWord>();
  items.forEach((item, i) => back.set(item, words[i]!));
  return groupColumns(items).map((col) => col.items.map((item) => back.get(item)!));
}

/**
 * 整页纯文本：按行（竖排按列）还原，行间换行。校对面板拿它做初值。
 *
 * **方向必须传对**（P1-8）：竖排页恒按横排聚行，得到的是横跨多列的碎片
 * （实测 `0: 著并也多大古城南百路相及物古 / 1: 决者 / …`），校对框里根本没法改，
 * 而且回写时又按这些「行带」分配框，一保存几何就崩（P1-6）。
 */
export function pageTextOf(page: OcrPage, options: DirectionOptions = {}): string {
  if (options.vertical) {
    return groupWordColumns(page.words)
      .map((column) => joinWords(column))
      .filter((line) => line !== '')
      .join('\n');
  }
  return groupLines(page.words)
    .map((line) => joinWords(line.words))
    .filter((line) => line !== '')
    .join('\n');
}

export type ReflowOptions = DirectionOptions;

/** 回写被拒绝时抛这个：消息直接给用户看（`PageTextDialog` 会把 message 显示出来） */
export class ReflowRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReflowRefusedError';
  }
}

/** 校对稿 → 非空行 */
function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/**
 * 用校对后的文本重建该页文字层（B-055）。
 *
 * 只有文本是新的，几何没有：按 `pageTextOf` 原来那几行（竖排那几列）的框来分配——
 * 第 i 行落到第 i 个框。这样改完仍能选字、批注、检索，位置也大致落在原处；
 * 不追求逐字对齐原图，因为用户改的本来就是「认错的字」，原框本身也不可信了。
 *
 * **一字未改的行原样保留**：不重排、不改框、不拆词。几何是补字补丁的认位依据
 * （`textPatch` 的 itemKey 用几何 + 原文，P2-5），没改的行没有任何理由动它。
 *
 * **竖排按列回写**（P1-6）：竖排页的「行」是横跨多列的横带，按行带均分宽度会让
 * 14 列在一保存之后变成横跨整页的 1 列，选区 / 锚点 / 录文全部失真且不可逆。
 * 所以竖排走列框、字沿列向下排；**段数与列数不一致时直接拒绝**（`ReflowRefusedError`），
 * 宁可让用户看到原因，也不静默产出垃圾几何。
 */
export function reflowPageText(page: OcrPage, text: string, options: ReflowOptions = {}): OcrPage {
  const lines = splitLines(text);
  const words = options.vertical ? reflowColumns(page, lines) : reflowRows(page, lines);
  return {
    ...page,
    words,
    items: words.map(asItem),
    confidence: averageConfidence(words),
    at: Date.now(),
  };
}

/** 横排：按行带分配。行数变化沿用旧行为（多出的行落到最后一个框）——横排的行带本身就是可信的落字处 */
function reflowRows(page: OcrPage, lines: string[]): OcrWord[] {
  const boxes = groupLines(page.words);
  const fallback = { x0: 0, y0: 0, x1: page.width, y1: page.height };
  const words: OcrWord[] = [];
  lines.forEach((line, index) => {
    const box = boxes[Math.min(index, Math.max(0, boxes.length - 1))] ?? fallback;
    // 一字未改：原样保留几何与分词
    if (boxes[index] && joinWords(boxes[index]!.words) === line) {
      words.push(...boxes[index]!.words);
      return;
    }
    const chars = [...line];
    const width = Math.max(1, box.x1 - box.x0) / Math.max(1, chars.length);
    // 沿用原行的平均置信度：改过的这一行若本来把握不大，存疑标记仍有意义
    const conf = boxes[index]
      ? boxes[index]!.words.reduce((sum, w) => sum + w.conf, 0) / Math.max(1, boxes[index]!.words.length)
      : page.confidence;
    chars.forEach((ch, i) => {
      if (ch === ' ') return;
      words.push({
        text: ch,
        x0: box.x0 + width * i,
        y0: box.y0,
        x1: box.x0 + width * (i + 1),
        y1: box.y1,
        conf,
      });
    });
  });
  return words;
}

/** 竖排：按列框分配，字沿列自上而下排 */
function reflowColumns(page: OcrPage, lines: string[]): OcrWord[] {
  const columns = groupWordColumns(page.words);
  if (columns.length === 0) {
    throw new ReflowRefusedError('这一页没有可用的识别框，无法按列回写；请先重做识别。');
  }
  if (lines.length !== columns.length) {
    throw new ReflowRefusedError(
      `竖排页按列回写：原页 ${columns.length} 列，校对稿 ${lines.length} 段。段数与列数不一致会把位置打乱，已拒绝保存——请每列保留一段（用换行分段）；若原页分列本身就不对，请先重做识别。`,
    );
  }
  const words: OcrWord[] = [];
  lines.forEach((line, index) => {
    const column = columns[index]!;
    // 一字未改：原样保留几何与分词
    if (joinWords(column) === line) {
      words.push(...column);
      return;
    }
    const x0 = Math.min(...column.map((w) => w.x0));
    const x1 = Math.max(...column.map((w) => w.x1));
    const y0 = Math.min(...column.map((w) => w.y0));
    const y1 = Math.max(...column.map((w) => w.y1));
    const chars = [...line];
    const height = Math.max(1, y1 - y0) / Math.max(1, chars.length);
    const conf = column.reduce((sum, w) => sum + w.conf, 0) / Math.max(1, column.length);
    chars.forEach((ch, i) => {
      if (ch === ' ') return;
      words.push({
        text: ch,
        x0,
        y0: y0 + height * i,
        x1,
        y1: y0 + height * (i + 1),
        conf,
      });
    });
  });
  return words;
}
