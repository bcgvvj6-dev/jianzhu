/**
 * 识别前的图像处理：这一步决定了误字的多少，比换模型有效得多。
 *
 * 扫描书页的典型问题是：字小（正文常只有 8–10pt）、纸色发黄且不匀、装订阴影
 * 造成一侧偏暗、页面四周有黑边。tesseract 对这些都很敏感：
 *  - 直接按屏幕分辨率（常只有 900px 宽）识别，小字基本认不准 → 放大到长边 2400px；
 *  - 偏暗或低对比，阈值切在错误位置，笔画粘连 → 先做分位拉伸把纸压白、墨压黑；
 *  - 扫描黑边会被当成版面分割线 → 从四边裁掉连续暗带。
 *
 * 纯计算部分（直方图分位、暗边判定、灰度）抽成独立函数，便于单测；
 * 依赖 canvas 的部分集中在 preprocessImage。
 */

/** 分位拉伸的上下界：只取 1%–99%，避免单个墨点或反光白斑把范围拉满 */
export interface LevelBounds {
  lo: number;
  hi: number;
}

/** Rec.601 灰度（纸偏黄时仍能保住笔画与纸的分离度） */
export function toGray(rgba: Uint8ClampedArray | Uint8Array): Uint8ClampedArray {
  const n = Math.floor(rgba.length / 4);
  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    out[i] = (rgba[p]! * 299 + rgba[p + 1]! * 587 + rgba[p + 2]! * 114) / 1000;
  }
  return out;
}

/** 直方图分位：返回应被映射为 0 与 255 的灰度值 */
export function levelBounds(gray: Uint8ClampedArray, lowRatio = 0.01, highRatio = 0.99): LevelBounds {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]!]! += 1;
  const total = gray.length;
  if (total === 0) return { lo: 0, hi: 255 };
  let acc = 0;
  let lo = 0;
  let hi = 255;
  const lowMark = total * lowRatio;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc >= lowMark) {
      lo = v;
      break;
    }
  }
  acc = 0;
  const highMark = total * highRatio;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc >= highMark) {
      hi = v;
      break;
    }
  }
  // 拉伸区间过窄说明整页几乎是单色（空白页），此时不动比乱拉好
  if (hi - lo < 24) return { lo: 0, hi: 255 };
  return { lo, hi };
}

/** 按分位把 [lo,hi] 拉满到 [0,255] */
export function stretchInPlace(gray: Uint8ClampedArray, bounds: LevelBounds): void {
  const { lo, hi } = bounds;
  if (hi <= lo) return;
  const k = 255 / (hi - lo);
  for (let i = 0; i < gray.length; i++) {
    const v = (gray[i]! - lo) * k;
    gray[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
}

/** 一行/一列的暗像素占比 */
function darkRatio(gray: Uint8ClampedArray, w: number, h: number, axis: 'row' | 'col', index: number, dark: number): number {
  let n = 0;
  let hit = 0;
  if (axis === 'row') {
    for (let x = 0; x < w; x++) {
      n++;
      if (gray[index * w + x]! < dark) hit++;
    }
  } else {
    for (let y = 0; y < h; y++) {
      n++;
      if (gray[y * w + index]! < dark) hit++;
    }
  }
  return n === 0 ? 0 : hit / n;
}

export interface TrimBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 找扫描黑边：从四边向内扫，连续「几乎整行都暗」的头几行视为装订/边框阴影。
 * 最多各裁 4%，且裁完必须仍剩 80% 以上面积——宁可留着黑边，也不能把正文裁掉。
 */
export function trimBounds(gray: Uint8ClampedArray, w: number, h: number, dark = 70, ratio = 0.72): TrimBounds {
  const maxX = Math.floor(w * 0.04);
  const maxY = Math.floor(h * 0.04);
  let top = 0;
  let bottom = h;
  let left = 0;
  let right = w;
  while (top < maxY && darkRatio(gray, w, h, 'row', top, dark) > ratio) top++;
  while (bottom > h - maxY && darkRatio(gray, w, h, 'row', bottom - 1, dark) > ratio) bottom--;
  while (left < maxX && darkRatio(gray, w, h, 'col', left, dark) > ratio) left++;
  while (right > w - maxX && darkRatio(gray, w, h, 'col', right - 1, dark) > ratio) right--;
  const outW = right - left;
  const outH = bottom - top;
  // 按面积判：四边各裁 4% 也只损失 8% 面积，超过一成说明这不是黑边而是整页偏暗
  if (outW * outH < w * h * 0.9) return { x: 0, y: 0, w, h };
  return { x: left, y: top, w: outW, h: outH };
}

export interface PreprocessOptions {
  /** 目标长边像素。中文正文在 300dpi 下约 40px 高，识别率明显好于 20px */
  targetLong?: number;
  /** 锐化强度，0 关。1 已足够，过高会把纸纹当笔画 */
  sharpen?: number;
  /** 是否裁掉扫描黑边 */
  trim?: boolean;
}

export interface Preprocessed {
  canvas: HTMLCanvasElement;
  /** 处理图坐标 → PDF 点坐标（归一化页坐标） */
  toPage: (x: number, y: number) => { x: number; y: number };
  /** 实际用的放大倍数，便于日志与调参 */
  scale: number;
}

const DEFAULT_LONG = 2400;

/**
 * 处理流程：放大 → 灰度 → 分位拉伸 → 锐化（可选）→ 裁边（可选）。
 * 不在这里二值化：tesseract 自己会做局部二值化，提前切成硬黑白反而丢细笔画。
 */
export function preprocessImage(
  src: HTMLCanvasElement,
  pageWidth: number,
  pageHeight: number,
  options: PreprocessOptions = {},
): Preprocessed {
  const targetLong = options.targetLong ?? DEFAULT_LONG;
  const sharpen = options.sharpen ?? 0.32;
  const doTrim = options.trim ?? true;

  const srcW = src.width;
  const srcH = src.height;
  const long = Math.max(srcW, srcH);
  // 只放大不缩小：缩小会把已经模糊的扫描字彻底毁掉；上限 3 倍，再大只是变慢
  const scale = Math.min(3, Math.max(1, targetLong / Math.max(1, long)));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建画布上下文');
  // 先铺白：源图有透明像素时不会被读成黑色
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);

  const image = ctx.getImageData(0, 0, w, h);
  const gray = toGray(image.data);
  stretchInPlace(gray, levelBounds(gray));
  if (sharpen > 0) sharpenInPlace(gray, w, h, sharpen);

  // 灰度写回三通道，alpha 保持不透明
  const data = image.data;
  for (let i = 0; i < gray.length; i++) {
    const v = gray[i]!;
    const p = i * 4;
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);

  const box = doTrim ? trimBounds(gray, w, h) : { x: 0, y: 0, w, h };
  let out = canvas;
  if (box.w !== w || box.h !== h) {
    out = document.createElement('canvas');
    out.width = box.w;
    out.height = box.h;
    const octx = out.getContext('2d');
    if (!octx) throw new Error('无法创建画布上下文');
    octx.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
  }

  // 处理图 → PDF 点：先去裁剪偏移、再除以放大倍数、最后按原图与页宽的比换算
  const kx = pageWidth / srcW;
  const ky = pageHeight / srcH;
  const toPage = (x: number, y: number) => ({
    x: (x + box.x) * (1 / scale) * kx,
    y: (y + box.y) * (1 / scale) * ky,
  });

  return { canvas: out, toPage, scale };
}

/**
 * 3×3 反锐化：c + k*(c - 邻域均值)。
 * 用在灰度图上，只用整数近似，避免每像素一次浮点卷积把一页算到几百毫秒。
 */
export function sharpenInPlace(gray: Uint8ClampedArray, w: number, h: number, k: number): void {
  const copy = gray.slice();
  const kk = Math.max(0, Math.min(1, k));
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const sum =
        copy[i - w - 1]! + copy[i - w]! + copy[i - w + 1]! +
        copy[i - 1]! + copy[i]! + copy[i + 1]! +
        copy[i + w - 1]! + copy[i + w]! + copy[i + w + 1]!;
      const avg = sum / 9;
      const v = copy[i]! + (copy[i]! - avg) * kk * 2;
      gray[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
}
