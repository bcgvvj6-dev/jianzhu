import { describe, expect, it } from 'vitest';
import { pageLabel, toCnNumber } from './cnNumber';

describe('中文数字', () => {
  it('个位', () => {
    expect(toCnNumber(0)).toBe('〇');
    expect(toCnNumber(1)).toBe('一');
    expect(toCnNumber(9)).toBe('九');
  });

  it('十位：一十写作十，十几写作十几', () => {
    expect(toCnNumber(10)).toBe('十');
    expect(toCnNumber(11)).toBe('十一');
    expect(toCnNumber(19)).toBe('十九');
    expect(toCnNumber(20)).toBe('二十');
    expect(toCnNumber(24)).toBe('二十四');
    expect(toCnNumber(99)).toBe('九十九');
  });

  it('百位与零', () => {
    expect(toCnNumber(100)).toBe('一百');
    expect(toCnNumber(105)).toBe('一百〇五');
    expect(toCnNumber(110)).toBe('一百一十');
    expect(toCnNumber(743)).toBe('七百四十三');
  });

  it('千位', () => {
    expect(toCnNumber(1000)).toBe('一千');
    expect(toCnNumber(1001)).toBe('一千〇一');
    expect(toCnNumber(2024)).toBe('二千〇二十四');
  });

  it('超范围与原样返回', () => {
    expect(toCnNumber(10000)).toBe('10000');
    expect(toCnNumber(NaN)).toBe('NaN');
  });

  it('页码标签与数字同源', () => {
    expect(pageLabel(24)).toBe('二十四');
  });
});
