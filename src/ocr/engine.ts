/**
 * OCR 引擎：tesseract 的 worker 复用、串行队列与竖向兜底。
 *
 * 三个约束决定了这里的写法：
 * 1. **离线**：worker / wasm core / 语言模型全部来自 public/ocr（scripts/sync-ocr-assets.mjs 同步），
 *    不访问 CDN——打开一本书就要能用，不能看当时的网。
 * 2. **单 worker 串行**：wasm 实例占内存，两页同时识别只会互相拖慢并可能 OOM。
 *    所有请求进一条队列，进来先排队，界面上看到的是「等」而不是「卡」。
 * 3. **方向**：扫描件的方向无从得知。`auto` 下先按横排（PSM 3）试一遍，再按「词数 / 置信度 /
 *    词框几何」三条判据决定要不要按竖排（PSM 5）再试一次，两遍按「词数 × 置信度」择优
 *    （D-122）。旧判据只看词数，竖排页横排照样能认出一堆乱码词，于是永远不重试。
 *
 * 队列的致命细节（D-083）：tesseract 的 `terminate()` 不会 reject 在飞的任务，
 * 那个 Promise 永远挂着。只要有一处「边跑边杀 worker」，队列就永久堵死——
 * 表现正是「进度一直是 0、点取消没反应」。所以每一次等待都过 `raceGuard`：
 * 取消由我们判定，先杀 worker 再 reject，队列因此不可能被挂在里面的任务拖住。
 */
import { createWorker, OEM, PSM, type LoggerMessage, type Worker } from 'tesseract.js';
import { preprocessImage, type PreprocessOptions } from './preprocess';
import { buildOcrPage, flattenWords, type RawBlock } from './postprocess';
import { shouldRetryVertical, verticalWins } from './orientation';
import { horizontalLang, isVerticalChoice, verticalLang, type OcrOrientation } from './langs';
import { probeVertical } from '../core/verticalDetect';
import { OcrCancelledError, isKilledWorkerSendError, isOcrCancelled, raceGuard } from './cancel';
import type { OcrPage } from './types';

export { OcrCancelledError, isOcrCancelled };
export type { OcrOrientation } from './langs';

/** 加载 worker 的上限：正常 1–3 秒，超过这个数基本是资源缺失或 wasm 起不来 */
const LOAD_TIMEOUT_MS = 60_000;
/** 取消探针的轮询间隔：够快，又不至于空转 */
const CANCEL_POLL_MS = 80;

/**
 * 杀掉 worker 之后的过滤窗口（毫秒，B-090）。
 *
 * 窗口开 2 秒：漏网那条 rejection 通常在 terminate 之后的一个微任务内就到，
 * 但「杀完之后才走到 send」的任务要等它自己的 await 走完，可能晚几帧。
 * 2 秒足够覆盖，又不至于把之后真正的 TypeError 也一起吞掉。
 */
const KILL_WINDOW_MS = 2_000;
let killWindowEnds = 0;
let killFilterInstalled = false;

/**
 * 装一个**只针对已知那一种错**的 rejection 过滤器（B-090）。
 *
 * 三重限制：① 只在刚杀过 worker 的窗口内有效；② 只认 TypeError 且消息里带 postMessage；
 * ③ 只 preventDefault 这一条，别的原样上抛。不用 `console` 静音、不用全局吞错——
 * 真出错时还是要能看见。
 */
function installKillFilter(): void {
  if (killFilterInstalled || typeof window === 'undefined') return;
  killFilterInstalled = true;
  window.addEventListener('unhandledrejection', (event) => {
    if (Date.now() > killWindowEnds) return;
    if (!isKilledWorkerSendError(event.reason)) return;
    event.preventDefault();
  });
}

/**
 * 当前在用的 worker。`gen` 是代号：terminate 之后旧实例上的任何调用都不该再发出去，
 * 认出「这不是现在这一个」比认 `worker` 对象更直接。
 */
interface LiveWorker {
  worker: Worker;
  lang: string;
  gen: number;
}
let loaded: LiveWorker | null = null;
let workerGen = 0;
/** 正在加载的那一份（并发调用共用同一次加载，不重复起 wasm） */
let loading: { lang: string; promise: Promise<LiveWorker> } | null = null;
/** 串行队列：上一次任务结束后才跑下一次 */
let queue: Promise<unknown> = Promise.resolve();
/** 当前任务自己的进度回调（tesseract 的 logger 是 worker 级的，只能这样转接） */
let logSink: ((stage: string, ratio: number) => void) | null = null;
/**
 * 当前任务的取消闸门。`releaseOcr`（换书 / 退出阅读器）会把它打开，
 * 在飞的任务据此尽快退出——否则被 terminate 的任务会永远挂着。
 */
let activeGate: { cancelled: boolean } | null = null;

function assetsBase(): string {
  // 用 baseURI 拼，浏览器回退与 Tauri 的 tauri:// 协议都能落到同一个相对位置
  return new URL('ocr/', document.baseURI).href;
}

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** tesseract 的阶段名映射到一条单调递增的进度，避免进度条来回跳 */
function stageBudget(stage: string, ratio: number): number {
  const s = stage.toLowerCase();
  if (s.includes('core')) return 0.02 + ratio * 0.12;
  if (s.includes('traineddata') || s.includes('language')) return 0.14 + ratio * 0.14;
  if (s.includes('initializ') || s.includes('initialis')) return 0.28 + ratio * 0.1;
  if (s.includes('recognizing')) return 0.38 + ratio * 0.62;
  return ratio;
}

/** 杀掉当前 worker：在飞的任务只能这样停 */
async function killWorker(): Promise<void> {
  const cur = loaded;
  loaded = null;
  workerGen += 1;
  if (!cur) return;
  // 闸门在 terminate 之前开：漏网那条可能比 terminate 更早到
  installKillFilter();
  killWindowEnds = Date.now() + KILL_WINDOW_MS;
  await cur.worker.terminate().catch(() => undefined);
}

const LOAD_TIMEOUT_MESSAGE = `OCR 引擎加载超时（${Math.round(LOAD_TIMEOUT_MS / 1000)} 秒）。请确认 public/ocr 资源已同步（npm run assets），或换一台支持 SIMD 的设备。`;

/**
 * 探一下当前环境放不放行 WebAssembly。
 *
 * 为什么必须有（D-085）：tesseract.js 5.1.1 的 worker `load` 里 `Core({...}).then(...)` **没有 catch**，
 * 核心 wasm 初始化一旦失败既不 resolve 也不 reject，`createWorker` 永远不 settle——表现就是
 * 进度冻在「initializing tesseract」(progress 0)，本项目映射后正好是 **28%**，且第一次超时后
 * 后续每一次都复用那个死 promise，永远卡在 2%。真凶是 CSP：打包后的 `script-src 'self'` 没有
 * `'wasm-unsafe-eval'`，而 tesseract 用 blob URL 起 worker（继承页面 CSP），wasm 直接被拒。
 * 这里在主线程先编译一个 8 字节空模块，把「卡住」换成一句能看懂的报错。
 */
let wasmProbe: Promise<void> | null = null;
function assertWasmAllowed(): Promise<void> {
  if (!wasmProbe) {
    wasmProbe = WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
      .then(() => undefined)
      .catch((err: unknown) => {
        wasmProbe = null;
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(
          `当前环境禁止运行 WebAssembly（${detail}）。OCR 无法启动：这是应用安全策略（CSP）没放行 'wasm-unsafe-eval'，请安装修复后的版本。`,
        );
      });
  }
  return wasmProbe;
}

async function ensureWorker(lang: string, check: () => boolean): Promise<LiveWorker> {
  if (loaded?.lang === lang) return loaded;
  // 切语言要重建 wasm 实例：先释放旧的，否则两份 core 同时驻留
  if (loaded) await killWorker();
  if (loading?.lang === lang) {
    // 复用同一次加载也必须设上限：那个 promise 可能永远不 settle（见 assertWasmAllowed 的注释），
    // 没有 timeoutMs 的话第二次起就再也没有任何东西能把它救回来。
    const reused = loading.promise;
    return raceGuard<LiveWorker>(reused, {
      isCancelled: check,
      pollMs: CANCEL_POLL_MS,
      timeoutMs: LOAD_TIMEOUT_MS,
      timeoutMessage: LOAD_TIMEOUT_MESSAGE,
    }).catch((err: unknown) => {
      // 判死（超时 / 真失败）的加载不能再被下一次复用，否则每次都卡在同一处
      if (loading?.promise === reused && !isOcrCancelled(err)) loading = null;
      throw err;
    });
  }

  await assertWasmAllowed();

  const base = assetsBase();
  // 加载结果写进 loaded 的是「加载本身就存」，不是调用方：这样即便用户中途取消，
  // 已经在下载的资源也不会白费，下一次直接可用。
  const promise: Promise<LiveWorker> = createWorker(lang, OEM.LSTM_ONLY, {
    workerPath: `${base}worker.min.js`,
    corePath: `${base}core`,
    langPath: `${base}lang`,
    gzip: true,
    logger: (m: LoggerMessage) => logSink?.(m.status, typeof m.progress === 'number' ? m.progress : 0),
  })
    .then((worker) => {
      // 迟到的加载结果不能污染 loaded：只有仍是当前那一次加载才收下，否则直接回收这个 worker
      if (loading?.promise !== promise) {
        void worker.terminate().catch(() => undefined);
        throw new Error('OCR 引擎加载已被放弃');
      }
      const live: LiveWorker = { worker, lang, gen: ++workerGen };
      loaded = live;
      return live;
    })
    .catch((err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      // 最常见的两种原因：资源没同步（public/ocr 空）、设备不支持 SIMD 而只带了 SIMD core
      throw new Error(
        `OCR 引擎加载失败：${detail}。请确认 public/ocr 资源已同步（npm run assets）；若为不支持 SIMD 的老设备，用 OCR_LEGACY_CORE=1 重新同步。`,
      );
    })
    .finally(() => {
      if (loading?.promise === promise) loading = null;
    });
  const entry = { lang, promise };
  loading = entry;

  // createWorker 在资源取不到时可能永远不 settle（它把内部 catch 吞掉了），必须自己设上限
  return raceGuard<LiveWorker>(promise, {
    isCancelled: check,
    pollMs: CANCEL_POLL_MS,
    timeoutMs: LOAD_TIMEOUT_MS,
    timeoutMessage: LOAD_TIMEOUT_MESSAGE,
  }).catch((err: unknown) => {
    // 超时说明这个 promise 死了：清掉它，下一次重新起 worker，而不是永远复用一个不会回来的加载
    if (loading?.promise === promise && !isOcrCancelled(err)) loading = null;
    throw err;
  });
}

/** 释放 worker（切书、退出阅读器时调用，wasm 堆能立刻还给系统） */
export async function releaseOcr(): Promise<void> {
  // 先开闸：在飞的任务因此会自己抛取消，不会留下一个永远挂着的 Promise
  if (activeGate) activeGate.cancelled = true;
  await killWorker();
}

export interface OcrRequest {
  /** 已经渲染好的页面画布（任意缩放） */
  canvas: HTMLCanvasElement;
  page: number;
  /** 页面在 PDF 点空间的尺寸（归一化坐标基准） */
  pageWidth: number;
  pageHeight: number;
  onProgress?: (ratio: number, stage: string) => void;
  preprocess?: PreprocessOptions;
  /** 版面方向：竖排书直接指认竖排，省掉一次整页尝试 */
  orientation?: OcrOrientation;
  /** 取消检查：每页开始前与每阶段之间都会被问到（B-058） */
  isCancelled?: () => boolean;
}

async function recognizeOnce(
  canvas: HTMLCanvasElement,
  lang: string,
  psm: PSM,
  onProgress: OcrRequest['onProgress'],
  check: () => boolean,
): Promise<{ blocks: RawBlock[] | null; confidence: number }> {
  const live = await ensureWorker(lang, check);
  /**
   * 所有对 worker 的调用都从这里走。两个作用：
   * 1. 取消只能靠杀 worker（tesseract 没有「放弃这一页」的接口），故 onCancel 先杀再 reject；
   * 2. worker 被杀之后，旧实例再发任务会在 tesseract 内部对 null 调 postMessage。
   *    这里挡住「已经死掉」之后的同步调用；至于「杀之前就已经进去、杀之后才走到 send」那一条，
   *    它抛在 tesseract 自己的 async send 里、返回值没人接，只能靠 `installKillFilter` 收（B-090）。
   */
  const alive = () => loaded === live;
  const call = <T>(start: () => Promise<T>): Promise<T> => {
    if (!alive()) return Promise.reject(new OcrCancelledError());
    let task: Promise<T>;
    try {
      task = start();
    } catch (err) {
      return Promise.reject(alive() ? err : new OcrCancelledError());
    }
    return raceGuard(task, {
      isCancelled: check,
      pollMs: CANCEL_POLL_MS,
      onCancel: killWorker,
    });
  };

  await call(() =>
    live.worker.setParameters({
      tessedit_pageseg_mode: psm,
      // 保留词间空格：中文模型会把「学 科」拆成两词，压掉空格会让行内拼接丢掉节奏
      preserve_interword_spaces: '1',
      // 一页最多认这些；给足，避免长段落被截断
      tessedit_page_number: '0',
    }),
  );
  const result = await call(() => live.worker.recognize(canvas, {}, { text: true, blocks: true }));
  const data = result.data as unknown as { blocks?: RawBlock[]; confidence?: number };
  onProgress?.(0.98, '整理结果');
  return {
    blocks: data.blocks ?? null,
    confidence: typeof data.confidence === 'number' ? data.confidence : 0,
  };
}

/**
 * 识别一页。返回的对象可直接作为该页的「文字层」使用：
 * items 与 PDF 自带文本层的结构完全一致，选区、锚点、检索都无需特判。
 */
export async function ocrPage(req: OcrRequest): Promise<OcrPage> {
  return serialize(async () => {
    const started = Date.now();
    const { canvas, page, pageWidth, pageHeight } = req;
    const gate = { cancelled: false };
    activeGate = gate;
    const check = () => gate.cancelled || Boolean(req.isCancelled?.());
    logSink = (stage, ratio) => req.onProgress?.(stageBudget(stage, ratio), stage);
    try {
      // 排队排到了，但用户可能早就点了取消：先问一次，别白跑一页
      if (check()) throw new OcrCancelledError();
      const pre = preprocessImage(canvas, pageWidth, pageHeight, req.preprocess);
      req.onProgress?.(0.02, '识别');

      const orientation = req.orientation ?? 'auto';
      if (check()) throw new OcrCancelledError();

      let best: { blocks: RawBlock[] | null; confidence: number; psm: PSM; lang: string };

      if (isVerticalChoice(orientation)) {
        // 用户已指认竖排：直接上竖排模型，省掉一次整页横排尝试（B-057）；繁体跟指认走（B-119）
        const lang = verticalLang(orientation);
        const only = await recognizeOnce(
          pre.canvas,
          lang,
          PSM.SINGLE_BLOCK_VERT_TEXT,
          (r, s) => req.onProgress?.(0.02 + r * 0.96, s),
          check,
        );
        best = {
          blocks: only.blocks,
          confidence: only.confidence,
          psm: PSM.SINGLE_BLOCK_VERT_TEXT,
          lang,
        };
      } else {
        const langH = horizontalLang(orientation);
        const first = await recognizeOnce(pre.canvas, langH, PSM.AUTO, (r, s) => req.onProgress?.(0.02 + r * 0.96, s), check);
        const firstCount = countWords(first.blocks);
        best = { blocks: first.blocks, confidence: first.confidence, psm: PSM.AUTO as PSM, lang: langH };

        // 词太少 / 置信度太低 / 词框像竖排 → 按竖排再试一次（D-122）。
        // 只有 auto 重试：横排是用户明确选的，不应再自作主张换模型（繁体同理）。
        const looksVertical = probeVertical(wordsAsItems(first.blocks)).vertical;
        if (orientation === 'auto' && shouldRetryVertical(firstCount, first.confidence, looksVertical)) {
          if (check()) throw new OcrCancelledError();
          const langV = verticalLang(orientation);
          const second = await recognizeOnce(
            pre.canvas,
            langV,
            PSM.SINGLE_BLOCK_VERT_TEXT,
            (r, s) => req.onProgress?.(0.5 + r * 0.48, s),
            check,
          );
          if (verticalWins({ words: firstCount, confidence: first.confidence }, { words: countWords(second.blocks), confidence: second.confidence })) {
            best = { blocks: second.blocks, confidence: second.confidence, psm: PSM.SINGLE_BLOCK_VERT_TEXT, lang: langV };
          }
        }
      }

      const out = buildOcrPage({
        blocks: best.blocks,
        toPage: pre.toPage,
        page,
        width: pageWidth,
        height: pageHeight,
        lang: best.lang,
        psm: Number(best.psm),
        elapsed: Date.now() - started,
        confidence: best.confidence,
      });
      req.onProgress?.(1, '完成');
      return out;
    } finally {
      logSink = null;
      if (activeGate === gate) activeGate = null;
    }
  });
}

function countWords(blocks: RawBlock[] | null): number {
  if (!blocks) return 0;
  let n = 0;
  for (const b of blocks) {
    for (const p of b.paragraphs ?? []) {
      for (const l of p.lines ?? []) n += (l.words ?? []).length;
    }
  }
  return n;
}

/** 词框转成几何判定能吃的形状（只看比例，坐标系无所谓） */
function wordsAsItems(blocks: RawBlock[] | null): { str: string; x0: number; y0: number; x1: number; y1: number }[] {
  return flattenWords(blocks).map((w) => ({ str: w.text, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 }));
}

/** 资源是否就绪：worker 取不到说明没同步，界面据此给出可操作的提示 */
export async function ocrAssetsReady(): Promise<boolean> {
  try {
    const res = await fetch(`${assetsBase()}worker.min.js`, { method: 'HEAD' });
    return res.ok;
  } catch {
    return false;
  }
}
