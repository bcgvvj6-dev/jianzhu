import { describe, expect, it } from 'vitest';
import { buildSheets, sheetFirstPage, sheetIndexOf, sheetLastPage } from './spread';

const A4 = { width: 595, height: 842 };
const sizes = Array.from({ length: 6 }, () => A4);

describe('buildSheets（单页）', () => {
  it('每页一折，顺序不变（rtl 也不改）', () => {
    const sheets = buildSheets(sizes, false, 'rtl');
    expect(sheets.map((s) => s.pages)).toEqual([[1], [2], [3], [4], [5], [6]]);
    expect(sheets[0]!.width).toBe(595);
  });

  it('空文档返回空数组', () => {
    expect(buildSheets([], true)).toEqual([]);
  });
});

describe('buildSheets（对开）', () => {
  it('封面单独，之后左偶右奇', () => {
    const sheets = buildSheets(sizes, true);
    expect(sheets.map((s) => s.pages)).toEqual([[1], [2, 3], [4, 5], [6]]);
  });

  it('右起时组内反转，先读右页', () => {
    const sheets = buildSheets(sizes, true, 'rtl');
    expect(sheets.map((s) => s.pages)).toEqual([[1], [3, 2], [5, 4], [6]]);
  });

  it('组宽取两页之和，组高取较高页', () => {
    const mixed = [A4, A4, { width: 842, height: 595 }, A4];
    const sheets = buildSheets(mixed, true);
    expect(sheets[1]).toEqual({ pages: [2, 3], width: 595 + 842, height: 842 });
  });

  it('两页时只有封面与第二页两折', () => {
    expect(buildSheets(sizes.slice(0, 2), true).map((s) => s.pages)).toEqual([[1], [2]]);
  });

  it('单页文档对开也只有一折', () => {
    expect(buildSheets(sizes.slice(0, 1), true).map((s) => s.pages)).toEqual([[1]]);
  });
});

describe('定位辅助', () => {
  const sheets = buildSheets(sizes, true);

  it('页码找所在折', () => {
    expect(sheetIndexOf(sheets, 1)).toBe(0);
    expect(sheetIndexOf(sheets, 3)).toBe(1);
    expect(sheetIndexOf(sheets, 5)).toBe(2);
    expect(sheetIndexOf(sheets, 99)).toBe(-1);
  });

  it('起读页与结束页（右起时起读页是右边的页）', () => {
    const rtl = buildSheets(sizes, true, 'rtl');
    expect(sheetFirstPage(sheets, 3)).toBe(2);
    expect(sheetLastPage(sheets, 3)).toBe(3);
    expect(sheetFirstPage(rtl, 3)).toBe(3);
    expect(sheetLastPage(rtl, 3)).toBe(2);
  });

  it('单页模式下首尾页都是自己', () => {
    const single = buildSheets(sizes, false);
    expect(sheetFirstPage(single, 4)).toBe(4);
    expect(sheetLastPage(single, 4)).toBe(4);
  });
});
