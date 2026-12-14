/**
 * 缩放数学：夹取、双指比例、以焦点为锚的滚动补偿。
 *
 * 全部纯函数——缩放手感是「看起来对不对」的问题，靠手动点测必然漏掉边界
 * （缩到 8× 时焦点漂移、缩到 0.5× 时页面跑到屏幕外），所以这里必须可单测。
 */

export interface Point {
  x: number;
  y: number;
}

export function clampZoom(zoom: number, min: number, max: number): number {
  // NaN 当成「没算出来」，退回最小档；±Infinity 交给 Math.min/max 夹到两端
  if (Number.isNaN(zoom)) return min;
  return Math.min(max, Math.max(min, zoom));
}

/** 双指缩放：`scale` 是当前指距 / 起始指距 */
export function pinchZoom(baseZoom: number, scale: number, min: number, max: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return clampZoom(baseZoom, min, max);
  return clampZoom(baseZoom * scale, min, max);
}

/**
 * 以焦点为锚的滚动补偿。
 *
 * 缩放前后，焦点下面的那一点内容应当仍在焦点下面：
 *   (scroll + focal) × (new / old) − focal
 * 少了这一步，放大时页面会「往左上跑」，用户得重新找刚才看的那一行。
 */
export function anchoredScroll(
  scroll: number,
  focal: number,
  oldScale: number,
  newScale: number,
): number {
  if (oldScale <= 0 || newScale <= 0 || !Number.isFinite(scroll)) return scroll;
  return Math.max(0, (scroll + focal) * (newScale / oldScale) - focal);
}

export interface ViewportScroll {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 焦点相对视口左上角的位置（clientX/Y − 容器 rect） */
export function focalPoint(clientX: number, clientY: number, viewport: { left: number; top: number }): Point {
  return { x: clientX - viewport.left, y: clientY - viewport.top };
}

/**
 * 双击 / 双指双击的缩放档位：在「适宽」与 2× 之间来回。
 * 当前已经比 1.5× 大时视为已放大，双击回到适宽。
 */
export const DOUBLE_TAP_FACTOR = 2;

export function nextTapZoom(current: number, fit = 100): number {
  return current > fit * 1.5 ? fit : fit * DOUBLE_TAP_FACTOR;
}

/**
 * 「＋ / −」按钮与 `Ctrl+=` 的步进（P1-5）。
 *
 * 线性 ±5% 的问题不是慢，是**不均匀**：50% 时一格相当于 +10%，200% 时一格只有 +2.5%，
 * 越放大越挪不动，实测「点 10 次到 150%、再点 20 次才到 250%」——用户以为按钮坏了。
 * 改成乘法步进后，每一格在观感上是同一个幅度（约 10%），两端手感一致。
 *
 * 结果取整（百分比与磅值都是整数显示），并保证**至少动 1**：
 * 否则低值处（如 12 磅 × 1.1 = 13.2 还好，但 5 × 1.1 = 5.5 → 6 尚可，1 附近会卡死）会原地不动。
 */
export const ZOOM_STEP_FACTOR = 1.1;

export function stepZoom(from: number, dir: 1 | -1, min: number, max: number, factor = ZOOM_STEP_FACTOR): number {
  const base = clampZoom(from, min, max);
  if (!(factor > 1) || !Number.isFinite(base)) return base;
  const raw = dir >= 0 ? base * factor : base / factor;
  let next = Math.round(raw);
  if (next === base) next = base + (dir >= 0 ? 1 : -1);
  return clampZoom(next, min, max);
}

/** 双指中心：两指的几何中点 */
export function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** 两指距离 */
export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * 滚轮 / 触控板捏合的增益（B-094）。
 *
 * 浏览器把触控板捏合也派发成 wheel，但带 ctrlKey、且 deltaY 极小（常 1～10/帧）
 * 而频率极高（16ms 一帧）。用鼠标滚轮的增益去乘它，20 帧才变一成——手感像「捏不动」。
 * 反过来把增益调大到触控板的量级，鼠标滚一格就会翻一倍多。
 *
 * 判据：|deltaY| 极小 → 一定是触控板（鼠标滚轮最小也是 40～100）；
 * 否则看间隔（≤60ms 说明是同一串高频事件）。两者取或，首帧也不至于判错。
 */
export const WHEEL_GAIN_MOUSE = 720;
export const WHEEL_GAIN_TRACKPAD = 110;
/** 明显是细粒度输入：鼠标滚轮不会给出这么小的 deltaY */
export const WHEEL_FINE_DELTA = 12;
/** 细粒度事件串的判定上限（只用于「首帧」判断，见 wheelGain） */
export const WHEEL_TRACKPAD_MAX_GAP_MS = 60;
/** 一次手势内最多放大 / 缩小到基线的这个倍数，防止快速捏合一下冲到 4× 以上 */
export const MAX_GESTURE_ZOOM_FACTOR = 5;

/**
 * 这一次 wheel 是「触控板 / 触屏」还是「鼠标滚轮」。
 *
 * 判据改成**以频率为主**（D-117）：上一版还要求 |deltaY| ≤ 48 才算触控板，
 * 但真实 Precision Touchpad 快捏时一帧能给 90～150px，于是被当成鼠标 ——
 * 「慢捏不动、快捏一帧到底」两头都占。鼠标滚轮绝不会 60ms 连发，所以间隔足够。
 * 幅度只留一条：|deltaY| ≤ 12 不可能是鼠标（鼠标一格最少 40px）。
 */
export function wheelGain(deltaY: number, gapMs: number): number {
  if (!Number.isFinite(deltaY)) return WHEEL_GAIN_MOUSE;
  if (Math.abs(deltaY) <= WHEEL_FINE_DELTA) return WHEEL_GAIN_TRACKPAD;
  const dense = Number.isFinite(gapMs) && gapMs <= WHEEL_TRACKPAD_MAX_GAP_MS;
  return dense ? WHEEL_GAIN_TRACKPAD : WHEEL_GAIN_MOUSE;
}

/** 一次 wheel 串的设备记忆（D-134） */
export interface WheelBurstState {
  /** 本串已见到的高频帧数（间隔 ≤ 60ms） */
  dense: number;
  /** 本串是否已认定是触控板：一旦认定，整串都按触控板算 */
  trackpad: boolean;
}

export const EMPTY_WHEEL_BURST: WheelBurstState = { dense: 0, trackpad: false };

/**
 * 推进一次 wheel 串的设备记忆。
 *
 * 为什么要有记忆：判据原本逐帧独立，帧间隔一旦被渲染拖过 60ms（实测重渲染时中位数 168ms），
 * 快捏的大 delta 帧就被当成鼠标滚轮，一帧 +18% 直接冲到底。改成「见过两帧高频、或一帧细粒度」
 * 就认定是触控板并锁定整串，单帧掉帧不再翻转判据。
 */
export function advanceWheelBurst(
  prev: WheelBurstState,
  deltaPx: number,
  gapMs: number,
): WheelBurstState {
  const fine = Number.isFinite(deltaPx) && Math.abs(deltaPx) <= WHEEL_FINE_DELTA;
  const dense = Number.isFinite(gapMs) && gapMs <= WHEEL_TRACKPAD_MAX_GAP_MS;
  const count = dense ? prev.dense + 1 : prev.dense;
  return { dense: count, trackpad: prev.trackpad || fine || count >= 2 };
}

/** 一次 wheel 增量后的缩放（指数映射：往同一个方向推，倍率等比增长） */
export function wheelZoom(from: number, deltaY: number, gain: number, min: number, max: number): number {
  if (!Number.isFinite(deltaY) || !(gain > 0)) return clampZoom(from, min, max);
  return clampZoom(from * Math.exp(-deltaY / gain), min, max);
}

/**
 * 触控板每一帧固定步进（D-117）。
 *
 * 为什么不再用 `exp(-deltaY / gain)` 算触控板：**它的 deltaY 幅度完全不可信**。
 * 同一台机器的 Precision Touchpad，慢捏给 1～3px，快捏给 60～150px，中间没有连续梯度；
 * 按幅度算就会「慢捏不动、快捏一帧到底」，正是 B-094 报的「还是不行」。
 * 高频输入里**事件频率才是快慢**，幅度是噪声 —— 所以每帧固定 1.8%，一个 0.3 秒的捏合约 1.4 倍。
 */
export const WHEEL_STEP_TRACKPAD = 1.018;
/** 鼠标一格（约 100px）最多放大到 1.3 倍：一格 37% 太猛，浏览器自己的 Ctrl+滚轮也就 10～20% */
export const WHEEL_MAX_RATIO_MOUSE = 1.3;
/** 字号（DOCX）一格最多 +15%：磅值是整数，1.37 倍会让 18 磅直接跳 25 磅 */
export const FONT_MAX_RATIO_MOUSE = 1.15;
/** deltaMode=1 是「行」，需要折成像素才能和鼠标比大小（Firefox / 个别 WebView） */
export const WHEEL_LINE_PX = 16;
/** deltaMode=2 是「页」 */
export const WHEEL_PAGE_PX = 400;

/** 把 deltaMode 为「行 / 页」的增量折成像素；不折的话 1 行会被当成「极小」而误判成触控板 */
export function normalizeWheelDelta(deltaY: number, deltaMode: number): number {
  if (!Number.isFinite(deltaY)) return 0;
  if (deltaMode === 1) return deltaY * WHEEL_LINE_PX;
  if (deltaMode === 2) return deltaY * WHEEL_PAGE_PX;
  return deltaY;
}

/** 一次 wheel 该把缩放推到哪：触控板按帧步进，鼠标按幅度（都先归一化 deltaMode） */
export function wheelStep(
  from: number,
  deltaY: number,
  deltaMode: number,
  gapMs: number,
  min: number,
  max: number,
  forceTrackpad = false,
): { gain: number; deltaPx: number; zoom: number } {
  const deltaPx = normalizeWheelDelta(deltaY, deltaMode);
  const gain = forceTrackpad ? WHEEL_GAIN_TRACKPAD : wheelGain(deltaPx, gapMs);
  const base = clampZoom(from, min, max);
  if (deltaPx === 0) return { gain, deltaPx, zoom: base };
  // deltaY < 0（向上推 / 捏开）是放大
  const up = deltaPx < 0;
  const ratio =
    gain === WHEEL_GAIN_TRACKPAD
      ? up
        ? WHEEL_STEP_TRACKPAD
        : 1 / WHEEL_STEP_TRACKPAD
      : Math.min(WHEEL_MAX_RATIO_MOUSE, Math.max(1 / WHEEL_MAX_RATIO_MOUSE, Math.exp(-deltaPx / gain)));
  return { gain, deltaPx, zoom: clampZoom(base * ratio, min, max) };
}

/**
 * 字号版：同一套判定，但输出是**磅值的浮点累积**（调用方只在显示时取整）。
 * 必须积累浮点：18 磅乘 1.005 是 18.09，每帧都取整就永远停在 18，用户看到的就是「捏不动」。
 */
export function fontStep(
  from: number,
  deltaY: number,
  deltaMode: number,
  gapMs: number,
  min: number,
  max: number,
  forceTrackpad = false,
): { gain: number; deltaPx: number; size: number } {
  const deltaPx = normalizeWheelDelta(deltaY, deltaMode);
  const gain = forceTrackpad ? WHEEL_GAIN_TRACKPAD : wheelGain(deltaPx, gapMs);
  const base = clampZoom(from, min, max);
  if (deltaPx === 0) return { gain, deltaPx, size: base };
  const up = deltaPx < 0;
  const ratio =
    gain === WHEEL_GAIN_TRACKPAD
      ? up
        ? WHEEL_STEP_TRACKPAD
        : 1 / WHEEL_STEP_TRACKPAD
      : Math.min(FONT_MAX_RATIO_MOUSE, Math.max(1 / FONT_MAX_RATIO_MOUSE, Math.exp(-deltaPx / gain)));
  return { gain, deltaPx, size: clampZoom(base * ratio, min, max) };
}

/**
 * 手势内限幅：一次捏合最多把内容缩放成基线的 5 倍（或 1/5）。
 * 触控板快速捏合时 deltaY 会瞬间变大，不限幅会「一捏到底」，回退又要重新找位置。
 */
export function limitGestureZoom(base: number, next: number, factor = MAX_GESTURE_ZOOM_FACTOR): number {
  if (!(base > 0) || !(factor > 1)) return next;
  return Math.min(base * factor, Math.max(base / factor, next));
}
