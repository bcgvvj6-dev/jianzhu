/**
 * OCR 版面方向的五种取值与它们各自的模型（B-119）。
 *
 * 为什么按「方向 × 字形」摊成五个互斥选项，而不是让 auto 自己猜繁体：
 * 猜字形必须整页跑两遍（简体一版、繁体一版），时间直接翻倍；而用户翻开一本影印本，
 * 是有简体还是繁体一眼就知道的事。auto 保持「简体两遍择优」，繁体由用户明确指认。
 * 竖排恒带横排模型（tesseract 的 *_vert 模型只认竖排行文，拉丁字母与数字仍靠横排模型）。
 */

/** 用户指认的版面方向；auto 才走「先横排，不对劲再竖排」的两遍择优（D-122） */
export type OcrOrientation = 'auto' | 'horizontal' | 'vertical' | 'horizontal-tra' | 'vertical-tra';

/** 下拉框的取值顺序：先简体三档（日常），再繁体两档 */
export const OCR_ORIENTATIONS: readonly OcrOrientation[] = [
  'auto',
  'horizontal',
  'vertical',
  'horizontal-tra',
  'vertical-tra',
];

export function isOcrOrientation(value: unknown): value is OcrOrientation {
  return typeof value === 'string' && (OCR_ORIENTATIONS as readonly string[]).includes(value);
}

/** 繁体字形（用 chi_tra 系模型）；auto 仍按简体 */
export function isTraditional(orientation: OcrOrientation): boolean {
  return orientation === 'horizontal-tra' || orientation === 'vertical-tra';
}

/** 用户明确指认了竖排（会省掉整页横排尝试）；auto 不在内 */
export function isVerticalChoice(orientation: OcrOrientation): boolean {
  return orientation === 'vertical' || orientation === 'vertical-tra';
}

/** 横排模型：中文 + 拉丁字母与数字 */
export function horizontalLang(orientation: OcrOrientation): string {
  return isTraditional(orientation) ? 'chi_tra' : 'chi_sim';
}

/** 竖排识别用的组合：竖排模型 + 横排模型兜底拉丁字母 */
export function verticalLang(orientation: OcrOrientation): string {
  return isTraditional(orientation) ? 'chi_tra+chi_tra_vert' : 'chi_sim+chi_sim_vert';
}
