import { describe, expect, it } from 'vitest';
import {
  advanceWheelBurst,
  anchoredScroll,
  clampZoom,
  distance,
  EMPTY_WHEEL_BURST,
  fontStep,
  limitGestureZoom,
  midpoint,
  nextTapZoom,
  normalizeWheelDelta,
  pinchZoom,
  stepZoom,
  wheelGain,
  wheelStep,
  wheelZoom,
  WHEEL_GAIN_MOUSE,
  WHEEL_GAIN_TRACKPAD,
  WHEEL_STEP_TRACKPAD,
} from './zoom';

describe('缩放夹取', () => {
  it('把越界的值拉回 0.5×–8×（对应 50%–400%）', () => {
    expect(clampZoom(10, 0.5, 8)).toBe(8);
    expect(clampZoom(0.1, 0.5, 8)).toBe(0.5);
    expect(clampZoom(2, 0.5, 8)).toBe(2);
  });

  it('NaN / Infinity 不会把缩放弄坏', () => {
    expect(clampZoom(Number.NaN, 0.5, 8)).toBe(0.5);
    expect(clampZoom(Number.POSITIVE_INFINITY, 0.5, 8)).toBe(8);
  });

  it('双指比例乘上去再夹取', () => {
    expect(pinchZoom(1, 2, 0.5, 8)).toBe(2);
    expect(pinchZoom(4, 3, 0.5, 8)).toBe(8);
    expect(pinchZoom(1, 0.1, 0.5, 8)).toBe(0.5);
  });

  it('非法比例按原缩放返回', () => {
    expect(pinchZoom(2, 0, 0.5, 8)).toBe(2);
    expect(pinchZoom(2, Number.NaN, 0.5, 8)).toBe(2);
  });
});

describe('以焦点为锚的滚动补偿', () => {
  it('焦点下的内容在放大后仍在焦点下', () => {
    // 视口焦点在 100，内容点 = (200 + 100) = 300（相对内容原点）
    const before = 200;
    const focal = 100;
    const after = anchoredScroll(before, focal, 1, 2);
    // 缩放后 scroll 应该是 2×300 − 100 = 500，此时 500 + 100 = 600 = 300 × 2
    expect(after).toBe(500);
    expect((after + focal) / 2).toBe(before + focal);
  });

  it('缩小回原比例时回到原位', () => {
    expect(anchoredScroll(500, 100, 2, 1)).toBe(200);
  });

  it('结果不会为负', () => {
    expect(anchoredScroll(0, 100, 1, 0.5)).toBe(0);
  });

  it('比例非法时原样返回', () => {
    expect(anchoredScroll(120, 50, 0, 2)).toBe(120);
  });
});

describe('双击档位', () => {
  it('适宽时双击放大到 2×，已放大时双击回适宽', () => {
    expect(nextTapZoom(100)).toBe(200);
    expect(nextTapZoom(200)).toBe(100);
    expect(nextTapZoom(120)).toBe(200);
    expect(nextTapZoom(160)).toBe(100);
  });
});

describe('几何小工具', () => {
  it('中点是两指的几何中点', () => {
    expect(midpoint({ x: 0, y: 0 }, { x: 10, y: 20 })).toEqual({ x: 5, y: 10 });
  });

  it('距离是欧氏距离', () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
});

describe('wheelGain：触控板与鼠标滚轮的区分（B-094）', () => {
  it('极小的 deltaY 一定是触控板，哪怕间隔很久', () => {
    expect(wheelGain(-2, Number.POSITIVE_INFINITY)).toBe(WHEEL_GAIN_TRACKPAD);
    expect(wheelGain(8, 500)).toBe(WHEEL_GAIN_TRACKPAD);
  });

  it('鼠标滚轮一格（100）用鼠标增益', () => {
    expect(wheelGain(-100, 800)).toBe(WHEEL_GAIN_MOUSE);
    expect(wheelGain(120, 300)).toBe(WHEEL_GAIN_MOUSE);
  });

  it('中等 delta 但高频连发，也算触控板', () => {
    expect(wheelGain(-30, 16)).toBe(WHEEL_GAIN_TRACKPAD);
    expect(wheelGain(-30, 400)).toBe(WHEEL_GAIN_MOUSE);
  });

  it('非有限数退回鼠标增益，不产生 NaN 缩放', () => {
    expect(wheelGain(Number.NaN, 16)).toBe(WHEEL_GAIN_MOUSE);
  });
});

describe('wheelZoom：指数映射与夹取', () => {
  it('20 帧 deltaY -2 在触控板增益下明显放大（旧手感只有 13%）', () => {
    let zoom = 100;
    for (let i = 0; i < 20; i += 1) zoom = wheelZoom(zoom, -2, WHEEL_GAIN_TRACKPAD, 50, 400);
    expect(zoom).toBeGreaterThan(135);
    expect(zoom).toBeLessThan(160);
  });

  it('鼠标一格约 +15%（浏览器 Ctrl+滚轮的量级），不再一翻 37%', () => {
    const next = wheelZoom(100, -100, WHEEL_GAIN_MOUSE, 50, 400);
    expect(next).toBeGreaterThan(110);
    expect(next).toBeLessThan(120);
  });

  it('方向对称：放大与缩小互为反操作', () => {
    const up = wheelZoom(100, -40, WHEEL_GAIN_TRACKPAD, 50, 400);
    const back = wheelZoom(up, 40, WHEEL_GAIN_TRACKPAD, 50, 400);
    expect(back).toBeCloseTo(100, 5);
  });

  it('夹在 min / max 之间', () => {
    expect(wheelZoom(395, -400, WHEEL_GAIN_TRACKPAD, 50, 400)).toBe(400);
    expect(wheelZoom(55, 400, WHEEL_GAIN_TRACKPAD, 50, 400)).toBe(50);
  });
});

describe('limitGestureZoom：一次手势最多 5 倍', () => {
  it('超出上限就压到 5 倍', () => {
    expect(limitGestureZoom(100, 900)).toBe(500);
  });

  it('缩过头压到 1/5', () => {
    expect(limitGestureZoom(100, 3)).toBe(20);
  });

  it('范围内原样返回', () => {
    expect(limitGestureZoom(100, 180)).toBe(180);
  });

  it('基线非法时不限幅（避免除以 0）', () => {
    expect(limitGestureZoom(0, 42)).toBe(42);
  });
});


describe('normalizeWheelDelta：行 / 页 折成像素', () => {
  it('deltaMode=0 原样返回', () => {
    expect(normalizeWheelDelta(-2, 0)).toBe(-2);
  });

  it('deltaMode=1（行）按 16px 折', () => {
    expect(normalizeWheelDelta(-3, 1)).toBe(-48);
  });

  it('deltaMode=2（页）按 400px 折', () => {
    expect(normalizeWheelDelta(1, 2)).toBe(400);
  });

  it('非有限数当 0，不让 NaN 传导进缩放', () => {
    expect(normalizeWheelDelta(Number.NaN, 0)).toBe(0);
  });
});

describe('wheelStep：触控板按帧步进，不看 deltaY 幅度（D-117）', () => {
  it('20 帧 deltaY -2：约 1.43 倍', () => {
    let zoom = 100;
    for (let i = 0; i < 20; i += 1) zoom = wheelStep(zoom, -2, 0, 16, 50, 400).zoom;
    expect(zoom).toBeGreaterThan(138);
    expect(zoom).toBeLessThan(148);
  });

  it('同一串里 deltaY 忽大忽小，结果与匀速几乎一致（旧实现会「一帧到底」）', () => {
    let steady = 100;
    let jumpy = 100;
    const pattern = [1, 90, 3, 120, 2, 80, 1, 60];
    for (let i = 0; i < 16; i += 1) {
      steady = wheelStep(steady, -3, 0, 16, 50, 400).zoom;
      jumpy = wheelStep(jumpy, -pattern[i % pattern.length], 0, 16, 50, 400).zoom;
    }
    expect(Math.abs(steady - jumpy)).toBeLessThan(2);
  });

  it('鼠标一格（-100，间隔久）约 +15%', () => {
    const { gain, zoom } = wheelStep(100, -100, 0, 900, 50, 400);
    expect(gain).toBe(WHEEL_GAIN_MOUSE);
    expect(zoom).toBeGreaterThan(110);
    expect(zoom).toBeLessThan(120);
  });

  it('鼠标单帧超大增量被 1.3 倍封顶', () => {
    expect(wheelStep(100, -900, 0, 900, 50, 400).zoom).toBeCloseTo(130, 5);
    expect(wheelStep(100, 900, 0, 900, 50, 400).zoom).toBeCloseTo(100 / 1.3, 5);
  });

  it('方向对称：同一串正向再反向回到原点附近', () => {
    let zoom = 100;
    for (let i = 0; i < 10; i += 1) zoom = wheelStep(zoom, -2, 0, 16, 50, 400).zoom;
    for (let i = 0; i < 10; i += 1) zoom = wheelStep(zoom, 2, 0, 16, 50, 400).zoom;
    expect(zoom).toBeCloseTo(100, 5);
  });

  it('deltaY 为 0 时原地不动，不消耗手势', () => {
    expect(wheelStep(137, 0, 0, 16, 50, 400).zoom).toBe(137);
  });

  it('触控板帧步进常量与实现一致（改常量时这条会提醒同步文档）', () => {
    const { zoom } = wheelStep(100, -5, 0, 16, 50, 400);
    expect(zoom).toBeCloseTo(100 * WHEEL_STEP_TRACKPAD, 5);
  });
});

describe('fontStep：字号浮点累积（DOCX）', () => {
  it('20 帧从 18 磅到 26 磅左右（旧实现取整会卡在 18）', () => {
    let size = 18;
    for (let i = 0; i < 20; i += 1) size = fontStep(size, -2, 0, 16, 12, 48).size;
    expect(size).toBeGreaterThan(24);
    expect(size).toBeLessThan(28);
  });

  it('鼠标一格最多 +15%（18 → 20.7），不会一下跳到 25', () => {
    const { size } = fontStep(18, -100, 0, 900, 12, 48);
    expect(size).toBeGreaterThan(20);
    expect(size).toBeLessThan(21);
  });

  it('极小的 deltaY 也能累积起来（18 → 18.x，不是原地不动）', () => {
    let size = 18;
    for (let i = 0; i < 20; i += 1) size = fontStep(size, -0.5, 0, 16, 12, 48).size;
    expect(size).toBeGreaterThan(18.5);
  });

  it('夹在 12～48 磅之间', () => {
    let up = 47;
    let down = 13;
    for (let i = 0; i < 40; i += 1) {
      up = fontStep(up, -60, 0, 900, 12, 48).size;
      down = fontStep(down, 60, 0, 900, 12, 48).size;
    }
    expect(up).toBe(48);
    expect(down).toBe(12);
  });
});

describe('＋ / − 的乘法步进（P1-5）', () => {
  it('每格 ×1.1 并取整：100 → 110 → 121 → 133', () => {
    let v = 100;
    const seen: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      v = stepZoom(v, 1, 50, 400);
      seen.push(v);
    }
    expect(seen).toEqual([110, 121, 133]);
  });

  it('相对幅度在两端一致：50% 与 300% 各走一格，比例都接近 1.1', () => {
    const low = stepZoom(50, 1, 50, 400) / 50;
    const high = stepZoom(300, 1, 50, 400) / 300;
    expect(low).toBeGreaterThan(1.05);
    expect(high).toBeGreaterThan(1.05);
    expect(Math.abs(low - high)).toBeLessThan(0.06);
  });

  it('减一格是除回去，来回一趟不漂（100 → 110 → 100）', () => {
    expect(stepZoom(stepZoom(100, 1, 50, 400), -1, 50, 400)).toBe(100);
  });

  it('小值处也至少动 1，不会原地不动', () => {
    // 12 磅 × 1.1 = 13.2 → 13；1 附近若取整回原值则必须强制 ±1
    expect(stepZoom(12, 1, 12, 48)).toBe(13);
    expect(stepZoom(12, 1, 12, 48)).toBeGreaterThan(12);
  });

  it('夹在上下限内，越界方向不再变化', () => {
    expect(stepZoom(400, 1, 50, 400)).toBe(400);
    expect(stepZoom(50, -1, 50, 400)).toBe(50);
  });
});

describe('一次 wheel 串的设备记忆（D-134）', () => {
  it('一帧细粒度就认定是触控板', () => {
    const next = advanceWheelBurst(EMPTY_WHEEL_BURST, 4, Number.POSITIVE_INFINITY);
    expect(next.trackpad).toBe(true);
  });

  it('两帧高频（≤60ms）认定是触控板，哪怕幅度很大', () => {
    const first = advanceWheelBurst(EMPTY_WHEEL_BURST, 120, 16);
    expect(first.trackpad).toBe(false);
    const second = advanceWheelBurst(first, 150, 16);
    expect(second.trackpad).toBe(true);
  });

  it('认定之后整串锁定：中间掉一帧（间隔 168ms）也不翻回鼠标', () => {
    let burst = advanceWheelBurst(EMPTY_WHEEL_BURST, 8, 16);
    burst = advanceWheelBurst(burst, 9, 16);
    expect(burst.trackpad).toBe(true);
    const dropped = advanceWheelBurst(burst, 140, 168);
    expect(dropped.trackpad).toBe(true);
    expect(dropped.dense).toBe(burst.dense);
  });

  it('单帧大 delta 的孤立事件（鼠标滚一格）不认定触控板', () => {
    const next = advanceWheelBurst(EMPTY_WHEEL_BURST, 100, 900);
    expect(next.trackpad).toBe(false);
  });

  it('forceTrackpad 让掉帧的大 delta 帧仍按每帧 1.8% 步进，不再一帧冲到底', () => {
    const mouse = wheelStep(100, -140, 0, 168, 50, 400).zoom;
    const pad = wheelStep(100, -140, 0, 168, 50, 400, true).zoom;
    expect(mouse / 100).toBeGreaterThan(1.15);
    expect(pad / 100).toBeCloseTo(WHEEL_STEP_TRACKPAD, 5);
    const size = fontStep(18, -140, 0, 168, 12, 48, true).size;
    expect(size / 18).toBeCloseTo(WHEEL_STEP_TRACKPAD, 5);
  });
});
