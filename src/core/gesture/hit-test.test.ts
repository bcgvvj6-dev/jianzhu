import { describe, expect, it } from 'vitest';
import {
  boxFromPoints,
  hitAny,
  hitGlyph,
  isUsableBox,
  normalizedToScreen,
  screenToNormalized,
  type GlyphBox,
} from './hit-test';
import { cursorFor, toolWithModifiers, TOOLS } from './tools';

const page = { left: 100, top: 50, width: 400, height: 800 };

describe('屏幕坐标 ↔ 归一化坐标', () => {
  it('页面左上角是 (0,0)，右下角是 (1,1)', () => {
    expect(screenToNormalized(100, 50, page)).toEqual({ x: 0, y: 0 });
    expect(screenToNormalized(500, 850, page)).toEqual({ x: 1, y: 1 });
    expect(screenToNormalized(300, 450, page)).toEqual({ x: 0.5, y: 0.5 });
  });

  it('页面尺寸退化时返回 null（还没布局完）', () => {
    expect(screenToNormalized(100, 100, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });

  it('归一化坐标能换回屏幕坐标', () => {
    expect(normalizedToScreen({ x: 0.25, y: 0.5 }, page)).toEqual({ x: 200, y: 450 });
  });

  it('缩放不影响归一化结果：同样相对位置，页面放大一倍仍是同一个点', () => {
    const small = { left: 0, top: 0, width: 400, height: 800 };
    const big = { left: 0, top: 0, width: 800, height: 1600 };
    expect(screenToNormalized(200, 400, big)).toEqual(screenToNormalized(100, 200, small));
  });
});

describe('字形命中', () => {
  const boxes: GlyphBox[] = [
    { id: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
    // 夹注小字压在大字框上：应当命中面积更小的这个
    { id: 'note', x: 0.12, y: 0.12, w: 0.04, h: 0.03 },
  ];

  it('命中返回最近的（面积最小的）字形', () => {
    expect(hitGlyph({ x: 0.13, y: 0.13 }, boxes)).toBe('note');
  });

  it('命中大框空白处返回大框', () => {
    expect(hitGlyph({ x: 0.28, y: 0.18 }, boxes)).toBe('a');
  });

  it('框外返回 null', () => {
    expect(hitGlyph({ x: 0.9, y: 0.9 }, boxes)).toBeNull();
    expect(hitAny({ x: 0.9, y: 0.9 }, boxes)).toBe(false);
  });

  it('边界点算命中（闭区间）', () => {
    expect(hitGlyph({ x: 0.12, y: 0.12 }, boxes)).toBe('note');
    expect(hitGlyph({ x: 0.3, y: 0.2 }, boxes)).toBe('a');
  });
});

describe('拖框', () => {
  it('反向拖拽也能得到正的宽高', () => {
    expect(boxFromPoints({ x: 0.5, y: 0.6 }, { x: 0.2, y: 0.1 })).toEqual({ x: 0.2, y: 0.1, w: 0.3, h: 0.5 });
  });

  it('手抖点一下建出的极小框不算数', () => {
    expect(isUsableBox({ x: 0.5, y: 0.5, w: 0.001, h: 0.05 })).toBe(false);
    expect(isUsableBox({ x: 0.5, y: 0.5, w: 0.02, h: 0.02 })).toBe(true);
  });
});

describe('工具与光标', () => {
  it('手型：空白是 grab，字上是 text，拖动中是 grabbing', () => {
    expect(cursorFor('hand', false, false)).toBe('grab');
    expect(cursorFor('hand', true, false)).toBe('text');
    expect(cursorFor('hand', false, true)).toBe('grabbing');
  });

  it('框选与选中各有固定光标', () => {
    expect(cursorFor('box', true, false)).toBe('crosshair');
    expect(cursorFor('select', false, false)).toBe('text');
  });

  it('按住 Shift 临时切框选', () => {
    expect(toolWithModifiers('hand', true)).toBe('box');
    expect(toolWithModifiers('hand', false)).toBe('hand');
    expect(TOOLS.hand.label).toBe('手型');
  });
});
