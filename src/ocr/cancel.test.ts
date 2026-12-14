import { afterEach, describe, expect, it, vi } from 'vitest';
import { OcrCancelledError, isKilledWorkerSendError, isOcrCancelled, raceGuard } from './cancel';

afterEach(() => {
  vi.useRealTimers();
});

describe('raceGuard：可取消的等待', () => {
  it('任务先完成就照原样返回', async () => {
    const value = await raceGuard(Promise.resolve(7), { isCancelled: () => false, pollMs: 10 });
    expect(value).toBe(7);
  });

  it('任务失败时原样抛出，不伪装成取消', async () => {
    const boom = new Error('引擎挂了');
    await expect(raceGuard(Promise.reject(boom), { isCancelled: () => false, pollMs: 10 })).rejects.toBe(boom);
  });

  it('取消探针命中就抛 OcrCancelledError，并先做清理', async () => {
    vi.useFakeTimers();
    const onCancel = vi.fn();
    // 永远不会了结的任务：模拟 tesseract 里被 terminate 掉的那一页
    const stuck = new Promise<never>(() => undefined);
    const run = raceGuard(stuck, { isCancelled: () => true, onCancel, pollMs: 10 });
    const settled = expect(run).rejects.toBeInstanceOf(OcrCancelledError);
    await vi.advanceTimersByTimeAsync(20);
    await settled;
    expect(onCancel).toHaveBeenCalledTimes(1);
    // 关键：卡住的 Promise 不返回也不影响调用方拿到结果，队列不会被它堵死
    expect(isOcrCancelled(new OcrCancelledError())).toBe(true);
  });

  it('超时抛普通 Error，文案能直接给用户看', async () => {
    vi.useFakeTimers();
    const stuck = new Promise<never>(() => undefined);
    const run = raceGuard(stuck, {
      isCancelled: () => false,
      pollMs: 10,
      timeoutMs: 50,
      timeoutMessage: '加载超时',
    });
    const settled = expect(run).rejects.toThrow('加载超时');
    await vi.advanceTimersByTimeAsync(80);
    await settled;
  });

  it('任务与取消同时到达时只结算一次', async () => {
    vi.useFakeTimers();
    let cancelled = false;
    let resolveTask: (v: string) => void = () => undefined;
    const task = new Promise<string>((resolve) => {
      resolveTask = resolve;
    });
    const run = raceGuard(task, { isCancelled: () => cancelled, pollMs: 10 });
    cancelled = true;
    resolveTask('迟到的结果');
    await expect(run).resolves.toBe('迟到的结果');
    await vi.advanceTimersByTimeAsync(30);
  });
});

describe('isKilledWorkerSendError：杀 worker 后漏网的那条（B-090）', () => {
  it('认得出「对 null 调 postMessage」的 TypeError', () => {
    expect(isKilledWorkerSendError(new TypeError("Cannot read properties of null (reading 'postMessage')"))).toBe(true);
  });

  it('别的 TypeError 不算（不能顺手把真 bug 静音）', () => {
    expect(isKilledWorkerSendError(new TypeError('x is not a function'))).toBe(false);
  });

  it('非 TypeError 一律不算，哪怕文案里带 postMessage', () => {
    expect(isKilledWorkerSendError(new Error('postMessage failed'))).toBe(false);
    expect(isKilledWorkerSendError('postMessage')).toBe(false);
    expect(isKilledWorkerSendError(null)).toBe(false);
  });
});
