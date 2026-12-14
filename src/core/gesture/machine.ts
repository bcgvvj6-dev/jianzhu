/**
 * 输入状态机（方案 §7.3）。
 *
 * 纯函数 reducer：吃「指针事件」，吐「手势意图」。所有阈值都在配置里，所有转移
 * 都可单测——手势的优先级与阈值是体验事故的高发区（想平移却建了个框、
 * 双指缩放时页面还在跟着滑），靠手动点测必然漏。
 *
 * 优先级：pinching > selecting > panning（方案 §7.5 第 4 条）。第二根手指一落下，
 * 立即取消进行中的平移与选区。
 *
 * 与渲染层的边界：本模块不知道页面、缩放、坐标变换，只认 clientX/clientY。
 * 把屏幕坐标换成页面归一化坐标是 hit-test.ts 的事，缩放是 zoom.ts 的事。
 */

import { distance, midpoint, type Point } from './zoom';
import type { ToolId } from './tools';

export type InputKind = 'mouse' | 'touch' | 'pen';

export interface PointerSample {
  /** PointerEvent.pointerId（触摸时为 touch.identifier 的映射） */
  id: number;
  x: number;
  y: number;
  kind: InputKind;
  /** 事件时间（毫秒） */
  time: number;
}

export type Phase = 'idle' | 'pending' | 'panning' | 'selecting' | 'pinching';

export interface GestureConfig {
  /** 长按多久算「要选中」 */
  longPressMs: number;
  /** 长按期间允许的抖动：超出即判定为拖动 */
  longPressTolerance: number;
  /** 拖动判定阈值：低于此视为点击 */
  dragMouse: number;
  dragTouch: number;
  /** 双击的两次点击间隔与位移上限 */
  doubleTapMs: number;
  doubleTapDistance: number;
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  longPressMs: 500,
  longPressTolerance: 10,
  dragMouse: 4,
  dragTouch: 8,
  doubleTapMs: 300,
  doubleTapDistance: 30,
};

export interface GestureState {
  phase: Phase;
  pointers: PointerSample[];
  /** 手势起点（第一根手指 / 鼠标按下点） */
  start: Point | null;
  startTime: number;
  /** 主指针（第一根落下的那根）：pan / select 都跟着它 */
  primaryId: number | null;
  /** 按下时是否命中文字：决定鼠标拖动是「选中」还是「平移」 */
  hitText: boolean;
  pinch: { distance: number; center: Point } | null;
  lastTap: { time: number; point: Point } | null;
  moved: boolean;
}

export type GestureEvent =
  | { type: 'down'; pointer: PointerSample; hitText?: boolean; tool?: ToolId }
  | { type: 'move'; pointer: PointerSample }
  | { type: 'up'; pointer: PointerSample }
  | { type: 'cancel'; id: number }
  /** 外部定时器驱动：长按需要「时间过去了」这一事件，不能靠 move */
  | { type: 'tick'; time: number };

export type GestureEffect =
  | { type: 'pan'; dx: number; dy: number }
  | { type: 'pinch'; scale: number; center: Point }
  | { type: 'pinch-end' }
  | { type: 'select'; point: Point }
  | { type: 'longpress'; point: Point }
  | { type: 'tap'; count: 1 | 2; point: Point };

export interface GestureResult {
  state: GestureState;
  effects: GestureEffect[];
}

export function initialGesture(): GestureState {
  return {
    phase: 'idle',
    pointers: [],
    start: null,
    startTime: 0,
    primaryId: null,
    hitText: false,
    pinch: null,
    lastTap: null,
    moved: false,
  };
}

const EPSILON = 1e-6;

function pinchOf(a: PointerSample, b: PointerSample): { distance: number; center: Point } {
  return { distance: distance(a, b), center: midpoint(a, b) };
}

export function reduce(
  state: GestureState,
  event: GestureEvent,
  config: GestureConfig = DEFAULT_GESTURE_CONFIG,
): GestureResult {
  switch (event.type) {
    case 'down':
      return onDown(state, event);
    case 'move':
      return onMove(state, event, config);
    case 'up':
      return onUp(state, event, config);
    case 'cancel':
      return onCancel(state, event);
    case 'tick':
      return onTick(state, event, config);
  }
}

function onDown(
  state: GestureState,
  event: Extract<GestureEvent, { type: 'down' }>,
): GestureResult {
  const pointer = event.pointer;
  const pointers = [...state.pointers.filter((p) => p.id !== pointer.id), pointer];

  // 第二根手指落下：立刻进入缩放，取消进行中的平移 / 选区
  if (pointers.length >= 2) {
    const [a, b] = pointers as [PointerSample, PointerSample];
    return {
      state: {
        ...state,
        pointers,
        phase: 'pinching',
        pinch: pinchOf(a, b),
        start: null,
        primaryId: null,
        moved: true,
      },
      effects: [],
    };
  }

  // 鼠标落在字上：按下即进入选中（有 hover 预判，不需要长按）
  const hitText = event.hitText ?? false;
  const phase: Phase = pointer.kind === 'mouse' && hitText ? 'selecting' : 'pending';
  return {
    state: {
      phase,
      pointers,
      start: { x: pointer.x, y: pointer.y },
      startTime: pointer.time,
      primaryId: pointer.id,
      hitText,
      pinch: null,
      lastTap: state.lastTap,
      moved: false,
    },
    effects: [],
  };
}

function onMove(
  state: GestureState,
  event: Extract<GestureEvent, { type: 'move' }>,
  config: GestureConfig,
): GestureResult {
  const pointer = event.pointer;
  const prev = state.pointers.find((p) => p.id === pointer.id);
  if (!prev) return { state, effects: [] };
  const pointers = state.pointers.map((p) => (p.id === pointer.id ? pointer : p));

  if (state.phase === 'pinching') {
    const [a, b] = pointers;
    if (!a || !b || !state.pinch || state.pinch.distance <= EPSILON) return { state: { ...state, pointers }, effects: [] };
    const next = pinchOf(a, b);
    return {
      state: { ...state, pointers },
      effects: [{ type: 'pinch', scale: next.distance / state.pinch.distance, center: next.center }],
    };
  }

  if (state.phase === 'pending') {
    const start = state.start;
    if (!start) return { state: { ...state, pointers }, effects: [] };
    const moved = Math.hypot(pointer.x - start.x, pointer.y - start.y);
    const threshold = pointer.kind === 'mouse' ? config.dragMouse : config.dragTouch;
    if (moved <= threshold) return { state: { ...state, pointers }, effects: [] };

    // 鼠标：命中文字才是选中，空白处拖动是平移（方案 §7.2）
    const panning = pointer.kind === 'mouse' ? !state.hitText : true;
    return {
      state: { ...state, pointers, phase: panning ? 'panning' : 'selecting', moved: true },
      effects: panning
        ? [{ type: 'pan', dx: pointer.x - start.x, dy: pointer.y - start.y }]
        : [{ type: 'select', point: { x: pointer.x, y: pointer.y } }],
    };
  }

  if (state.phase === 'panning') {
    return {
      state: { ...state, pointers, moved: true },
      effects: [{ type: 'pan', dx: pointer.x - prev.x, dy: pointer.y - prev.y }],
    };
  }

  if (state.phase === 'selecting') {
    return {
      state: { ...state, pointers, moved: true },
      effects: [{ type: 'select', point: { x: pointer.x, y: pointer.y } }],
    };
  }

  return { state: { ...state, pointers }, effects: [] };
}

function onUp(
  state: GestureState,
  event: Extract<GestureEvent, { type: 'up' }>,
  config: GestureConfig,
): GestureResult {
  const pointer = event.pointer;
  const pointers = state.pointers.filter((p) => p.id !== pointer.id);

  if (state.phase === 'pinching') {
    if (pointers.length >= 2) {
      const [a, b] = pointers as [PointerSample, PointerSample];
      return { state: { ...state, pointers, pinch: pinchOf(a, b) }, effects: [] };
    }
    return {
      state: { ...initialGesture(), pointers, lastTap: state.lastTap },
      effects: [{ type: 'pinch-end' }],
    };
  }

  if (state.phase === 'pending') {
    const point = { x: pointer.x, y: pointer.y };
    const last = state.lastTap;
    const isDouble =
      last !== null &&
      pointer.time - last.time <= config.doubleTapMs &&
      Math.hypot(point.x - last.point.x, point.y - last.point.y) <= config.doubleTapDistance;

    return {
      state: {
        ...initialGesture(),
        pointers,
        // 双击成立就吃掉上一次的点击记录，避免「三击」被当成第二次双击
        lastTap: isDouble ? null : { time: pointer.time, point },
      },
      effects: [{ type: 'tap', count: isDouble ? 2 : 1, point }],
    };
  }

  // panning / selecting 收尾：留在 pending 等下一根手指，不产生 tap
  return {
    state: {
      ...state,
      pointers,
      phase: pointers.length > 0 ? 'pending' : 'idle',
      start: null,
      primaryId: null,
      pinch: null,
      moved: false,
    },
    effects: [],
  };
}

function onCancel(state: GestureState, event: Extract<GestureEvent, { type: 'cancel' }>): GestureResult {
  const pointers = state.pointers.filter((p) => p.id !== event.id);
  const wasPinching = state.phase === 'pinching';
  if (pointers.length > 0 && wasPinching) {
    const [a, b] = pointers;
    if (a && b) return { state: { ...state, pointers, pinch: pinchOf(a, b) }, effects: [] };
  }
  return {
    state: { ...initialGesture(), lastTap: state.lastTap },
    effects: wasPinching ? [{ type: 'pinch-end' }] : [],
  };
}

function onTick(
  state: GestureState,
  event: Extract<GestureEvent, { type: 'tick' }>,
  config: GestureConfig,
): GestureResult {
  if (state.phase !== 'pending' || !state.start) return { state, effects: [] };
  if (event.time - state.startTime < config.longPressMs) return { state, effects: [] };

  const primary = state.pointers.find((p) => p.id === state.primaryId) ?? state.pointers[0];
  if (!primary) return { state, effects: [] };
  // 已经挪出手指容差：这是拖动，不是长按
  if (Math.hypot(primary.x - state.start.x, primary.y - state.start.y) > config.longPressTolerance) {
    return { state, effects: [] };
  }
  // 长按只对触摸有意义：鼠标有 hover 预判，按下即选
  if (primary.kind === 'mouse') return { state, effects: [] };

  return {
    state: { ...state, phase: 'selecting', moved: true },
    effects: [{ type: 'longpress', point: state.start }],
  };
}
