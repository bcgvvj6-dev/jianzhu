import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GESTURE_CONFIG,
  initialGesture,
  reduce,
  type GestureEvent,
  type GestureResult,
  type PointerSample,
} from './machine';

function pointer(id: number, x: number, y: number, time: number, kind: PointerSample['kind'] = 'touch'): PointerSample {
  return { id, x, y, kind, time };
}

/** 依次喂事件，返回最后一步的状态与全部效果 */
function run(events: GestureEvent[]): { result: GestureResult; effects: GestureResult['effects'] } {
  let state = initialGesture();
  const effects: GestureResult['effects'] = [];
  let last: GestureResult = { state, effects: [] };
  for (const event of events) {
    last = reduce(state, event);
    state = last.state;
    effects.push(...last.effects);
  }
  return { result: last, effects };
}

describe('输入状态机：鼠标', () => {
  it('命中文字时按下即选中，拖动只发 select 不发 pan', () => {
    const { result, effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0, 'mouse'), hitText: true, tool: 'hand' },
      { type: 'move', pointer: pointer(1, 110, 100, 16, 'mouse') },
      { type: 'move', pointer: pointer(1, 130, 120, 32, 'mouse') },
    ]);
    expect(result.state.phase).toBe('selecting');
    expect(effects.filter((e) => e.type === 'pan')).toHaveLength(0);
    expect(effects.filter((e) => e.type === 'select')).toHaveLength(2);
  });

  it('空白处拖动是平移；位移在 4px 以内不算拖动', () => {
    const { effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0, 'mouse'), hitText: false },
      { type: 'move', pointer: pointer(1, 103, 102, 10, 'mouse') },
    ]);
    expect(effects).toHaveLength(0);

    const moved = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0, 'mouse'), hitText: false },
      { type: 'move', pointer: pointer(1, 120, 100, 16, 'mouse') },
      { type: 'move', pointer: pointer(1, 130, 100, 32, 'mouse') },
    ]);
    const pans = moved.effects.filter((e) => e.type === 'pan');
    // 第一段是「从起点到当前」的补偿位移，第二段是逐帧增量
    expect(pans).toEqual([
      { type: 'pan', dx: 20, dy: 0 },
      { type: 'pan', dx: 10, dy: 0 },
    ]);
  });

  it('鼠标不触发长按（有 hover 预判，按下即选）', () => {
    const { effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0, 'mouse'), hitText: true },
      { type: 'tick', time: 900 },
    ]);
    expect(effects.filter((e) => e.type === 'longpress')).toHaveLength(0);
  });
});

describe('输入状态机：触摸', () => {
  it('静止超过 500ms 触发长按选中', () => {
    const early = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'tick', time: DEFAULT_GESTURE_CONFIG.longPressMs - 1 },
    ]);
    expect(early.effects.filter((e) => e.type === 'longpress')).toHaveLength(0);

    const fired = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'tick', time: DEFAULT_GESTURE_CONFIG.longPressMs },
    ]);
    expect(fired.effects).toContainEqual({ type: 'longpress', point: { x: 100, y: 100 } });
    expect(fired.result.state.phase).toBe('selecting');
  });

  it('挪出 10px 容差后不再算长按', () => {
    const { effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'move', pointer: pointer(1, 100, 120, 100) },
      { type: 'tick', time: 800 },
    ]);
    expect(effects.filter((e) => e.type === 'longpress')).toHaveLength(0);
  });

  it('单指拖动仍是平移（手指没有 hover，一碰先保证平移）', () => {
    const { result, effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'move', pointer: pointer(1, 100, 140, 60) },
    ]);
    expect(result.state.phase).toBe('panning');
    expect(effects).toContainEqual({ type: 'pan', dx: 0, dy: 40 });
  });
});

describe('输入状态机：缩放与优先级', () => {
  it('第二根手指落下立即进入缩放，取消进行中的平移', () => {
    const { result } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'move', pointer: pointer(1, 100, 160, 50) },
      { type: 'down', pointer: pointer(2, 200, 160, 60) },
    ]);
    expect(result.state.phase).toBe('pinching');
    expect(result.state.pinch?.distance).toBe(100);
  });

  it('指距翻倍时 scale 为 2，中心跟着两指中点走', () => {
    const { effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'down', pointer: pointer(2, 200, 100, 10) },
      { type: 'move', pointer: pointer(2, 300, 100, 40) },
    ]);
    const pinch = effects.find((e) => e.type === 'pinch');
    expect(pinch).toEqual({ type: 'pinch', scale: 2, center: { x: 200, y: 100 } });
  });

  it('抬起一根手指结束缩放并发出 pinch-end', () => {
    const { result, effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'down', pointer: pointer(2, 200, 100, 10) },
      { type: 'up', pointer: pointer(2, 200, 100, 40) },
    ]);
    expect(result.state.phase).toBe('idle');
    expect(effects).toContainEqual({ type: 'pinch-end' });
  });

  it('选中中落第二根手指也会转缩放（优先级 pinching > selecting）', () => {
    const { result } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0, 'mouse'), hitText: true },
      { type: 'move', pointer: pointer(1, 140, 100, 20, 'mouse') },
      { type: 'down', pointer: pointer(2, 200, 100, 30, 'touch') },
    ]);
    expect(result.state.phase).toBe('pinching');
  });
});

describe('输入状态机：点击与双击', () => {
  it('两次点击间隔在 300ms 内算双击，第三次重新计数', () => {
    const double = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'up', pointer: pointer(1, 100, 100, 50) },
      { type: 'down', pointer: pointer(1, 102, 101, 150) },
      { type: 'up', pointer: pointer(1, 102, 101, 200) },
    ]);
    expect(double.effects.filter((e) => e.type === 'tap').map((e) => e.type === 'tap' && e.count)).toEqual([1, 2]);

    const slow = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'up', pointer: pointer(1, 100, 100, 50) },
      { type: 'down', pointer: pointer(1, 100, 100, 500) },
      { type: 'up', pointer: pointer(1, 100, 100, 550) },
    ]);
    expect(slow.effects.filter((e) => e.type === 'tap').map((e) => e.type === 'tap' && e.count)).toEqual([1, 1]);
  });

  it('拖动之后抬手不产生 tap', () => {
    const { effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'move', pointer: pointer(1, 100, 150, 50) },
      { type: 'up', pointer: pointer(1, 100, 150, 120) },
    ]);
    expect(effects.filter((e) => e.type === 'tap')).toHaveLength(0);
  });

  it('cancel 回到空闲，并把进行中的缩放收尾', () => {
    const { result, effects } = run([
      { type: 'down', pointer: pointer(1, 100, 100, 0) },
      { type: 'down', pointer: pointer(2, 200, 100, 10) },
      { type: 'cancel', id: 2 },
    ]);
    expect(result.state.phase).toBe('idle');
    expect(effects).toContainEqual({ type: 'pinch-end' });
  });
});
