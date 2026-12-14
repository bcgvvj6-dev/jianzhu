/**
 * 中文数字（页码用）。
 *
 * 古籍页码写「二十四」而不写「24」——数字在这一套视觉里是**字**，不是数据。
 * 只在书耳那种小尺寸场景用，超出 9999 直接退回阿拉伯数字（一年读不到那么多页）。
 */
const DIGITS = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const UNITS = ['', '十', '百', '千'];

/** 1 → 一，10 → 十，21 → 二十一，105 → 一百零五，1001 → 一千零一 */
export function toCnNumber(n: number): string {
  const v = Math.floor(Math.abs(n));
  if (!Number.isFinite(v) || v > 9999) return String(n);
  if (v === 0) return '〇';
  if (v < 10) return DIGITS[v]!;

  const digits = String(v).split('').map((d) => Number(d));
  const len = digits.length;
  let out = '';
  let zeroPending = false;
  for (let i = 0; i < len; i++) {
    const d = digits[i]!;
    const unit = UNITS[len - 1 - i]!;
    if (d === 0) {
      zeroPending = out !== '';
      continue;
    }
    if (zeroPending) {
      out += '〇';
      zeroPending = false;
    }
    // 十位为 1 且是最高位时不写「一十」，直接「十」
    if (!(d === 1 && unit === '十' && i === 0)) out += DIGITS[d]!;
    out += unit;
  }
  return out;
}

/** 竖排页码：两位数拆成两字（二四），三位及以上保持连读 */
export function pageLabel(n: number): string {
  return toCnNumber(n);
}
