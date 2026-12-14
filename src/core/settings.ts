import type { ToolId } from './gesture/tools';

export type ReadMode = 'paged' | 'scroll';
export type Direction = 'ltr' | 'rtl';
export type Theme = 'paper' | 'night';

/**
 * 文字方向（D-121）：
 * - `auto`：按页面几何判定（`core/verticalDetect.ts`），默认；
 * - `on` / `off`：用户明确指定，判定不参与。
 */
export type VerticalMode = 'auto' | 'on' | 'off';

/** 输入工具（方案 §7）：与手绘的 DrawTool 是两套，别混用 */
export type InputTool = ToolId;

/**
 * 一键切换横排/竖排的修饰键（D-052）。默认左 Shift：
 * 单手就能按到，且不与任何常用快捷键冲突（单击才触发，按住拖选不算）。
 */
export type VerticalKey = 'left-shift' | 'right-shift' | 'off' | `key:${string}`;

/** 自定义键的组成：`code` 用 KeyboardEvent.code（与键盘布局无关，Dvorak 也不会错位） */
export interface KeySpec {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

/** 解析 `key:Ctrl+Alt+KeyQ` 这种写法；不是自定义键返回 null */
export function parseKeySpec(value: string): KeySpec | null {
  if (!value.startsWith('key:')) return null;
  const parts = value.slice(4).split('+').filter((part) => part !== '');
  const code = parts.pop();
  if (!code) return null;
  return {
    code,
    ctrl: parts.includes('Ctrl'),
    alt: parts.includes('Alt'),
    shift: parts.includes('Shift'),
    meta: parts.includes('Meta'),
  };
}

/** 由键盘事件生成自定义键；只按修饰键（Shift/Ctrl…）时返回 null，要求带一个真键 */
export function makeKeySpec(e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): VerticalKey | null {
  if (e.code === '' || MODIFIER_CODES.has(e.code)) return null;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta'].filter(Boolean);
  return `key:${[...mods, e.code].join('+')}` as VerticalKey;
}

const MODIFIER_CODES: ReadonlySet<string> = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
]);

/** 人话标签：F2 / Ctrl + Alt + Q / 空格 */
export function describeKeySpec(value: VerticalKey): string {
  if (value === 'off') return '关闭';
  if (value === 'left-shift') return '左Shift';
  if (value === 'right-shift') return '右Shift';
  const spec = parseKeySpec(value);
  if (!spec) return '自定义';
  const mods = [spec.ctrl && 'Ctrl', spec.alt && 'Alt', spec.shift && 'Shift', spec.meta && 'Cmd'].filter(Boolean);
  return [...mods, codeLabel(spec.code)].join(' + ');
}

function codeLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `小键盘 ${code.slice(6)}`;
  const named: Record<string, string> = {
    Space: '空格', Enter: '回车', Escape: 'Esc', Tab: 'Tab', Backquote: '`',
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  };
  return named[code] ?? code;
}

/** 校验并规整：非法值一律退回默认，避免坏设置把快捷键搞失效 */
export function normalizeVerticalKey(value: unknown): VerticalKey {
  if (value === 'off' || value === 'left-shift' || value === 'right-shift') return value;
  if (typeof value === 'string' && parseKeySpec(value)) return value as VerticalKey;
  return DEFAULT_SETTINGS.verticalKey;
}

export const VERTICAL_KEYS: readonly { value: VerticalKey; label: string }[] = [
  { value: 'left-shift', label: '左Shift' },
  { value: 'right-shift', label: '右Shift' },
  { value: 'off', label: '关闭' },
];

/** 每个标签（文档）独立的阅读设置，序列化后存入 documents.settings_json */
export interface ReaderSettings {
  mode: ReadMode;
  direction: Direction;
  /**
   * 文字方向：默认 `auto`（按页面几何判定）。
   * PDF 竖排选择在阶段 1 生效，DOCX 竖排在阶段 3 生效（DOCX 是流式排版，无几何可判，只有 `on` 才竖排）。
   */
  vertical: VerticalMode;
  /**
   * 对开双页（D-057）：上下滚动时两页并排，左右翻页时像摊开的书。
   * 第 1 页（封面）始终单独一折，正文左偶右奇。
   */
  spread: boolean;
  /** 单击即切换横竖的键 */
  verticalKey: VerticalKey;
  /** 字号（pt），用于 DOCX 渲染 */
  fontSize: number;
  /** 行距倍数 */
  lineHeight: number;
  theme: Theme;
  /** 相对「适宽」的百分比，50–400 */
  zoom: number;
  /**
   * 输入工具（方案 §7）：默认手型。读扫描件最高频的动作是「移动画面看细节」，
   * 不把平移设为默认，误选率会高得没法用。
   */
  inputTool: InputTool;
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  mode: 'scroll',
  direction: 'ltr',
  vertical: 'auto',
  spread: false,
  verticalKey: 'left-shift',
  fontSize: 18,
  lineHeight: 1.8,
  theme: 'paper',
  zoom: 100,
  inputTool: 'hand',
};

const INPUT_TOOLS: readonly InputTool[] = ['hand', 'box', 'select'];

export const ZOOM_MIN = 50;
export const ZOOM_MAX = 400;
// 缩放的「一格」不在这里：按钮与快捷键都走 `core/gesture/zoom.ts#stepZoom` 的乘法步进（P1-5）。
// 曾经的 `ZOOM_STEP = 10` 是线性常量，越放大越挪不动，已删——别再引入第二个步进口径。
export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 48;
const LINE_HEIGHT_MIN = 1.2;
const LINE_HEIGHT_MAX = 3;

const MODES: readonly ReadMode[] = ['paged', 'scroll'];
const DIRECTIONS: readonly Direction[] = ['ltr', 'rtl'];
const THEMES: readonly Theme[] = ['paper', 'night'];
const VERTICAL_MODES: readonly VerticalMode[] = ['auto', 'on', 'off'];

/**
 * 规整方向设置。旧数据里 `vertical` 是布尔：`true` 是用户明确选的竖排，照旧；
 * `false` 是旧默认值（那时没有自动判定），现在交给几何判定，否则老书永远停在错的方向上。
 */
export function normalizeVerticalMode(value: unknown): VerticalMode {
  if (typeof value === 'string' && (VERTICAL_MODES as readonly string[]).includes(value)) {
    return value as VerticalMode;
  }
  if (value === true) return 'on';
  return DEFAULT_SETTINGS.vertical;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_SETTINGS.zoom;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(zoom)));
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** 合并部分设置并校验每一字段，任何非法值回退默认值 */
export function mergeSettings(base: ReaderSettings, patch: Partial<ReaderSettings>): ReaderSettings {
  return {
    mode: oneOf(patch.mode ?? base.mode, MODES, DEFAULT_SETTINGS.mode),
    direction: oneOf(patch.direction ?? base.direction, DIRECTIONS, DEFAULT_SETTINGS.direction),
    vertical: normalizeVerticalMode(patch.vertical ?? base.vertical),
    spread: typeof (patch.spread ?? base.spread) === 'boolean' ? Boolean(patch.spread ?? base.spread) : DEFAULT_SETTINGS.spread,
    verticalKey: normalizeVerticalKey(patch.verticalKey ?? base.verticalKey),
    fontSize: clampNumber(patch.fontSize ?? base.fontSize, FONT_SIZE_MIN, FONT_SIZE_MAX, DEFAULT_SETTINGS.fontSize),
    lineHeight: clampNumber(patch.lineHeight ?? base.lineHeight, LINE_HEIGHT_MIN, LINE_HEIGHT_MAX, DEFAULT_SETTINGS.lineHeight),
    theme: oneOf(patch.theme ?? base.theme, THEMES, DEFAULT_SETTINGS.theme),
    zoom: clampZoom(patch.zoom ?? base.zoom),
    inputTool: oneOf(patch.inputTool ?? base.inputTool, INPUT_TOOLS, DEFAULT_SETTINGS.inputTool),
  };
}

/** 从 settings_json 解析；解析失败或部分字段非法均回退默认值 */
export function parseSettings(json: string | null | undefined): ReaderSettings {
  if (!json) return DEFAULT_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return DEFAULT_SETTINGS;
  }
  if (!raw || typeof raw !== 'object') return DEFAULT_SETTINGS;
  return mergeSettings(DEFAULT_SETTINGS, raw as Partial<ReaderSettings>);
}

/** 主题对应的 CSS 变量；颜色值为十六进制，便于阶段 1 批注层按主题取色 */
export const THEME_VARS: Record<Theme, Record<string, string>> = {
  paper: {
    '--paper': '#efe6d0',
    '--paper-deep': '#e2d5b9',
    '--paper-raised': '#f8f2e3',
    '--ink': '#2a2721',
    '--ink-soft': '#57503f',
    '--ink-faint': '#8a7f6a',
    '--line': '#d3c5a6',
    '--accent': '#3d6b5a',
    '--bamboo': '#d9c9a3',
    '--bamboo-deep': '#c3b18b',
    '--bamboo-line': '#b09d76',
    '--bamboo-edge': '#9c8960',
    '--cord': '#9a4632',
    '--paper-warm': '#f6efdc',
    '--paper-cool': '#e5d9c0',
    '--bamboo-green': '#6e7f5f',
  },
  night: {
    '--paper': '#1d1b18',
    '--paper-deep': '#15130f',
    '--paper-raised': '#28251f',
    '--ink': '#d9d0bf',
    '--ink-soft': '#aaa192',
    '--ink-faint': '#7a7265',
    '--line': '#3b362e',
    '--accent': '#7fae9d',
    '--bamboo': '#332e25',
    '--bamboo-deep': '#3d372c',
    '--bamboo-line': '#4a4238',
    '--bamboo-edge': '#5b5142',
    '--cord': '#8d4a3a',
    '--paper-warm': '#26231d',
    '--paper-cool': '#191712',
    '--bamboo-green': '#4a6558',
  },
};

export function themeVars(theme: Theme): Record<string, string> {
  return THEME_VARS[theme];
}
