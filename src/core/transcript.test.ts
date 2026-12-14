import { describe, expect, it } from 'vitest';
import { joinItems, pageItemsToText } from './transcript';
import type { TextItemLike } from './selection';

/** 造一个文字项：以左上角 + 字高为参，宽按字数估 */
function it_(str: string, x: number, y: number, size = 10, width?: number): TextItemLike {
  const w = width ?? [...str].length * size;
  return { str, x0: x, y0: y, x1: x + w, y1: y + size };
}

describe('joinItems', () => {
  it('汉字之间不补空格', () => {
    expect(joinItems([it_('子曰', 0, 0), it_('學而時習之', 20, 0)])).toBe('子曰學而時習之');
  });

  it('西文词间有几何空隙时补一个空格', () => {
    // 「hello」宽 30，下一项从 33 起 —— 空隙 3pt，字高 10pt，超过 18%
    expect(joinItems([it_('hello', 0, 0, 10, 30), it_('world', 33, 0, 10, 30)])).toBe('hello world');
  });

  it('被 PDF 切开的同一个词（间隙为 0）不补空格', () => {
    expect(joinItems([it_('hel', 0, 0, 10, 15), it_('lo', 15, 0, 10, 10)])).toBe('hello');
  });

  it('原文自带空白时不重复补', () => {
    expect(joinItems([it_('hello ', 0, 0, 10, 30), it_('world', 40, 0, 10, 30)])).toBe('hello world');
  });

  it('中英边界：汉字一侧不补空格', () => {
    expect(joinItems([it_('子曰', 0, 0, 10, 20), it_('Confucius', 30, 0, 10, 45)])).toBe('子曰Confucius');
  });

  it('空项被跳过，不影响空隙判断', () => {
    // 空项夹在中间且自身占位 x=5~10：若它被当成 prev，就会在 10 与 11 之间误判空隙
    expect(joinItems([it_('a', 0, 0, 10, 5), it_('', 5, 0, 10, 5), it_('b', 5, 0, 10, 5)])).toBe('ab');
  });

  it('零高度项不补空格（坏几何不该造出空格）', () => {
    const flat: TextItemLike = { str: 'b', x0: 100, y0: 0, x1: 110, y1: 0 };
    expect(joinItems([it_('a', 0, 0, 10, 5), flat])).toBe('ab');
  });
});

describe('pageItemsToText', () => {
  it('按视觉行分行，行内自左向右', () => {
    const items = [
      it_('第二行', 0, 30),
      it_('第一行', 0, 0),
      it_('前半', 0, 60),
      it_('后半', 40, 60),
    ];
    expect(pageItemsToText(items)).toBe('第一行\n第二行\n前半后半');
  });

  it('整页无字返回空串', () => {
    expect(pageItemsToText([])).toBe('');
    expect(pageItemsToText([it_('   ', 0, 0)])).toBe('');
  });

  it('竖排按列成行、右起', () => {
    // 右列 x=100（先读），左列 x=0
    const items = [
      it_('甲乙', 0, 0, 10, 10),
      it_('丙丁', 100, 0, 10, 10),
    ];
    // 竖排里每列内是自上而下；这里用极窄的项模拟竖列
    const cols = [
      { str: '丙', x0: 100, y0: 0, x1: 110, y1: 10 },
      { str: '丁', x0: 100, y0: 10, x1: 110, y1: 20 },
      { str: '甲', x0: 0, y0: 0, x1: 10, y1: 10 },
      { str: '乙', x0: 0, y0: 10, x1: 10, y1: 20 },
    ];
    expect(pageItemsToText(cols, { vertical: true })).toBe('丙丁\n甲乙');
    // 横排同样四项：视觉行不同，结果不同（说明 vertical 真的生效了）
    expect(pageItemsToText(items)).toBe('甲乙丙丁');
  });

  it('行间空行不会出现（同一行不同字号的上下标仍归一行）', () => {
    const items = [
      { str: 'H', x0: 0, y0: 0, x1: 8, y1: 10 },
      { str: '2', x0: 8, y0: 4, x1: 12, y1: 12 },
      { str: 'O', x0: 12, y0: 0, x1: 20, y1: 10 },
    ];
    expect(pageItemsToText(items)).toBe('H2O');
  });
});
