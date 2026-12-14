/**
 * 颜色换算：手绘色盘用 HSV（人对色相/明度的直觉），落库与渲染用 #rrggbb。
 * 纯函数，不做 IO；越界输入一律夹紧而不是抛错。
 */

export interface Hsv {
  /** 色相 0–360 */
  h: number;
  /** 饱和度 0–1 */
  s: number;
  /** 明度 0–1 */
  v: number;
}

const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isHexColor(value: string): boolean {
  return HEX_RE.test(value.trim());
}

/** 规整成小写六位 #rrggbb；非法返回 null */
export function normalizeHex(value: string): string | null {
  const match = HEX_RE.exec(value.trim());
  if (!match) return null;
  const body = match[1]!.toLowerCase();
  const full = body.length === 3 ? body.split('').map((c) => c + c).join('') : body;
  return `#${full}`;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function to255(n: number): number {
  return Math.round(clamp01(n) * 255);
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const normalized = normalizeHex(hex);
  if (!normalized) return null;
  return {
    r: Number.parseInt(normalized.slice(1, 3), 16),
    g: Number.parseInt(normalized.slice(3, 5), 16),
    b: Number.parseInt(normalized.slice(5, 7), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const part = (n: number) => to255(n / 255).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** 十六进制 → HSV；非法输入当作黑色（调用方通常已用 normalizeHex 校验过） */
export function hexToHsv(hex: string): Hsv {
  const rgb = hexToRgb(hex);
  if (!rgb) return { h: 0, s: 0, v: 0 };
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

/** HSV → 十六进制；h 取模、s/v 夹紧 */
export function hsvToHex(hsv: Hsv): string {
  const h = ((hsv.h % 360) + 360) % 360;
  const s = clamp01(hsv.s);
  const v = clamp01(hsv.v);
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] =
    h < 60 ? [c, x, 0] :
    h < 120 ? [x, c, 0] :
    h < 180 ? [0, c, x] :
    h < 240 ? [0, x, c] :
    h < 300 ? [x, 0, c] :
    [c, 0, x];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** 色相条上的纯色（用于与被选色一起画渐变背景） */
export function hsvHueColor(h: number): string {
  return hsvToHex({ h, s: 1, v: 1 });
}

/** 画在纸上是否足够可见：明度太低时给色盘一个浅色描边（返回建议的描边色） */
export function swatchBorderFor(hex: string): string {
  const { v } = hexToHsv(hex);
  return v < 0.24 ? 'rgba(140,130,119,0.55)' : 'rgba(60,45,25,0.18)';
}
