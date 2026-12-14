/**
 * auto 方向下「要不要再按竖排试一遍」以及「两遍里听谁的」（D-122）。
 *
 * 旧判据只有一个：横排那一遍认出的词数 < 8 才重试。实测竖排影印页横排照样能认出一堆
 * 乱码词（67 个），于是永远不触发，用户看到的是整页乱码 + 14% 置信度、没有任何提示。
 *
 * 现在三条判据任一成立就重试：
 *  1. 词数太少（这一页几乎没字）；
 *  2. 置信度太低（横排认竖排页实测 14%，正常横排页在 60% 以上）；
 *  3. 词框几何看起来是竖排（复用 `core/verticalDetect` 的判定）。
 *
 * 两遍择优看 `词数 × 置信度`：两个都要看——只看词数会把「一堆低置信度乱码」判成更好，
 * 只看置信度会被「认出一两个字但很自信」骗过去。
 */

/** 横排那一遍认出的词数低于它就重试 */
export const AUTO_MIN_WORDS = 8;
/** 横排那一遍的置信度低于它就重试（0–100） */
export const AUTO_RETRY_CONF = 45;

export function shouldRetryVertical(words: number, confidence: number, looksVertical: boolean): boolean {
  return words < AUTO_MIN_WORDS || confidence < AUTO_RETRY_CONF || looksVertical;
}

/** 两遍结果的可比分数；非有限数与负数一律当 0，避免坏数据把好结果挤掉 */
export function passScore(words: number, confidence: number): number {
  const w = Number.isFinite(words) ? Math.max(0, words) : 0;
  const c = Number.isFinite(confidence) ? Math.max(0, confidence) : 0;
  return w * c;
}

/** 第二遍（竖排）是否胜出 */
export function verticalWins(
  first: { words: number; confidence: number },
  second: { words: number; confidence: number },
): boolean {
  return passScore(second.words, second.confidence) > passScore(first.words, first.confidence);
}
