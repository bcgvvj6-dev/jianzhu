import { describe, expect, it } from 'vitest';
import { levelBounds, sharpenInPlace, stretchInPlace, toGray, trimBounds } from './preprocess';

function gray(values: number[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(values.length * 4);
  values.forEach((v, i) => {
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  });
  return out;
}

describe('灰度与拉伸', () => {
  it('按 Rec.601 取亮度', () => {
    const g = toGray(gray([0, 128, 255]));
    expect([...g]).toEqual([0, 128, 255]);
  });

  it('分位拉伸把纸压白、墨压黑', () => {
    // 90% 的像素在 180–220（纸），少量在 40（墨）
    const values: number[] = [];
    for (let i = 0; i < 90; i++) values.push(190 + (i % 30));
    for (let i = 0; i < 10; i++) values.push(40);
    const g = toGray(gray(values));
    const bounds = levelBounds(g, 0.02, 0.98);
    expect(bounds.lo).toBeGreaterThan(30);
    expect(bounds.hi).toBeLessThan(230);
    stretchInPlace(g, bounds);
    expect(g[0]).toBeGreaterThan(200);
    expect(g[g.length - 1]).toBe(0);
  });

  it('近乎单色的空白页不做拉伸', () => {
    const g = gray(new Array(100).fill(250));
    expect(levelBounds(g)).toEqual({ lo: 0, hi: 255 });
  });
});

describe('扫描黑边', () => {
  it('裁掉四周连续的暗带', () => {
    const w = 100;
    const h = 100;
    const g = new Uint8ClampedArray(w * h).fill(240);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (y < 2 || x < 2) g[y * w + x] = 20;
      }
    }
    const box = trimBounds(g, w, h);
    expect(box.x).toBe(2);
    expect(box.y).toBe(2);
    expect(box.w).toBeLessThan(w);
  });

  it('暗带过大时不裁（否则会把正文裁掉）', () => {
    const w = 60;
    const h = 60;
    const g = new Uint8ClampedArray(w * h).fill(10);
    const box = trimBounds(g, w, h);
    expect(box).toEqual({ x: 0, y: 0, w, h });
  });
});

describe('锐化', () => {
  it('不动边界像素，中心对比增强', () => {
    const w = 5;
    const h = 5;
    const g = new Uint8ClampedArray(w * h).fill(120);
    g[2 * w + 2] = 200;
    const before = g[0];
    sharpenInPlace(g, w, h, 0.5);
    expect(g[0]).toBe(before);
    expect(g[2 * w + 2]).toBeGreaterThan(200);
  });
});
