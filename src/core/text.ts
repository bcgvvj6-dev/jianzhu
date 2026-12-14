/**
 * 字形噪声与文本清洗（D-059 / D-126）。
 *
 * 部分 Word 文档把「换行、分页、制表」写成私用区字符（U+E5CE 一类），
 * 导成 PDF 后 pdf.js 画成豆腐块，DOCX 则被 mammoth 原样带进正文——
 * 复制、做笔记、做链接全是乱码。这里统一剔除：
 * 控制符、替换符、零宽与方向标记、行间注记符。
 *
 * **私用区单列一档（D-126）**：同一个区段里既有 Word 的假换行符，也有字库把生僻字
 * 映射过来的私用码位（刻本影印本常见）。两种用途从码位分不出来，所以默认仍按噪声剔除
 * （DOCX 正文、标题、OCR 词文本走这条），而 PDF 文字层用 `keepPua: true` 保留——
 * 丢掉它的代价是「这里选不中」且没有任何提示，比复制出方框更糟。
 *
 * 只做「认得出的噪声」，不动正常标点与全角空格；折叠空格的规则也克制：
 * 只在两个汉字之间，才把被拆开的空格合回去。
 */

/** 噪声字符：控制符 + 替换符 + 零宽/方向标记 + 行间注记（**不含私用区**） */
const NOISE_RANGES = '\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF\\uFFF9-\\uFFFC\\uFFFD';

/** 私用区（BMP）：Word 假换行符与字库生僻字都落在这里 */
const PUA_RANGES = '\\uE000-\\uF8FF';

const NOISE_CHAR = new RegExp(`[${NOISE_RANGES}]`);

const NOISE_RUN = new RegExp(`[${NOISE_RANGES}]`, 'g');

const PUA_CHAR = new RegExp(`[${PUA_RANGES}]`);

const PUA_RUN = new RegExp(`[${PUA_RANGES}]`, 'g');

/**
 * 表意字与假名：字与字之间天然不空格，被拆出的空格要合回去。
 * 含**康熙部首**（U+2F00–2FDF，刻本常直接排成部首码位）与 CJK 部首补充（U+2E80–2EFF）；
 * Ext-B 起（U+20000+）按码点匹配，调用方要传完整码点（`for…of` / `[...text]`），
 * 传单个 UTF-16 半字匹配不上。
 */
const IDEOGRAPH =
  /[\u2E80-\u2EFF\u2F00-\u2FDF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]|[\u{20000}-\u{3FFFF}]/u;

/** 全角标点（，。；：等）也算「不需要空格的邻居」 */
const CJK_PUNCT = /[\u3000-\u303F\uFF01-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65]/;

/** 西文单词字符：只有它两侧才需要保留空格 */
const WORDY = /[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/;

export function isNoiseChar(ch: string): boolean {
  return ch !== '' && NOISE_CHAR.test(ch);
}

/** 私用区字符：可能是 Word 的假换行符，也可能是字库塞进来的生僻字（D-126） */
export function isPuaChar(ch: string): boolean {
  return ch !== '' && PUA_CHAR.test(ch);
}

export function isIdeograph(ch: string): boolean {
  return ch !== '' && IDEOGRAPH.test(ch);
}

/** 非表意、非标点的「词字」：西文、全角西文、数字都可以用空格分档 */
export function isSpaceFriendly(ch: string): boolean {
  if (ch === '' || /\s/.test(ch)) return false;
  if (IDEOGRAPH.test(ch) || CJK_PUNCT.test(ch)) return false;
  return true;
}

export function isWordyChar(ch: string): boolean {
  return ch !== '' && WORDY.test(ch);
}

/** 单字符显示宽度（em 近似）：汉字 1、西文字母 0.55、窄标点 0.3、空白 0.5 */
export function charWidthEm(ch: string): number {
  if (ch === '') return 0;
  // Ext-B 起是 1em（原先落到末尾的 0.5 兜底，中英混排时边界会偏半字）
  if (ch.length > 1 && IDEOGRAPH.test(ch)) return 1;
  if (IDEOGRAPH.test(ch) || CJK_PUNCT.test(ch)) return 1;
  // 全角西文字母与数字（PDF 里常见）也占一整格
  if (/[\uFF01-\uFF60\uFFE0-\uFFE6]/.test(ch)) return 1;
  if (ch === ' ' || ch === '\u00A0') return 0.5;
  if (ch === '\u3000') return 1;
  if (/[.,;:'"!|`]/.test(ch)) return 0.3;
  if (/[ilj]/.test(ch)) return 0.32;
  if (WORDY.test(ch)) return 0.56;
  return 0.5;
}

/** 剔除噪声字符，其余原样保留（含空白）。`keepPua` 保留私用区（PDF 文字层用，D-126） */
export function stripGlyphs(text: string, options: { keepPua?: boolean } = {}): string {
  const out = text.replace(NOISE_RUN, '');
  return options.keepPua === true ? out : out.replace(PUA_RUN, '');
}

/** 文本里有多少噪声字符——用于判断某个 PDF 页是否需要遮盖 */
export function countNoise(text: string): number {
  let n = 0;
  for (const ch of text) if (NOISE_CHAR.test(ch) || PUA_CHAR.test(ch)) n += 1;
  return n;
}

/** 文本里有多少私用区字符（D-126：留着了，但值得知道有多少） */
export function countPua(text: string): number {
  let n = 0;
  for (const ch of text) if (PUA_CHAR.test(ch)) n += 1;
  return n;
}

/**
 * 清洗为「可读文本」：去噪声 → 空白折叠成一个半角空格 →
 * 汉字之间的空格抹掉（Word 分散对齐会把字距拆成真空格）→ 去首尾空白。
 */
export function cleanText(text: string): string {
  // 按码点走：Ext-B 的字是代理对，按 UTF-16 单元走会把一个字当成两个半字
  const chars = [...stripGlyphs(text).replace(/[\s\u00A0\u3000]+/g, ' ')];
  let out = '';
  let prev = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch === ' ') {
      const next = chars[i + 1] ?? '';
      // 汉字之间不留空格；西文单词之间保留
      if (prev !== '' && next !== '' && isIdeograph(prev) && isIdeograph(next)) continue;
      if (prev === ' ' || prev === '') continue;
      out += ' ';
      prev = ' ';
      continue;
    }
    out += ch;
    prev = ch;
  }
  return out.trim();
}

/**
 * 两个相邻片段之间要不要补空格：只给「词字」补。
 * 汉字之间永远不补——PDF 的分散对齐会让字距拉开，补空格就变成「学 科 门 类」。
 */
export function needsSpaceBetween(prev: string, next: string): boolean {
  const a = prev[prev.length - 1] ?? '';
  const b = next[0] ?? '';
  return isSpaceFriendly(a) && isSpaceFriendly(b);
}

/**
 * 按「每字宽度权重」把文本项切成字符边界（相对 item.x0 的偏移，长度 = 字数 + 1）。
 * 等分宽度在中英混排时偏差极大（汉字 1em、字母 0.5em），选中的头和尾会各差一个字。
 */
export function charBoundaries(text: string, width: number): number[] {
  const n = text.length;
  const bounds = new Array<number>(n + 1);
  if (n === 0) return [0];
  let total = 0;
  const weights = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    weights[i] = charWidthEm(text[i]!);
    total += weights[i]!;
  }
  if (total <= 0) total = n;
  bounds[0] = 0;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += weights[i]!;
    bounds[i + 1] = width > 0 ? (acc / total) * width : 0;
  }
  return bounds;
}
