import { describe, expect, it } from 'vitest';
import {
  hexToHsv,
  hexToRgb,
  hsvHueColor,
  hsvToHex,
  isHexColor,
  normalizeHex,
  rgbToHex,
  swatchBorderFor,
} from './color';

describe('normalizeHex', () => {
  it('接受三位与六位，统一小写并补 #', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex('b23a2e')).toBe('#b23a2e');
    expect(normalizeHex('  #2A2622  ')).toBe('#2a2622');
  });

  it('非法输入返回 null', () => {
    expect(normalizeHex('')).toBeNull();
    expect(normalizeHex('#12')).toBeNull();
    expect(normalizeHex('#12345g')).toBeNull();
    expect(normalizeHex('rgb(1,2,3)')).toBeNull();
  });

  it('isHexColor 与 normalizeHex 口径一致', () => {
    expect(isHexColor('#fff')).toBe(true);
    expect(isHexColor('#ffffff')).toBe(true);
    expect(isHexColor('#ffff')).toBe(false);
  });
});

describe('hexToRgb / rgbToHex', () => {
  it('解析与回写互为逆运算', () => {
    expect(hexToRgb('#2a2622')).toEqual({ r: 42, g: 38, b: 34 });
    expect(rgbToHex(42, 38, 34)).toBe('#2a2622');
    expect(rgbToHex(255, 255, 255)).toBe('#ffffff');
    expect(rgbToHex(0, 0, 0)).toBe('#000000');
  });

  it('越界通道值夹紧而不是溢出', () => {
    expect(rgbToHex(300, -20, 128)).toBe('#ff0080');
  });
});

describe('hexToHsv', () => {
  it('红 / 白 / 黑 / 灰的基本值', () => {
    expect(hexToHsv('#ff0000')).toEqual({ h: 0, s: 1, v: 1 });
    expect(hexToHsv('#ffffff')).toEqual({ h: 0, s: 0, v: 1 });
    expect(hexToHsv('#000000')).toEqual({ h: 0, s: 0, v: 0 });
    const gray = hexToHsv('#808080');
    expect(gray.s).toBe(0);
    expect(gray.v).toBeCloseTo(128 / 255, 5);
  });

  it('各原色的色相落在正确区间', () => {
    expect(hexToHsv('#00ff00').h).toBeCloseTo(120, 5);
    expect(hexToHsv('#0000ff').h).toBeCloseTo(240, 5);
    expect(hexToHsv('#ff0000').h).toBeCloseTo(0, 5);
  });

  it('非法输入按黑色处理', () => {
    expect(hexToHsv('nope')).toEqual({ h: 0, s: 0, v: 0 });
  });
});

describe('hsvToHex', () => {
  it('六个色相端点分别得到原色', () => {
    expect(hsvToHex({ h: 0, s: 1, v: 1 })).toBe('#ff0000');
    expect(hsvToHex({ h: 60, s: 1, v: 1 })).toBe('#ffff00');
    expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe('#00ff00');
    expect(hsvToHex({ h: 180, s: 1, v: 1 })).toBe('#00ffff');
    expect(hsvToHex({ h: 240, s: 1, v: 1 })).toBe('#0000ff');
    expect(hsvToHex({ h: 300, s: 1, v: 1 })).toBe('#ff00ff');
  });

  it('色相取模、s/v 夹紧', () => {
    expect(hsvToHex({ h: 360, s: 1, v: 1 })).toBe('#ff0000');
    expect(hsvToHex({ h: -120, s: 1, v: 1 })).toBe('#0000ff');
    expect(hsvToHex({ h: 0, s: 5, v: 5 })).toBe('#ff0000');
    expect(hsvToHex({ h: 0, s: Number.NaN, v: 1 })).toBe('#ffffff');
  });

  it('与 hexToHsv 往返稳定（含传统色）', () => {
    for (const hex of ['#2a2622', '#b23a2e', '#2f6f73', '#6b4e9b', '#8c6239', '#c9a227', '#7f7f7f']) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    }
  });

  it('hsvHueColor 给出该色相的纯色，供渐变使用', () => {
    expect(hsvHueColor(0)).toBe('#ff0000');
    expect(hsvHueColor(120)).toBe('#00ff00');
  });
});

describe('swatchBorderFor', () => {
  it('深色给浅描边，浅色给深描边', () => {
    expect(swatchBorderFor('#000000')).toContain('140');
    expect(swatchBorderFor('#ffffff')).toContain('60');
  });
});
