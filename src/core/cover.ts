/**
 * 封面挑页与补光（B-098）。
 *
 * 问题：封面取第 1 页重渲染，缩到 160px 宽。普通 PDF 第 1 页是扉页，字大、够看；
 * 但扫描件的第 1 页常是「浅灰底 + 淡墨」，缩到这个尺寸只剩一层灰——新用户面对
 * 一排糊封面，会以为导入失败。
 *
 * 两条补救，都不动源文件，只动这张 160px 的缩略图：
 * 1. `coverScore` 量一页「有多少笔画」：平均梯度。空白页、纯灰页接近 0，有字的页明显高。
 *    第 1 页分太低才往后翻几页（不盲目前移，扉页仍优先）。
 * 2. `autoLevels` 把窄色调拉满：扫描件的墨色只落在 0.55–0.78 这一小段里，
 *    按 1%–99% 分位拉伸之后字才立得住。色调本来就宽的图（照片、彩色封面）不动。
 */

/** 平均梯度（0–1）：一页的「笔画密度」。空白与纯灰几乎为 0 */
export function coverScore(data: Uint8ClampedArray, width: number, height: number): number {
  if (width < 2 || height < 1) return 0;
  const lum = (i: number) => 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width - 1; x++) {
      const i = row + x * 4;
      sum += Math.abs(lum(i) - lum(i + 4));
      n++;
    }
  }
  return n > 0 ? sum / n / 255 : 0;
}

/** 低于这个分就算「一页糊」：够不着字的边缘，只剩纸的灰 */
export const COVER_SCORE_MIN = 0.035;

export interface CoverCandidate {
  page: number;
  score: number;
}

/**
 * 从候选页里挑封面：第 1 页合格就用它，否则取分最高的一页（同分取靠前的）。
 * 不选「分最高」而是「先看第 1 页」，是因为扉页才是书的脸；
 * 只有当这张脸根本看不清时才换。
 */
export function pickCoverPage(candidates: readonly CoverCandidate[]): number {
  if (candidates.length === 0) return 1;
  const first = candidates[0]!;
  if (first.page === 1 && first.score >= COVER_SCORE_MIN) return 1;
  let best = first;
  for (const candidate of candidates) {
    if (candidate.score > best.score) best = candidate;
  }
  return best.page;
}

/** 亮度分位数：用来判断「这张图是不是挤在一条窄色调里」 */
function percentiles(data: Uint8ClampedArray, width: number, height: number): { low: number; high: number } {
  const bins = new Uint32Array(256);
  const total = width * height;
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    const value = Math.round(0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!);
    bins[Math.max(0, Math.min(255, value))]!++;
  }
  const at = (fraction: number): number => {
    const target = total * fraction;
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += bins[v]!;
      if (seen >= target) return v;
    }
    return 255;
  };
  return { low: at(0.01), high: at(0.99) };
}

/** 色调跨度小于这个值（0–255）才算「灰糊」；正常页面的墨与纸差得远 */
const NARROW_RANGE = 96;

/**
 * 自动色阶：把 1%–99% 分位拉满到 0–255，原地改 ImageData。
 * 返回是否动过——没动就说明这张图本来就有足够反差。
 */
export function autoLevels(data: Uint8ClampedArray, width: number, height: number): boolean {
  if (width < 1 || height < 1) return false;
  const { low, high } = percentiles(data, width, height);
  const span = high - low;
  if (span >= NARROW_RANGE || span < 8) return false;
  const scale = 255 / span;
  // 三通道同一张映射表：分开拉会把偏黄的纸拉成中性灰
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, (v - low) * scale));
  const total = width * height;
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    data[i] = lut[data[i]!]!;
    data[i + 1] = lut[data[i + 1]!]!;
    data[i + 2] = lut[data[i + 2]!]!;
  }
  return true;
}
