import { describe, expect, it } from 'vitest';
import { autoLevels, coverScore, pickCoverPage, COVER_SCORE_MIN } from './cover';

/** 造一张灰度图：paint(x,y) 返回 0–255 */
function gray(width: number, height: number, paint: (x: number, y: number) => number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = paint(x, y);
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return data;
}

describe('coverScore：一页有多少笔画', () => {
  it('纯灰页几乎没有分', () => {
    expect(coverScore(gray(40, 40, () => 200), 40, 40)).toBe(0);
  });

  it('有黑白相间的字，分明显更高', () => {
    const score = coverScore(gray(40, 40, (x) => (x % 2 === 0 ? 20 : 240)), 40, 40);
    expect(score).toBeGreaterThan(COVER_SCORE_MIN);
  });

  it('淡墨页（灰底上一点墨）介于两者之间，但低于正常页', () => {
    const faint = coverScore(gray(40, 40, (x) => (x % 2 === 0 ? 170 : 200)), 40, 40);
    const solid = coverScore(gray(40, 40, (x) => (x % 2 === 0 ? 20 : 240)), 40, 40);
    expect(faint).toBeGreaterThan(0);
    expect(faint).toBeLessThan(solid);
  });

  it('尺寸不足时返回 0，不抛错', () => {
    expect(coverScore(new Uint8ClampedArray(4), 1, 1)).toBe(0);
  });
});

describe('pickCoverPage：扉页优先，看不清才换', () => {
  it('第 1 页够清楚就用第 1 页', () => {
    expect(
      pickCoverPage([
        { page: 1, score: 0.2 },
        { page: 2, score: 0.5 },
      ]),
    ).toBe(1);
  });

  it('第 1 页糊了，取分最高的一页', () => {
    expect(
      pickCoverPage([
        { page: 1, score: 0.001 },
        { page: 2, score: 0.08 },
        { page: 3, score: 0.12 },
      ]),
    ).toBe(3);
  });

  it('都没有分时仍回第 1 页（宁可糊，不要随机）', () => {
    expect(
      pickCoverPage([
        { page: 1, score: 0 },
        { page: 2, score: 0 },
      ]),
    ).toBe(1);
  });

  it('没有候选时回 1', () => {
    expect(pickCoverPage([])).toBe(1);
  });
});

describe('autoLevels：灰糊封面补一次光', () => {
  it('窄色调被拉满，纸更白、墨更黑', () => {
    const data = gray(20, 20, (x) => (x % 2 === 0 ? 150 : 190));
    expect(autoLevels(data, 20, 20)).toBe(true);
    const values = new Set<number>();
    for (let i = 0; i < data.length; i += 4) values.add(data[i]!);
    expect(Math.min(...values)).toBeLessThan(30);
    expect(Math.max(...values)).toBeGreaterThan(225);
  });

  it('反差本来就够的图不动（照片不该被拉成硬调）', () => {
    const data = gray(20, 20, (x) => (x < 10 ? 10 : 245));
    const before = Array.from(data.slice(0, 40));
    expect(autoLevels(data, 20, 20)).toBe(false);
    expect(Array.from(data.slice(0, 40))).toEqual(before);
  });

  it('整页一个颜色时不动（没有可分的东西，拉只会变成噪点）', () => {
    const data = gray(20, 20, () => 128);
    expect(autoLevels(data, 20, 20)).toBe(false);
  });
});
