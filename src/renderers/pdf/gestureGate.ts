/**
 * 手势闸门：告诉「页内文字层」现在是不是双指缩放。
 *
 * 为什么需要：文字层的拖选走的是 pointerdown + setPointerCapture，双指缩放时
 * 第一根手指已经按下去了，第二根落下之后文字层仍会按单指拖选继续走——
 * 于是缩放的同时弹出一个选区菜单（实测如此）。这里用一个极小的模块级闸门解决：
 * 缩放开始 → 广播一次，文字层立刻放弃当前拖选；缩放期间文字层不再接受新的按下。
 *
 * 为什么不做成 props：这条信号是「瞬时的、跨层的」，穿过 PdfView → PdfPage →
 * PdfTextLayer 三层 props 会让三层的签名都为了一个布尔值变脏，而且文字层在
 * 手势进行中重渲染本身就要避免（性能）。
 */

let pinching = false;
const listeners = new Set<() => void>();

export function isPinching(): boolean {
  return pinching;
}

/** 缩放开始：置位并广播（文字层据此中止当前拖选） */
export function beginPinch(): void {
  if (pinching) return;
  pinching = true;
  for (const fn of listeners) fn();
}

export function endPinch(): void {
  pinching = false;
}

/** 文字层订阅：回调里应当清掉拖选预览与已选片段 */
export function onPinchBegin(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
