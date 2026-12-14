import { useEffect, useRef, type RefObject } from 'react';
import { initialGesture, reduce, type GestureState, type PointerSample } from '../core/gesture/machine';
import {
  anchoredScroll,
  clampZoom,
  limitGestureZoom,
  pinchZoom,
  nextTapZoom,
  wheelStep,
} from '../core/gesture/zoom';
import {
  EMPTY_WHEEL_BURST_STATE,
  FIRST_FRAME_HOLD_MS,
  flushHeldFrame,
  planWheelFrame,
  type BurstFrame,
  type WheelBurst,
} from '../core/gesture/wheelBurst';
import { beginPinch, endPinch } from './pdf/gestureGate';

export interface PinchZoomOptions {
  /** 当前生效缩放（百分比） */
  zoom: number;
  min: number;
  max: number;
  /** 手势进行中的预览：只改渲染，不落库 */
  onPreview: (zoom: number) => void;
  /** 手势结束提交：落库（每标签设置） */
  onCommit: (zoom: number) => void;
  /**
   * 触控板缩放前报告指针位置（浏览器坐标）。PDF 用它把「指针压在哪一行」记成
   * 页 + 页内比例，交给自己既有的重定位逻辑——缩放后内容才不会从指针下面跑掉。
   */
  onWheelFocal?: (clientX: number, clientY: number) => void;
}

const WHEEL_IDLE = 220;

/**
 * 双指缩放 / 双指双击回适宽 / Ctrl+滚轮缩放。
 *
 * 为什么用 touch 事件做「拦截」、用 pointer 事件做「判定」：
 * - pointer 事件给的是统一的 pointerId，正好喂给 core/gesture 的状态机；
 * - 但 pointermove 拦不住浏览器自己的双指缩放与滚动，必须在非被动的 touchmove 上
 *   preventDefault。只在「两根手指都按下」时拦，单指仍走原生滚动——
 *   扫描件的单指平移交给 overflow 滚动，比 JS 自己算惯性更跟手。
 *
 * 不接鼠标双击缩放：双击在正文上是「选词」（D-018），再叠一个缩放会互相打架。
 * 桌面端的缩放入口是 Ctrl+滚轮与左下角缩放条。
 */
export function usePinchZoom(ref: RefObject<HTMLElement | null>, options: PinchZoomOptions): void {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let state: GestureState = initialGesture();
    /** 本次手势开始时的缩放（预览都相对它算） */
    let baseZoom = latest.current.zoom;
    /** 手势中的预览值，抬手时提交 */
    let draft = baseZoom;
    let lastKind: PointerSample['kind'] = 'mouse';
    /** 双指开始时滚动容器的位置：焦点补偿始终相对它算，避免逐帧累积误差 */
    let pinchStartScroll: { left: number; top: number } | null = null;
    let wheelTimer: number | null = null;
    let wheelTarget = 0;
    /** 这一串 wheel 开始时的缩放：限幅以它为基线 */
    let wheelBase = 0;
    /** 这一串的帧编排：第一帧先按住等第二帧判设备，认定后整串锁定（D-134） */
    let wheelBurst: WheelBurst = EMPTY_WHEEL_BURST_STATE;
    let holdTimer: number | null = null;

    const scroller = (): HTMLElement | null => {
      const found = el.querySelector('.pdf-scroll');
      return found instanceof HTMLElement ? found : null;
    };

    const sample = (e: PointerEvent): PointerSample => ({
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      kind: e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse',
      time: e.timeStamp,
    });

    const handle = (event: Parameters<typeof reduce>[1]) => {
      const wasPinching = state.phase === 'pinching';
      const next = reduce(state, event);
      state = next.state;
      // 进入缩放：广播一次，让页内文字层放弃正在进行的手指拖选
      if (!wasPinching && state.phase === 'pinching') beginPinch();
      for (const effect of next.effects) {
        if (effect.type === 'pinch') {
          const s = scroller();
          if (!pinchStartScroll && s) pinchStartScroll = { left: s.scrollLeft, top: s.scrollTop };
          const zoom = pinchZoom(baseZoom, effect.scale, latest.current.min, latest.current.max);
          draft = zoom;
          latest.current.onPreview(zoom);

          // 焦点补偿：缩放前后，两指中点下面那一点内容不跑（zoom.ts 的 anchoredScroll）
          if (s && pinchStartScroll) {
            const rect = s.getBoundingClientRect();
            const fx = effect.center.x - rect.left;
            const fy = effect.center.y - rect.top;
            const ratio = zoom / baseZoom;
            const left = anchoredScroll(pinchStartScroll.left, fx, 1, ratio);
            const top = anchoredScroll(pinchStartScroll.top, fy, 1, ratio);
            // 等 React 按新缩放提交完再改滚动，否则改的是旧布局
            requestAnimationFrame(() => {
              s.scrollLeft = left;
              s.scrollTop = top;
            });
          }
        } else if (effect.type === 'pinch-end') {
          pinchStartScroll = null;
          endPinch();
          if (Math.abs(draft - baseZoom) >= 1) latest.current.onCommit(draft);
          baseZoom = draft;
        } else if (effect.type === 'tap' && effect.count === 2 && lastKind !== 'mouse') {
          // 手指双击：适宽 ↔ 2×（鼠标双击留给选词）
          const zoom = clampZoom(nextTapZoom(latest.current.zoom), latest.current.min, latest.current.max);
          draft = zoom;
          baseZoom = zoom;
          latest.current.onPreview(zoom);
          latest.current.onCommit(zoom);
        }
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      lastKind = sample(e).kind;
      if (state.pointers.length === 0) {
        baseZoom = latest.current.zoom;
        draft = baseZoom;
      }
      handle({ type: 'down', pointer: sample(e) });
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!state.pointers.some((p) => p.id === e.pointerId)) return;
      handle({ type: 'move', pointer: sample(e) });
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!state.pointers.some((p) => p.id === e.pointerId)) return;
      handle({ type: 'up', pointer: sample(e) });
    };

    const onPointerCancel = (e: PointerEvent) => {
      handle({ type: 'cancel', id: e.pointerId });
    };

    /** 只在双指时拦：单指继续走原生滚动 */
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length >= 2 && state.phase === 'pinching') e.preventDefault();
    };

    /**
     * Ctrl/meta + 滚轮：触控板捏合在浏览器里就是这条路（带 ctrlKey）。
     *
     * 三件事缺一不可（D-116 / D-117）：
     * 1. 触控板按**帧步进**（每帧 1.8%）、鼠标按**幅度** —— 触控板的 deltaY 从 1 到 150 不连续，
     *    按幅度算就是「慢捏不动、快捏一帧到底」，这是 B-094「还是不行」的真正原因；
     * 2. 以指针为锚改滚动 —— 否则放大后内容往左上跑，用户得重新找刚才读的那一行；
     * 3. 一串事件只提交一次（停顿 220ms），既避免逐帧写库，也让「一次手势」有明确边界。
     */
    const applyFrames = (frames: BurstFrame[]) => {
      const min = latest.current.min;
      const max = latest.current.max;
      for (const frame of frames) {
        const step = wheelStep(
          wheelTarget,
          frame.deltaY,
          frame.deltaMode,
          frame.gapMs,
          min,
          max,
          frame.forceTrackpad,
        );
        wheelTarget = limitGestureZoom(wheelBase, step.zoom);
      }
      if (frames.length === 0) return;
      latest.current.onPreview(wheelTarget);
      if (wheelTimer !== null) window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => {
        wheelTimer = null;
        wheelBurst = EMPTY_WHEEL_BURST_STATE;
        latest.current.onCommit(wheelTarget);
      }, WHEEL_IDLE);
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();

      const now = e.timeStamp || performance.now();
      if (!wheelBurst.active) {
        wheelBase = latest.current.zoom;
        wheelTarget = wheelBase;
      }
      // 每帧都报一次：内容在缩放中会移动，指针下的那一行也在变
      latest.current.onWheelFocal?.(e.clientX, e.clientY);

      const planned = planWheelFrame(wheelBurst, e.deltaY, e.deltaMode, now);
      wheelBurst = planned.burst;
      if (planned.frames.length > 0) {
        applyFrames(planned.frames);
        return;
      }
      // 第一帧按住：等第二帧来判设备；等不到就按孤立事件（鼠标滚轮）补上
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        const flushed = flushHeldFrame(wheelBurst);
        wheelBurst = flushed.burst;
        applyFrames(flushed.frames);
      }, FIRST_FRAME_HOLD_MS);
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerCancel);
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    // 捕获阶段：滚轮可能先被内层（页容器、手绘层、翻页热区）处理掉，
    // 甚至被它们 stopPropagation —— 捕获先于冒泡，任何内层都拦不住（D-117）
    el.addEventListener('wheel', onWheel, { passive: false, capture: true });

    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerCancel);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('wheel', onWheel, { capture: true });
      if (wheelTimer !== null) window.clearTimeout(wheelTimer);
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      endPinch();
    };
  }, [ref]);
}
