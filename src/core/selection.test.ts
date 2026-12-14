import { describe, expect, it } from 'vitest';
import {
  groupColumns,
  groupLines,
  readingOrder,
  rectIoU,
  sameColumn,
  selectHorizontal,
  selectVertical,
  unionRect,
  type Rect,
  type TextItemLike,
} from './selection';

/** 构造竖排列：x 为列左边界，字宽 14，行高 16，从 top 起排 count 个字 */
function column(x: number, top: number, chars: string): TextItemLike[] {
  return [...chars].map((ch, i) => ({
    str: ch,
    x0: x,
    y0: top + i * 16,
    x1: x + 14,
    y1: top + i * 16 + 14,
  }));
}

/** 三列竖排：右列「甲乙丙丁」，中列「天地玄黄」，左列「宇宙洪荒」 */
function verticalPage(): TextItemLike[] {
  return [
    ...column(700, 100, '甲乙丙丁'),
    ...column(660, 100, '天地玄黄'),
    ...column(620, 100, '宇宙洪荒'),
  ];
}

function rect(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x0, y0, x1, y1 };
}

describe('groupColumns', () => {
  it('把同一列的字符合并为一列', () => {
    const cols = groupColumns(verticalPage());
    expect(cols).toHaveLength(3);
    expect(cols[0]!.items.map((i) => i.str)).toEqual(['甲', '乙', '丙', '丁']);
  });

  it('列按 x 降序排列：最右列优先（右起阅读）', () => {
    const cols = groupColumns(verticalPage());
    expect(cols.map((c) => c.index)).toEqual([0, 1, 2]);
    expect(cols[0]!.x1).toBeGreaterThan(cols[1]!.x1);
    expect(cols[2]!.items[0]!.str).toBe('宇');
  });

  it('列内按 y 升序，输入顺序打乱也能还原', () => {
    const shuffled = [...verticalPage()].reverse();
    const cols = groupColumns(shuffled);
    expect(cols[0]!.items.map((i) => i.str)).toEqual(['甲', '乙', '丙', '丁']);
  });

  it('忽略空白文本项', () => {
    const items = [...verticalPage(), { str: '   ', x0: 500, y0: 100, x1: 514, y1: 114 }];
    expect(groupColumns(items)).toHaveLength(3);
  });

  it('sameColumn：水平重叠占较窄一方过半即同列', () => {
    const a: TextItemLike = { str: '甲', x0: 100, y0: 0, x1: 114, y1: 14 };
    const b: TextItemLike = { str: '乙', x0: 102, y0: 20, x1: 116, y1: 34 };
    const c: TextItemLike = { str: '丙', x0: 130, y0: 0, x1: 144, y1: 14 };
    expect(sameColumn(a, b)).toBe(true);
    expect(sameColumn(a, c)).toBe(false);
  });
});

describe('selectVertical', () => {
  it('拖拽覆盖单列中部只取相交字符', () => {
    const sel = selectVertical(verticalPage(), rect(695, 110, 720, 145));
    expect(sel.text).toBe('乙丙');
    expect(sel.columns).toHaveLength(1);
  });

  it('拖拽覆盖两列时文本按右列优先拼接', () => {
    const sel = selectVertical(verticalPage(), rect(655, 100, 720, 118));
    expect(sel.text).toBe('甲天');
  });

  it('拖拽三列全选得完整文本', () => {
    const sel = selectVertical(verticalPage(), rect(610, 95, 730, 175));
    expect(sel.text).toBe('甲乙丙丁天地玄黄宇宙洪荒');
    expect(sel.columns.map((c) => c.index)).toEqual([0, 1, 2]);
  });

  it('拖拽未覆盖任何列返回空结果', () => {
    const sel = selectVertical(verticalPage(), rect(100, 300, 300, 400));
    expect(sel.text).toBe('');
    expect(sel.rects).toEqual([]);
  });

  it('相邻字符合并成一段矩形，长列只留少量 rect', () => {
    const sel = selectVertical(verticalPage(), rect(610, 95, 730, 175));
    expect(sel.rects.length).toBeLessThanOrEqual(3);
    const right = sel.rects[0]!;
    expect(right.x0).toBeCloseTo(700, 5);
    expect(right.y1 - right.y0).toBeGreaterThan(40);
  });

  it('多字文本项按垂直比例切出相交部分', () => {
    const item: TextItemLike = { str: '甲乙丙丁', x0: 700, y0: 100, x1: 714, y1: 164 };
    const sel = selectVertical([item], rect(695, 130, 720, 165));
    expect(sel.text).toBe('丙丁');
  });

  it('沿列直拖（矩形只有几个像素宽）也能选中整列', () => {
    // 竖排最自然的手势：顺着列从上往下划，横向位移几乎为零
    const sel = selectVertical(verticalPage(), rect(705, 98, 709, 175));
    expect(sel.text).toBe('甲乙丙丁');
    expect(sel.columns).toHaveLength(1);
  });

  it('窄条落在两列之间时两列都不命中', () => {
    // 右侧列 x 700..714，左侧列 x 660..674：窄条在 680..684
    const sel = selectVertical(verticalPage(), rect(680, 98, 684, 175));
    expect(sel.text).toBe('');
  });

  it('hitRatio 提高后窄接触不再命中', () => {
    const page = verticalPage();
    const drag = rect(600, 100, 706, 118); // 只擦到右列 6/14
    expect(selectVertical(page, drag, { hitRatio: 0.3 }).text).toContain('甲');
    expect(selectVertical(page, drag, { hitRatio: 0.8 }).text).not.toContain('甲');
  });

  it('横向文字同样可用（列内按 y 排序仍成立）', () => {
    const row: TextItemLike[] = [
      { str: 'Line one', x0: 72, y0: 100, x1: 200, y1: 114 },
      { str: 'Line two', x0: 72, y0: 120, x1: 200, y1: 134 },
    ];
    const sel = selectVertical(row, rect(70, 95, 205, 140));
    expect(sel.text).toBe('Line oneLine two');
  });
});

describe('groupLines 行聚类', () => {
  const page: TextItemLike[] = [
    { str: 'Line one', x0: 72, y0: 100, x1: 200, y1: 114 },
    { str: 'tail', x0: 204, y0: 100, x1: 230, y1: 114 },
    { str: 'Line two', x0: 72, y0: 120, x1: 200, y1: 134 },
  ];

  it('同一 y 带的文本项归为一行，行按 y 升序、行内按 x 升序', () => {
    const lines = groupLines(page);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.items.map((it) => it.str)).toEqual(['Line one', 'tail']);
    expect(lines[1]!.items[0]!.str).toBe('Line two');
  });

  it('空串文本项不参与聚类', () => {
    const lines = groupLines([...page, { str: '  ', x0: 0, y0: 100, x1: 4, y1: 114 }]);
    expect(lines[0]!.items).toHaveLength(2);
  });
});

describe('selectHorizontal 横向选择', () => {
  /** 一行 11pt 文字：24 个字符，字宽 6，行高 12，从 (72,100) 起 */
  function line(y: number, text: string): TextItemLike {
    return { str: text, x0: 72, y0: y, x1: 72 + text.length * 6, y1: y + 12 };
  }

  it('只取字符中心落在拖拽矩形内的部分，不会扩到行尾', () => {
    // 用等宽的字（无 i/l 这类窄字母），字宽才真的是 6
    const items = [line(100, 'abcdefghkmnopqrstuvwxyz')];
    // 覆盖前 4 个字符（x 72..96），第 5 个字符中心 99 在矩形外
    const sel = selectHorizontal(items, rect(72, 100, 96, 112));
    expect(sel.text).toBe('abcd');
    expect(sel.rects).toHaveLength(1);
    expect(sel.rects[0]!.x1).toBeCloseTo(96, 5);
  });

  it('字符中心落在拖拽边界外不到四分之一字宽时仍选中（D-121 边界容差）', () => {
    // 实测竖排页向左拖一列整列落空，差值只有 0.065pt：字形与应用字框错开约 0.22em
    const items = [line(100, 'abcdefghkmnopqrstuvwxyz')];
    // 第 5 个字符中心在 99，拖拽右边界 98.9
    const sel = selectHorizontal(items, rect(72, 100, 98.9, 112));
    expect(sel.text).toBe('abcde');
  });

  it('容差不会把相邻的字一并选进来', () => {
    const items = [line(100, 'abcdefghkmnopqrstuvwxyz')];
    // 第 6 个字符中心 105 距边界 96 有 9pt，远大于 1.5pt 的容差
    const sel = selectHorizontal(items, rect(72, 100, 96, 112));
    expect(sel.text).toBe('abcd');
  });

  it('中英混排按字种宽度切分：汉字占一整格，字母占半格', () => {
    // '甲a甲a'：宽度 40 → 汉字各 13.3、字母各 6.7（并非 10/10/10/10）
    const items: TextItemLike[] = [{ str: '甲a甲a', x0: 72, y0: 100, x1: 112, y1: 112 }];
    const onlyFirst = selectHorizontal(items, rect(72, 98, 79, 114));
    expect(onlyFirst.text).toBe('甲');
    const firstTwo = selectHorizontal(items, rect(72, 98, 89, 114));
    expect(firstTwo.text).toBe('甲a');
  });

  it('PDF 抽出的「字间空格」不会进选区文本（汉字之间不补空格）', () => {
    const items: TextItemLike[] = [
      { str: '学', x0: 72, y0: 100, x1: 85, y1: 112 },
      { str: '科', x0: 88, y0: 100, x1: 101, y1: 112 },
      { str: '门', x0: 104, y0: 100, x1: 117, y1: 112 },
    ];
    expect(selectHorizontal(items, rect(70, 98, 120, 114)).text).toBe('学科门');
  });

  it('矩形落在行间空隙时不选中上一行，只取实际擦到的行', () => {
    const items = [line(100, 'abcdef'), line(120, 'ghijkl')];
    // 第 1 行占 y 100..112，矩形从 114 起：完全不与第 1 行相交
    const sel = selectHorizontal(items, rect(72, 114, 96, 132));
    expect(sel.text).toBe('ghij');
  });

  it('纯水平拖拽（垂直零位移）也能选中该行', () => {
    const items = [line(100, 'abcdef'), line(120, 'ghijkl')];
    // y0 === y1：落在线中间的拖拽线
    const sel = selectHorizontal(items, rect(72, 106, 96, 106));
    expect(sel.text).toBe('abcd');
  });

  it('窄带（只覆盖行内一小条）仍能选中该行', () => {
    const items = [line(100, 'abcdef')];
    const sel = selectHorizontal(items, rect(72, 106, 96, 109));
    expect(sel.text).toBe('abcd');
  });

  it('跨行选择按行序拼接，行间不插分隔符', () => {
    const items = [line(100, 'abc'), line(120, 'def')];
    const sel = selectHorizontal(items, rect(72, 98, 90, 134));
    expect(sel.text).toBe('abcdef');
    expect(sel.lines).toHaveLength(2);
  });

  it('同一行内相邻文本项合并成一个高亮矩形', () => {
    const items: TextItemLike[] = [
      { str: 'ab', x0: 72, y0: 100, x1: 84, y1: 112 },
      { str: 'cd', x0: 84.5, y0: 100, x1: 96.5, y1: 112 },
    ];
    const sel = selectHorizontal(items, rect(70, 98, 100, 114));
    expect(sel.text).toBe('abcd');
    expect(sel.rects).toHaveLength(1);
  });

  it('行内跨词空隙大于 0.25 字高时补空格（西文分项排版）', () => {
    const items: TextItemLike[] = [
      { str: 'word', x0: 72, y0: 100, x1: 96, y1: 112 },
      { str: 'next', x0: 101, y0: 100, x1: 125, y1: 112 },
    ];
    expect(selectHorizontal(items, rect(70, 98, 130, 114)).text).toBe('word next');
  });

  it('行内紧邻的日/中文文本项不补空格', () => {
    const items: TextItemLike[] = [
      { str: '道可', x0: 72, y0: 100, x1: 96, y1: 112 },
      { str: '道也', x0: 96, y0: 100, x1: 120, y1: 112 },
    ];
    expect(selectHorizontal(items, rect(70, 98, 125, 114)).text).toBe('道可道也');
  });

  it('拖拽矩形未命中任何文字时返回空', () => {
    const sel = selectHorizontal([line(100, 'abc')], rect(300, 300, 400, 400));
    expect(sel.text).toBe('');
    expect(sel.rects).toHaveLength(0);
  });
});

describe('geometry helpers', () => {
  it('unionRect 合并多矩形，空数组返回 null', () => {
    expect(unionRect([rect(1, 2, 3, 4), rect(0, 5, 2, 6)])).toEqual({ x0: 0, y0: 2, x1: 3, y1: 6 });
    expect(unionRect([])).toBeNull();
  });

  it('rectIoU：完全相同为 1，不相交为 0', () => {
    expect(rectIoU(rect(0, 0, 10, 10), rect(0, 0, 10, 10))).toBe(1);
    expect(rectIoU(rect(0, 0, 10, 10), rect(20, 20, 30, 30))).toBe(0);
    expect(rectIoU(rect(0, 0, 10, 10), rect(5, 0, 15, 10))).toBeCloseTo(1 / 3, 5);
  });
});

describe('阅读顺序 readingOrder（P2-5）', () => {
  const cell = (ch: string, x0: number, y0: number): TextItemLike => ({ str: ch, x0, y0, x1: x0 + 20, y1: y0 + 20 });

  it('横排：自上而下、行内自左向右，不管传入顺序', () => {
    const items = [
      { str: '乙', x0: 40, y0: 0, x1: 60, y1: 20 },
      { str: '丙', x0: 0, y0: 30, x1: 20, y1: 50 },
      { str: '甲', x0: 0, y0: 0, x1: 20, y1: 20 },
    ];
    expect(readingOrder(items, false).map((i) => i.str).join('')).toBe('甲乙丙');
  });

  it('竖排：右起、列内自上而下', () => {
    const items = [cell('丁', 60, 0), cell('甲', 100, 0), cell('戊', 60, 20), cell('乙', 100, 20)];
    expect(readingOrder(items, true).map((i) => i.str).join('')).toBe('甲乙丁戊');
  });

  it('空白项被丢掉（它们本来也不进索引），其余一项不丢', () => {
    const items = [cell('甲', 0, 0), { str: '  ', x0: 0, y0: 30, x1: 20, y1: 50 }, cell('乙', 0, 60)];
    expect(readingOrder(items, false).map((i) => i.str).join('')).toBe('甲乙');
  });

  it('一项或空数组直接原样返回', () => {
    const one = [cell('甲', 0, 0)];
    expect(readingOrder(one, true)).toEqual(one);
    expect(readingOrder([], true)).toEqual([]);
  });
});
