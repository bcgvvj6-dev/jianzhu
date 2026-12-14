/**
 * 一次 wheel 串的帧编排（D-134）。
 *
 * 触控板捏合在浏览器里是「ctrlKey + wheel」，与鼠标 Ctrl+滚轮同一条路，但**第一帧无法判设备**：
 * 判据要看帧间隔，而第一帧没有上一帧。真机快捏的第一帧就能给 60～150px，
 * 按「孤立事件 = 鼠标滚轮」处理就是开场 +15%，正是「快捏一帧到底」的残留。
 *
 * 做法：把第一帧**按住**最多 `FIRST_FRAME_HOLD_MS`；
 * 第二帧在窗口内到 → 两帧都按触控板（每帧 1.8%）；
 * 没等到 → 按孤立事件（鼠标）补上，代价是鼠标滚一格晚 60ms。
 */
import {
  advanceWheelBurst,
  EMPTY_WHEEL_BURST,
  normalizeWheelDelta,
  WHEEL_TRACKPAD_MAX_GAP_MS,
  type WheelBurstState,
} from './zoom';

/** 第一帧最多按住多久等第二帧（毫秒） */
export const FIRST_FRAME_HOLD_MS = 60;

export interface BurstFrame {
  deltaY: number;
  deltaMode: number;
  /** 与上一帧的间隔；孤立事件为 Infinity */
  gapMs: number;
  /** 整串已认定是触控板：这一帧按帧步进算 */
  forceTrackpad: boolean;
}

export interface WheelBurst {
  /** 一串手势是否已开始（第一帧可能还按着没应用） */
  active: boolean;
  lastAt: number;
  held: { deltaY: number; deltaMode: number } | null;
  device: WheelBurstState;
}

export const EMPTY_WHEEL_BURST_STATE: WheelBurst = {
  active: false,
  lastAt: 0,
  held: null,
  device: EMPTY_WHEEL_BURST,
};

function gapOf(prev: WheelBurst, at: number): number {
  if (!Number.isFinite(at) || !Number.isFinite(prev.lastAt)) return Number.POSITIVE_INFINITY;
  return Math.max(0, at - prev.lastAt);
}

/** 推进一帧：返回这一帧该立刻应用的帧计划（第一帧时为空，等第二帧来判设备） */
export function planWheelFrame(
  prev: WheelBurst,
  deltaY: number,
  deltaMode: number,
  at: number,
): { burst: WheelBurst; frames: BurstFrame[] } {
  if (!prev.active) {
    return {
      burst: { active: true, lastAt: at, held: { deltaY, deltaMode }, device: EMPTY_WHEEL_BURST },
      frames: [],
    };
  }
  const gapMs = gapOf(prev, at);
  const frames: BurstFrame[] = [];
  let device = prev.device;
  if (prev.held) {
    if (gapMs <= WHEEL_TRACKPAD_MAX_GAP_MS) {
      device = { dense: 2, trackpad: true };
      frames.push({ deltaY: prev.held.deltaY, deltaMode: prev.held.deltaMode, gapMs, forceTrackpad: true });
    } else {
      frames.push({
        deltaY: prev.held.deltaY,
        deltaMode: prev.held.deltaMode,
        gapMs: Number.POSITIVE_INFINITY,
        forceTrackpad: false,
      });
    }
  }
  device = advanceWheelBurst(device, normalizeWheelDelta(deltaY, deltaMode), gapMs);
  frames.push({ deltaY, deltaMode, gapMs, forceTrackpad: device.trackpad });
  return { burst: { active: true, lastAt: at, held: null, device }, frames };
}

/** 按住的这一帧没等到第二帧：按孤立事件（鼠标滚轮）补上 */
export function flushHeldFrame(prev: WheelBurst): { burst: WheelBurst; frames: BurstFrame[] } {
  if (!prev.held) return { burst: prev, frames: [] };
  return {
    burst: { ...prev, held: null },
    frames: [
      {
        deltaY: prev.held.deltaY,
        deltaMode: prev.held.deltaMode,
        gapMs: Number.POSITIVE_INFINITY,
        forceTrackpad: false,
      },
    ],
  };
}
