/**
 * 批注侧栏宽度（跨会话、与具体文档无关）。
 *
 * 为什么放本地而不进 documents.settings_json：屏幕宽度是设备属性，
 * 同一本书在桌面与平板上要的是不同栏宽，换文档不该把栏宽也换掉。
 */
const WIDTH_KEY = 'jianzhu.sidebar.width';
/**
 * 平板与桌面各记一档（B-052）：同一份栏宽在 1920 屏上够用，到 1024 屏就吃掉一半正文。
 * 以 900px 为界分成「宽屏 / 窄屏」两档，各自记住上次拖到的宽度。
 */
const NARROW_BREAKPOINT = 900;
const NARROW_SUFFIX = ':narrow';

function keyForViewport(): string {
  try {
    return window.innerWidth <= NARROW_BREAKPOINT ? WIDTH_KEY + NARROW_SUFFIX : WIDTH_KEY;
  } catch {
    return WIDTH_KEY;
  }
}

export const SIDEBAR_WIDTH_DEFAULT = 340;
const MIN = 260;
const MAX = 680;

export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(MAX, Math.max(MIN, Math.round(value)));
}

export function loadSidebarWidth(): number {
  try {
    const raw = Number(localStorage.getItem(keyForViewport()));
    // 窄屏默认更窄，别一开侧栏就把书页挤成一条
    const fallback = window.innerWidth <= NARROW_BREAKPOINT ? 300 : SIDEBAR_WIDTH_DEFAULT;
    return raw > 0 ? clampSidebarWidth(raw) : fallback;
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

export function saveSidebarWidth(width: number): void {
  try {
    localStorage.setItem(keyForViewport(), String(clampSidebarWidth(width)));
  } catch {
    // 隐私模式禁写：本次会话仍生效
  }
}

/** 目录标题识别用的正则（B-025）：跨会话记住上次改的那条 */
const TOC_PATTERN_KEY = 'jianzhu.toc.pattern';

export function loadTocPattern(fallback: string): string {
  try {
    const raw = localStorage.getItem(TOC_PATTERN_KEY);
    return raw && raw.trim() !== '' ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function saveTocPattern(pattern: string): void {
  try {
    localStorage.setItem(TOC_PATTERN_KEY, pattern);
  } catch {
    // 同上
  }
}

/**
 * 「第一次」提示（B-101）：只在真正需要教一次的地方用，看过就不再出现。
 *
 * 为什么放本地而不进 documents.settings_json：这教的是操作（手型怎么拖），
 * 与具体哪本书无关；换一本书再教一遍只会变成骚扰。
 */
const HINT_PREFIX = 'jianzhu.hint.';

export function hasSeenHint(id: string): boolean {
  try {
    return localStorage.getItem(HINT_PREFIX + id) === '1';
  } catch {
    // 隐私模式读不到：当作没看过，但也不再重试写入
    return false;
  }
}

export function markHintSeen(id: string): void {
  try {
    localStorage.setItem(HINT_PREFIX + id, '1');
  } catch {
    // 同上
  }
}
