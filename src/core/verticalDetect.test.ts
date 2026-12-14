import { describe, expect, it } from 'vitest';
import { detectVertical, probeVertical, resolveVertical, selectForMode } from './verticalDetect';
import type { TextItemLike } from './selection';

/** 竖排列：x 为列左边界，字宽 14、行高 16，自 top 起排 chars */
function column(x: number, top: number, chars: string): TextItemLike[] {
  return [...chars].map((ch, i) => ({
    str: ch,
    x0: x,
    y0: top + i * 16,
    x1: x + 14,
    y1: top + i * 16 + 14,
  }));
}

/** 三列竖排：右列「甲乙丙丁戊己」，中列「天地玄黄宇宙」，左列「洪荒日月盈昃」 */
function verticalPage(): TextItemLike[] {
  return [
    ...column(700, 100, '甲乙丙丁戊己'),
    ...column(660, 100, '天地玄黄宇宙'),
    ...column(620, 100, '洪荒日月盈昃'),
  ];
}

/** 横排：每行一个文本项（宽远大于高），共 lines 行 */
function horizontalPage(lines = 6): TextItemLike[] {
  return Array.from({ length: lines }, (_, i) => ({
    str: `第${i + 1}行文字内容`,
    x0: 60,
    y0: 100 + i * 30,
    x1: 460,
    y1: 100 + i * 30 + 16,
  }));
}

/** 横排双栏：左右两栏，每栏每行一项 */
function twoColumnHorizontal(): TextItemLike[] {
  const left = Array.from({ length: 6 }, (_, i) => ({
    str: '左栏一行文字',
    x0: 60,
    y0: 100 + i * 30,
    x1: 260,
    y1: 100 + i * 30 + 16,
  }));
  const right = Array.from({ length: 6 }, (_, i) => ({
    str: '右栏一行文字',
    x0: 300,
    y0: 100 + i * 30,
    x1: 500,
    y1: 100 + i * 30 + 16,
  }));
  return [...left, ...right];
}

describe('detectVertical', () => {
  it('多列竖排页判为竖排', () => {
    const probe = probeVertical(verticalPage());
    expect(probe.vertical).toBe(true);
    expect(probe.columns).toBe(3);
    expect(probe.ratio).toBeGreaterThanOrEqual(4);
    expect(probe.tallShare).toBe(1);
    expect(detectVertical(verticalPage())).toBe(true);
  });

  it('横排页（每行一项）判为横排', () => {
    const probe = probeVertical(horizontalPage());
    expect(probe.vertical).toBe(false);
    expect(probe.tallShare).toBe(0);
  });

  it('横排双栏版面不会被误判成竖排', () => {
    expect(detectVertical(twoColumnHorizontal())).toBe(false);
  });

  it('居中单栏（只有一个正文列）不判竖排', () => {
    const single = [
      ...column(300, 100, '甲乙丙丁戊己庚辛壬癸'),
      { str: '标题', x0: 250, y0: 40, x1: 350, y1: 60 },
    ];
    expect(probeVertical(single).columns).toBe(1);
    expect(detectVertical(single)).toBe(false);
  });

  it('文本项太少时保守判横排', () => {
    expect(detectVertical(column(700, 100, '甲乙丙'))).toBe(false);
    expect(probeVertical([]).vertical).toBe(false);
  });

  it('空白与零面积项不参与判定', () => {
    const items = [
      ...verticalPage(),
      { str: '   ', x0: 10, y0: 10, x1: 20, y1: 20 },
      { str: '零宽', x0: 30, y0: 30, x1: 30, y1: 40 },
    ];
    expect(probeVertical(items).items).toBe(18);
  });

  it('同一份文本项重复判定走缓存，结果一致', () => {
    const items = verticalPage();
    expect(probeVertical(items)).toBe(probeVertical(items));
  });
});

describe('resolveVertical', () => {
  it('on / off 永远照办，不看几何', () => {
    expect(resolveVertical('on', horizontalPage())).toBe(true);
    expect(resolveVertical('off', verticalPage())).toBe(false);
  });

  it('auto 才看几何', () => {
    expect(resolveVertical('auto', verticalPage())).toBe(true);
    expect(resolveVertical('auto', horizontalPage())).toBe(false);
  });
});

describe('selectForMode', () => {
  it('auto 下的竖排页走竖向选择（按列、右起）', () => {
    const picked = selectForMode(verticalPage(), { x0: 0, y0: 0, x1: 800, y1: 400 }, 'auto');
    expect('columns' in picked).toBe(true);
    expect(picked.text).toBe('甲乙丙丁戊己天地玄黄宇宙洪荒日月盈昃');
  });

  it('auto 下的横排页走横向选择（按行、自上而下）', () => {
    const picked = selectForMode(horizontalPage(), { x0: 0, y0: 0, x1: 600, y1: 400 }, 'auto');
    expect('lines' in picked).toBe(true);
    expect(picked.text.startsWith('第1行')).toBe(true);
  });

  it('用户明确指定时覆盖判定', () => {
    const forced = selectForMode(verticalPage(), { x0: 0, y0: 0, x1: 800, y1: 400 }, 'off');
    expect('lines' in forced).toBe(true);
  });
});
