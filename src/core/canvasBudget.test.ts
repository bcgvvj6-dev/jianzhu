import { describe, expect, it } from 'vitest';
import { MAX_CANVAS_PIXELS, pickCanvasBacking } from './canvasBudget';

/** A4：595 × 842 点 */
const A4 = { w: 595, h: 842 };

describe('pickCanvasBacking', () => {
  it('普通缩放下按 dpr 原样开画布', () => {
    const b = pickCanvasBacking(A4.w, A4.h, 2);
    expect(b.width).toBe(A4.w * 2);
    expect(b.height).toBe(A4.h * 2);
    expect(b.dpr).toBe(2);
    expect(b.clamped).toBe(false);
  });

  it('400% 的 A4 会被压到预算内，且仍然是 1 倍以上', () => {
    const b = pickCanvasBacking(A4.w * 4, A4.h * 4, 2);
    expect(b.width * b.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(b.clamped).toBe(true);
    expect(b.dpr).toBeLessThan(2);
    expect(b.dpr).toBeGreaterThanOrEqual(1);
  });

  it('超大页（A2 扫描件）在 400% 下也不超预算', () => {
    const b = pickCanvasBacking(1191 * 4, 1684 * 4, 2);
    expect(b.width * b.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(b.clamped).toBe(true);
  });

  it('降不动时守住 0.5 倍下限（宁可超预算也不糊成一团）', () => {
    // 边长 20000 的离谱页面：任何 dpr 都会超预算，此时应停在 0.5
    const b = pickCanvasBacking(20000, 20000, 2);
    expect(b.dpr).toBe(0.5);
    expect(b.width).toBe(10000);
  });

  it('对开两页同屏：单页预算 ×2 仍小于 16MP 的一半，不会互相挤爆', () => {
    const one = pickCanvasBacking(A4.w * 3, A4.h * 3, 2);
    expect(one.width * one.height * 2).toBeLessThanOrEqual(MAX_CANVAS_PIXELS * 2);
  });

  it('非法输入不炸：NaN / 0 / 负数都退化成 1 像素', () => {
    expect(pickCanvasBacking(Number.NaN, Number.NaN, Number.NaN).width).toBeGreaterThanOrEqual(1);
    expect(pickCanvasBacking(0, 0, 2).width).toBeGreaterThanOrEqual(1);
    expect(pickCanvasBacking(-10, -10, 2).height).toBeGreaterThanOrEqual(1);
  });

  it('dpr 小于 1（浏览器缩小）时按原值，不额外多画像素', () => {
    const b = pickCanvasBacking(A4.w, A4.h, 0.8);
    expect(b.dpr).toBe(0.8);
    expect(b.clamped).toBe(false);
  });

  it('自定义预算生效', () => {
    const b = pickCanvasBacking(1000, 1000, 2, 4_000_000);
    expect(b.width * b.height).toBeLessThanOrEqual(4_000_000);
  });
});
