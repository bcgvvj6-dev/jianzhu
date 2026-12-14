/**
 * 命中测试：屏幕坐标 → 页面归一化坐标 → 字形 / 文本项 bbox。
 *
 * 为什么用归一化坐标：字形框存的是 0~1 的相对位置（方案 §5），与缩放、旋转、
 * 设备像素比都无关。命中判定一律在归一化空间做，缩放变了不用重算任何索引。
 */

export interface NormalizedPoint {
  x: number;
  y: number;
}

/** 只取用得到的字段，方便单测直接传对象，不必造 DOMRect */
export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 归一化空间的矩形（0~1） */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GlyphBox extends Box {
  id: string;
}

/** 屏幕坐标（clientX/Y）→ 页面归一化坐标；页面矩形退化时返回 null */
export function screenToNormalized(clientX: number, clientY: number, page: RectLike): NormalizedPoint | null {
  if (page.width <= 0 || page.height <= 0) return null;
  return {
    x: (clientX - page.left) / page.width,
    y: (clientY - page.top) / page.height,
  };
}

/** 归一化坐标 → 屏幕坐标（画高亮框、浮动菜单定位用） */
export function normalizedToScreen(point: NormalizedPoint, page: RectLike): { x: number; y: number } {
  return { x: page.left + point.x * page.width, y: page.top + point.y * page.height };
}

export function boxContains(box: Box, point: NormalizedPoint): boolean {
  return point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h;
}

/**
 * 命中哪个字形。多个框重叠时取面积最小的那个——夹注小字压在大字框上时，
 * 用户想点的是小字。
 */
export function hitGlyph(point: NormalizedPoint, boxes: readonly GlyphBox[]): string | null {
  let best: GlyphBox | null = null;
  for (const box of boxes) {
    if (!boxContains(box, point)) continue;
    if (best === null || box.w * box.h < best.w * best.h) best = box;
  }
  return best?.id ?? null;
}

/** 命中任意框：只想知道「这儿有没有字」，不要具体是哪一个 */
export function hitAny(point: NormalizedPoint, boxes: readonly Box[]): boolean {
  return boxes.some((box) => boxContains(box, point));
}

/** 由两个归一化点得到矩形（拖框新建补字框）：自动纠正反向拖拽 */
export function boxFromPoints(a: NormalizedPoint, b: NormalizedPoint): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** 框太小就不算数：手抖点一下不该建出一个 0.2% 宽的补字框 */
export const MIN_BOX_SIZE = 0.004;

export function isUsableBox(box: Box): boolean {
  return box.w >= MIN_BOX_SIZE && box.h >= MIN_BOX_SIZE;
}
