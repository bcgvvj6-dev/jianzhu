import { describe, expect, it } from 'vitest';
import {
  EMPTY_WHEEL_BURST_STATE,
  FIRST_FRAME_HOLD_MS,
  flushHeldFrame,
  planWheelFrame,
  type WheelBurst,
} from './wheelBurst';

const run = (events: Array<{ deltaY: number; at: number }>) => {
  let burst: WheelBurst = EMPTY_WHEEL_BURST_STATE;
  const frames = [];
  for (const ev of events) {
    const planned = planWheelFrame(burst, ev.deltaY, 0, ev.at);
    burst = planned.burst;
    frames.push(...planned.frames);
  }
  return { burst, frames };
};

describe('wheel 串的帧编排（D-134）', () => {
  it('第一帧先按住，不出帧计划', () => {
    const planned = planWheelFrame(EMPTY_WHEEL_BURST_STATE, -140, 0, 1000);
    expect(planned.frames).toEqual([]);
    expect(planned.burst.held).toEqual({ deltaY: -140, deltaMode: 0 });
  });

  it('第二帧在窗口内到：两帧都按触控板', () => {
    const { frames } = run([
      { deltaY: -140, at: 1000 },
      { deltaY: -90, at: 1016 },
    ]);
    expect(frames).toHaveLength(2);
    expect(frames.every((f) => f.forceTrackpad)).toBe(true);
  });

  it('第二帧来得太晚：第一帧按孤立事件（鼠标）补上，第二帧另算', () => {
    const { frames } = run([
      { deltaY: -140, at: 1000 },
      { deltaY: -90, at: 1000 + FIRST_FRAME_HOLD_MS + 40 },
    ]);
    expect(frames[0]!.forceTrackpad).toBe(false);
    expect(frames[0]!.gapMs).toBe(Number.POSITIVE_INFINITY);
    expect(frames[1]!.forceTrackpad).toBe(false);
  });

  it('高频串里掉一帧（间隔 168ms）仍整串锁定触控板', () => {
    const { frames } = run([
      { deltaY: -40, at: 0 },
      { deltaY: -50, at: 16 },
      { deltaY: -45, at: 32 },
      { deltaY: -140, at: 200 },
    ]);
    expect(frames).toHaveLength(4);
    expect(frames.every((f) => f.forceTrackpad)).toBe(true);
  });

  it('没等到第二帧：flush 按鼠标补上，且只补一次', () => {
    const planned = planWheelFrame(EMPTY_WHEEL_BURST_STATE, -100, 0, 500);
    const flushed = flushHeldFrame(planned.burst);
    expect(flushed.frames).toHaveLength(1);
    expect(flushed.frames[0]!.forceTrackpad).toBe(false);
    expect(flushed.burst.held).toBeNull();
    expect(flushHeldFrame(flushed.burst).frames).toEqual([]);
  });

  it('时间戳缺失时不至于把间隔算成 0（否则每帧都算高频）', () => {
    const first = planWheelFrame(EMPTY_WHEEL_BURST_STATE, -40, 0, Number.NaN);
    const second = planWheelFrame(first.burst, -40, 0, Number.NaN);
    expect(second.frames[0]!.forceTrackpad).toBe(false);
  });
});
