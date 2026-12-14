/**
 * 手绘偏好（跨会话、与具体文档无关）：压感开关与强度、当前笔的色 / 粗细 / 不透明度，
 * 以及最近用过的自定义色。
 *
 * 为什么不进 documents.settings_json：这些取决于「手上是鼠标还是数位板」，
 * 是设备属性而不是这本书的阅读属性；换文档不该把笔的粗细手感也换掉。
 *
 * 旧版本存过 `gamma`（压感曲线，B-034）。压感强度（D-088）取代了它：
 * gamma 改的是落笔时的压感值（只影响新笔画），强度改的是渲染时的收放（旧笔画也跟着变），
 * 后者才是「看起来有没有笔锋」的那一档。旧值读到也不再用，直接丢弃。
 */
import {
  INK_DEFAULT_COLOR,
  INK_DEFAULT_OPACITY,
  INK_DEFAULT_WIDTH,
  PRESSURE_STRENGTH,
  clampInkWidth,
  clampOpacity,
  clampStrength,
} from '../../core/overlays';

const PRESSURE_KEY = 'jianzhu.ink.pressure';
const BRUSH_KEY = 'jianzhu.ink.brush';
const STRENGTH_KEY = 'jianzhu.ink.strength';
const RECENT_KEY = 'jianzhu.ink.recentColors';

/** 最近自定义色最多记几个：一排六个快捷色，再多就看不清了 */
export const RECENT_COLOR_LIMIT = 6;

const HEX = /^#[0-9a-f]{6}$/i;

export interface InkPrefs {
  /** 压感开关，默认开：没有压感输入时 applyPressure 会退回 0.5，等价于关，不会误伤鼠标用户 */
  pressure: boolean;
  color: string;
  width: number;
  /** 不透明度（D-087） */
  alpha: number;
  /** 压感强度（thinning，D-088） */
  strength: number;
  /** 最近自定义色（B-044），新的在前 */
  recent: string[];
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 隐私模式禁写：本次会话仍然生效，下次启动回默认值
  }
}

export function loadPressurePref(): boolean {
  return read(PRESSURE_KEY) !== '0';
}

export function savePressurePref(on: boolean): void {
  write(PRESSURE_KEY, on ? '1' : '0');
}

export function loadInkPrefs(): InkPrefs {
  let color = INK_DEFAULT_COLOR;
  let width = INK_DEFAULT_WIDTH;
  let alpha = INK_DEFAULT_OPACITY;
  try {
    const raw = read(BRUSH_KEY);
    const parsed = raw ? (JSON.parse(raw) as { color?: unknown; width?: unknown; alpha?: unknown }) : null;
    if (parsed && typeof parsed.color === 'string' && HEX.test(parsed.color)) color = parsed.color.toLowerCase();
    if (parsed && typeof parsed.width === 'number' && parsed.width > 0 && parsed.width <= 60) width = clampInkWidth(parsed.width);
    if (parsed && typeof parsed.alpha === 'number') alpha = clampOpacity(parsed.alpha);
  } catch {
    /* 坏数据回默认 */
  }
  const strengthRaw = Number(read(STRENGTH_KEY));
  let recent: string[] = [];
  try {
    const parsed = JSON.parse(read(RECENT_KEY) ?? '[]') as unknown;
    if (Array.isArray(parsed)) {
      recent = parsed.filter((c): c is string => typeof c === 'string' && HEX.test(c)).slice(0, RECENT_COLOR_LIMIT);
    }
  } catch {
    /* 坏数据忽略 */
  }
  return {
    pressure: loadPressurePref(),
    color,
    width,
    alpha,
    strength: Number.isFinite(strengthRaw) && strengthRaw > 0 ? clampStrength(strengthRaw) : PRESSURE_STRENGTH,
    recent,
  };
}

export function saveBrushPref(color: string, width: number, alpha = INK_DEFAULT_OPACITY): void {
  if (!HEX.test(color)) return;
  write(BRUSH_KEY, JSON.stringify({ color: color.toLowerCase(), width: clampInkWidth(width), alpha: clampOpacity(alpha) }));
}

export function saveStrengthPref(strength: number): void {
  write(STRENGTH_KEY, String(clampStrength(strength)));
}

/** 记一个自定义色：已在列表里就提前，超量丢最旧的 */
export function rememberColor(color: string): string[] {
  if (!HEX.test(color)) return loadInkPrefs().recent;
  const current = loadInkPrefs().recent.filter((c) => c.toLowerCase() !== color.toLowerCase());
  const next = [color.toLowerCase(), ...current].slice(0, RECENT_COLOR_LIMIT);
  write(RECENT_KEY, JSON.stringify(next));
  return next;
}
