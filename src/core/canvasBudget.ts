/**
 * 画布像素预算：一页最多能画多大。
 *
 * 问题：页面画布是按「CSS 尺寸 × 设备像素比」开的，两端都不小。
 * A4（595×842 点）在 400% 缩放、dpr=2 时是 4760×6736 ≈ 3200 万像素，
 * 一张 RGBA 位图就是 128MB；对开两页 256MB。Android 上这不是「慢」，
 * 是直接 OOM 崩掉——而放大到 400% 读影印件恰恰是古籍阅读的常规动作。
 *
 * 做法：给单页设一个像素上限（16MP ≈ 64MB），超了先降设备像素比，
 * 还不够就降渲染分辨率（画布仍被 CSS 拉到满格，只是位图没那么细）。
 * **模糊胜过崩溃**：400% 下即使按 dpr=1 渲染，也已经是 PDF 点尺寸的 4 倍，
 * 放大读字的清晰度足够；真到了要 1:1 看纸纹的程度，那是另一个量级的问题
 * （需要瓦片化，尚未实现）。
 *
 * 纯函数，不碰 DOM：调用方把 dpr 与 CSS 缩放传进来，拿回该用多大的画布。
 */

/** 单页画布像素上限（16MP ≈ 64MB RGBA）。留足对开两页同时存在的余量。 */
export const MAX_CANVAS_PIXELS = 16 * 1024 * 1024;

/** 设备像素比上限：dpr 再高对阅读没有增益，只是多烧内存 */
export const MAX_DPR = 2;

/** 渲染分辨率下限：低于 0.5 倍 CSS 尺寸就真的糊了，宁可超出预算也不再降 */
const MIN_RENDER_RATIO = 0.5;

export interface CanvasBacking {
  /** 画布后备像素宽（要写进 canvas.width） */
  width: number;
  /** 画布后备像素高（要写进 canvas.height） */
  height: number;
  /** 实际生效的设备像素比（可能小于传入的 dpr） */
  dpr: number;
  /** 是否因为预算被压过（调用方可据此跳过「重画一次更清晰」之类的优化） */
  clamped: boolean;
}

/**
 * 决定一页画布该开多大。
 *
 * @param cssWidth  页面在屏幕上的 CSS 宽度（PDF 点 × 缩放）
 * @param cssHeight 页面在屏幕上的 CSS 高度
 * @param dpr       设备像素比（调用方已按 MAX_DPR 收过一遍）
 * @param budget    像素上限
 */
export function pickCanvasBacking(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  budget: number = MAX_CANVAS_PIXELS,
): CanvasBacking {
  const w = Number.isFinite(cssWidth) ? Math.max(1, cssWidth) : 1;
  const h = Number.isFinite(cssHeight) ? Math.max(1, cssHeight) : 1;
  const want = Number.isFinite(dpr) ? Math.max(MIN_RENDER_RATIO, dpr) : 1;

  const pixels = w * h;
  // 预算内：原样
  if (pixels * want * want <= budget) {
    return {
      width: Math.max(1, Math.floor(w * want)),
      height: Math.max(1, Math.floor(h * want)),
      dpr: want,
      clamped: false,
    };
  }

  // 超预算：把 dpr 压到刚好装得下
  const allowed = Math.sqrt(budget / pixels);
  const effective = Math.max(MIN_RENDER_RATIO, Math.min(want, allowed));
  return {
    width: Math.max(1, Math.floor(w * effective)),
    height: Math.max(1, Math.floor(h * effective)),
    dpr: effective,
    clamped: effective < want,
  };
}
