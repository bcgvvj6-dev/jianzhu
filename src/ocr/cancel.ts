/**
 * 可取消的等待：把「不可中断的第三方调用」包成能停下来的 Promise。
 *
 * 为什么必须有这一层：tesseract 的 `recognize` 一旦发出去就只能在 worker 里跑完，
 * 唯一能让它立刻停下的办法是 `worker.terminate()`；而 terminate 不会 reject 在飞的任务，
 * 那个 Promise 会永远挂着——外面若按队列串行，整条队列从此卡死（进度停在 0、取消无效）。
 * 所以「取消」不能等它自己回来，必须由我们自己判：一旦用户取消，先杀 worker，再 reject。
 *
 * 同理，加载 worker 也可能永远不回来（资源 404、wasm 起不来），必须给超时，
 * 否则界面会一直显示 0% 却不报错。
 */

/** 识别被取消（用户点取消 / 换页 / 换书）：与失败区分开，界面上不报错 */
export class OcrCancelledError extends Error {
  constructor() {
    super('识别已取消');
    this.name = 'OcrCancelledError';
  }
}

export function isOcrCancelled(err: unknown): boolean {
  return err instanceof OcrCancelledError;
}

/**
 * 杀 worker 之后漏网的那条 TypeError（B-090）。
 *
 * tesseract 5.1.1 的 `worker/browser/send.js` 是个 async 函数，里面直接 `worker.postMessage(...)`，
 * 而 `terminate()` 会把内部那个 `worker` 变量置 null；于是任何「杀完之后才走到 send」的任务
 * 都会在 async 里抛出 `Cannot read properties of null (reading 'postMessage')`。
 * 那条 async 函数的返回值没人接（`startJob` 不 await 它），所以它是一次**未处理的 rejection**，
 * 只会出现在控制台，用户侧看不到，但会让冒烟里的「无控制台错误」偶发变红。
 *
 * 判据收得很窄：必须既是 TypeError 又提到 postMessage。用它的人（`engine.ts`）还叠一层
 * 「只在刚杀过 worker 的窗口内有效」，绝不拿全局 `unhandledrejection` 吞掉别的错误。
 */
export function isKilledWorkerSendError(err: unknown): boolean {
  return err instanceof TypeError && /postMessage/.test(err.message ?? '');
}

export interface RaceOptions {
  /** 每次轮询问一次：该不该停 */
  isCancelled: () => boolean;
  /** 确认取消后先做的清理（杀掉卡住的 worker），做完才 reject */
  onCancel?: () => void | Promise<void>;
  /** 轮询间隔，默认 80ms：够快，又不至于空转 */
  pollMs?: number;
  /** 超时（毫秒）；不给就不设上限 */
  timeoutMs?: number;
  /** 超时的报错文案 */
  timeoutMessage?: string;
}

/**
 * 让 task 与「取消探针 / 超时」赛跑。
 * task 先完成就照原样返回；探针先命中就清理并抛 OcrCancelledError；
 * 超时抛普通 Error（文案由调用方给，能直接显示给用户）。
 */
export function raceGuard<T>(task: Promise<T>, options: RaceOptions): Promise<T> {
  const pollMs = options.pollMs ?? 80;
  const started = Date.now();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    timer = setInterval(() => {
      if (settled) return;
      if (options.isCancelled()) {
        // 先定格，避免 onCancel 期间 task 恰好了结又走 resolve
        settled = true;
        stop();
        Promise.resolve(options.onCancel?.())
          .catch(() => undefined)
          .then(() => reject(new OcrCancelledError()));
        return;
      }
      if (options.timeoutMs !== undefined && Date.now() - started >= options.timeoutMs) {
        settled = true;
        stop();
        reject(new Error(options.timeoutMessage ?? '操作超时'));
      }
    }, pollMs);
    task.then(
      (value) => {
        if (settled) return;
        settled = true;
        stop();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        stop();
        reject(err);
      },
    );
  });
}
