/**
 * 覆盖层：页面上不属于原文的手绘与贴图。
 * 铁律：不改源文件；坐标一律用 PDF 点空间（scale=1 视口坐标，原点左上），渲染时乘缩放。
 */

/**
 * 工具：笔。`highlighter` / `underline` 只为读旧数据保留——
 * 荧光笔（D-087）与下划线（D-044）都与「笔 + 透明度」重复，界面不再提供，
 * 但旧文件里的笔画仍按原样渲染、仍能被橡皮擦到。
 */
export type InkTool = 'pen' | 'highlighter' | 'underline';

export interface InkToolMeta {
  label: string;
  color: string;
  /** PDF 点空间下的线宽 */
  width: number;
  /** 渲染不透明度 */
  alpha: number;
}

export const INK_TOOLS: Record<InkTool, InkToolMeta> = {
  pen: { label: '笔', color: '#2A2622', width: 1.6, alpha: 1 },
  highlighter: { label: '荧光', color: '#C9A227', width: 8, alpha: 0.32 },
  underline: { label: '线', color: '#B23A2E', width: 1.2, alpha: 0.9 },
};

export const INK_TOOL_ORDER: readonly InkTool[] = ['pen'];

/** 色盘：取自传统色，墨与朱最常用，故排在最前（D-042） */
export const INK_COLORS = [
  { label: '墨', value: '#2a2622' },
  { label: '朱', value: '#b23a2e' },
  { label: '青', value: '#2f6f73' },
  { label: '紫', value: '#6b4e9b' },
  { label: '赭', value: '#8c6239' },
  { label: '藤黄', value: '#c9a227' },
] as const;

/**
 * 夜读色盘（B-017）：同样的六色在深底上要提亮，墨色尤其不能是 #2a2622——
 * 那是「在宣纸上写字」的颜色，翻到深色底上等于没写。
 */
export const INK_COLORS_NIGHT = [
  { label: '墨', value: '#e8e0cf' },
  { label: '朱', value: '#e0705c' },
  { label: '青', value: '#6fb3ac' },
  { label: '紫', value: '#a98fd6' },
  { label: '赭', value: '#c39a6b' },
  { label: '藤黄', value: '#e0c25c' },
] as const;

/** 按主题取色盘：夜读换一组提亮色，白纸用原色 */
export function inkColorsFor(night: boolean): readonly { label: string; value: string }[] {
  return night ? INK_COLORS_NIGHT : INK_COLORS;
}

export function inkDefaultColor(night = false): string {
  return inkColorsFor(night)[0]!.value;
}

export const INK_DEFAULT_COLOR: string = INK_COLORS[0].value;

/** 三档粗细（PDF 点）：1.2 ≈ 0.42mm，3.6 ≈ 1.27mm；只作为调节条上的「挡位」参考 */
export const INK_WIDTHS = [
  { label: '细', value: 1.2 },
  { label: '中', value: 2.2 },
  { label: '粗', value: 3.6 },
] as const;

export const INK_DEFAULT_WIDTH: number = INK_WIDTHS[1].value;

/**
 * 粗细调节条的范围（D-087）：挡位保留，但不再只有三档——
 * 三档之间的手感差异在屏幕上就是「换了一支笔」，而校勘常要一支笔写小字、再写眉批。
 * 上限 12 点约 4.2mm，够画粗线圈；下限 0.6 点约 0.2mm，缩放到 200% 仍是细线。
 */
export const INK_WIDTH_MIN = 0.6;
export const INK_WIDTH_MAX = 12;

export function clampInkWidth(value: number): number {
  if (!Number.isFinite(value)) return INK_DEFAULT_WIDTH;
  return Math.min(INK_WIDTH_MAX, Math.max(INK_WIDTH_MIN, Math.round(value * 10) / 10));
}

/**
 * 不透明度（D-087）：荧光笔并入笔之后，半透明由这一档负责。
 * 下限 0.12——再低就看不见了，等于「画了一笔却像没画」。
 */
export const INK_OPACITY_MIN = 0.12;
export const INK_DEFAULT_OPACITY = 1;

export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return INK_DEFAULT_OPACITY;
  return Math.min(1, Math.max(INK_OPACITY_MIN, Math.round(value * 100) / 100));
}

/**
 * 压感强度（D-088）：直接给 perfect-freehand 的 thinning。
 * 0 = 等宽，1 = 最细处几乎归零。以前固定 0.55，粗细差不到一倍，
 * 在纸上根本看不出「提按」，用户只会认为压感坏了。
 */
export const PRESSURE_STRENGTH = 0.78;
export const PRESSURE_STRENGTH_MIN = 0.1;
export const PRESSURE_STRENGTH_MAX = 1;

export function clampStrength(value: number): number {
  if (!Number.isFinite(value)) return PRESSURE_STRENGTH;
  return Math.min(PRESSURE_STRENGTH_MAX, Math.max(PRESSURE_STRENGTH_MIN, Math.round(value * 100) / 100));
}

/**
 * 压感曲线（D-047）。
 * 数位板的原始压感在轻按端变化很密、重按端几乎饱和，直接线性使用的结果是
 * 「一落笔就偏粗、细处拉不开」。取 gamma > 1 把轻按段压细，更像毛笔。
 * 鼠标、未开压感、驱动报 0（部分 Windows Ink 实现如此）时一律给 0.5 恒定值。
 */
export const PRESSURE_GAMMA = 1.35;

/** 最细处仍留一点墨：否则轻扫会断续成虚线 */
export const PRESSURE_MIN = 0.08;

/** 压感曲线可调范围（B-034）：不同板子轻按段差别很大，gamma 是唯一能就地补偿的旋钮 */
export const PRESSURE_GAMMA_MIN = 0.8;
export const PRESSURE_GAMMA_MAX = 2.4;

export function clampGamma(value: number): number {
  if (!Number.isFinite(value)) return PRESSURE_GAMMA;
  return Math.min(PRESSURE_GAMMA_MAX, Math.max(PRESSURE_GAMMA_MIN, Math.round(value * 100) / 100));
}

export function applyPressure(raw: number, enabled: boolean, gamma = PRESSURE_GAMMA): number {
  if (!enabled) return 0.5;
  if (!Number.isFinite(raw) || raw <= 0) return 0.5;
  const g = clampGamma(gamma);
  return Math.min(1, Math.max(PRESSURE_MIN, Math.pow(Math.min(1, raw), g)));
}

/**
 * 笔倾斜（B-035）：侧锋会把笔画写宽。
 * 取倾斜总量（0–1）给一个有限的加成（最多 +35%），只加不减——
 * 竖直下笔不该比原来细，否则「倾斜参与笔宽」变成了换了一支笔。
 */
export function tiltBoost(tiltX: number, tiltY: number): number {
  const magnitude = Math.min(1, Math.hypot(tiltX, tiltY) / 90);
  return 1 + magnitude * 0.35;
}

/**
 * 悬停光标半径（PDF 点）：非屏幕数位板看不到笔尖落在哪，
 * 必须用圈提示笔宽，否则「写出来偏了半厘米」无迹可循。
 */
export function penCursorRadius(width: number): number {
  return Math.max(2.4, width * 1.5);
}

export interface InkPoint {
  x: number;
  y: number;
  /** 压感 0–1，鼠标固定 0.5 */
  p: number;
}

export interface InkStroke {
  tool: InkTool;
  points: InkPoint[];
  /** 落笔时的颜色（#rrggbb）；缺省按工具默认色，兼容旧数据 */
  color?: string;
  /** 落笔时的线宽（PDF 点）；缺省按工具默认宽度 */
  width?: number;
  /** 落笔时的不透明度 0.12–1；缺省按工具默认（荧光 0.32，其余实色） */
  alpha?: number;
}

/** 笔画实际颜色：自带色优先，旧数据回落到工具默认色 */
export function strokeColor(stroke: InkStroke): string {
  return stroke.color ?? INK_TOOLS[stroke.tool].color;
}

/** 笔画实际线宽：自带宽度优先，旧数据回落到工具默认宽度 */
export function strokeWidth(stroke: InkStroke): number {
  return stroke.width ?? INK_TOOLS[stroke.tool].width;
}

/** 笔画不透明度：自带值优先；旧数据里荧光恒为半透明，其余实色 */
export function strokeAlpha(stroke: InkStroke): number {
  if (typeof stroke.alpha === 'number') return clampOpacity(stroke.alpha);
  return stroke.tool === 'highlighter' ? INK_TOOLS.highlighter.alpha : 1;
}

export interface InkData {
  strokes: InkStroke[];
}

/** 贴图位置：PDF 点空间下的左上角与尺寸 */
export interface ImageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type OverlayKind = 'ink' | 'image';

export interface Overlay {
  id: string;
  docId: string;
  kind: OverlayKind;
  /** 1 起的页序号 */
  pageIndex: number;
  dataJson: string;
  /** 贴图落盘路径（相对应用数据目录）；ink 为空 */
  filePath: string;
  createdAt: number;
}

export interface OverlayDraftInput {
  /** 贴图需要先知道 id 才能落盘，允许调用方预生成 */
  id?: string;
  docId: string;
  kind: OverlayKind;
  pageIndex: number;
  dataJson: string;
  filePath: string;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isTool(v: unknown): v is InkTool {
  return v === 'pen' || v === 'highlighter' || v === 'underline';
}

function parsePoint(raw: unknown): InkPoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y)) return null;
  const p = isFiniteNumber(obj.p) ? Math.min(1, Math.max(0, obj.p)) : 0.5;
  return { x: obj.x, y: obj.y, p };
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** 只接受 #rrggbb；旧数据没有该字段属正常，返回 undefined 让界面回落到工具默认色 */
function parseColor(raw: unknown): string | undefined {
  return typeof raw === 'string' && HEX_COLOR.test(raw) ? raw.toLowerCase() : undefined;
}

/** 线宽夹到 0.3–60 点：手改数据或不同 DPI 的旧文件都不至于画出巨块 */
function parseWidth(raw: unknown): number | undefined {
  if (!isFiniteNumber(raw)) return undefined;
  return Math.min(60, Math.max(0.3, raw));
}

/** 不透明度只接受 0–1 的有限数；旧数据没有该字段属正常 */
function parseAlpha(raw: unknown): number | undefined {
  if (!isFiniteNumber(raw)) return undefined;
  return Math.min(1, Math.max(0.02, raw));
}

/**
 * 解析笔迹数据：任一笔画损坏就整条丢弃该笔，其余保留——
 * 覆盖层是附加物，宁可少画一笔也不能让整页打不开。
 */
export function parseInkData(json: string | null | undefined): InkData {
  if (!json) return { strokes: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { strokes: [] };
  }
  if (!raw || typeof raw !== 'object') return { strokes: [] };
  const list = (raw as { strokes?: unknown }).strokes;
  if (!Array.isArray(list)) return { strokes: [] };
  const strokes: InkStroke[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (!isTool(obj.tool) || !Array.isArray(obj.points)) continue;
    const points: InkPoint[] = [];
    for (const point of obj.points) {
      const parsed = parsePoint(point);
      if (parsed) points.push(parsed);
    }
    if (points.length === 0) continue;
    const color = parseColor(obj.color);
    const width = parseWidth(obj.width);
    const alpha = parseAlpha(obj.alpha);
    strokes.push({
      tool: obj.tool,
      points,
      ...(color ? { color } : {}),
      ...(width === undefined ? {} : { width }),
      ...(alpha === undefined ? {} : { alpha }),
    });
  }
  return { strokes };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** 落库前统一取两位小数：PDF 点空间下 0.01 点远小于可见精度，能显著减小 JSON */
export function serializeInkData(data: InkData): string {
  return JSON.stringify({
    strokes: data.strokes.map((stroke) => ({
      tool: stroke.tool,
      ...(stroke.color ? { color: stroke.color } : {}),
      ...(stroke.width === undefined ? {} : { width: round2(stroke.width) }),
      ...(stroke.alpha === undefined ? {} : { alpha: round2(stroke.alpha) }),
      points: stroke.points.map((p) => ({ x: round2(p.x), y: round2(p.y), p: round2(p.p) })),
    })),
  });
}

export function parseImageData(json: string | null | undefined): ImageRect | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!isFiniteNumber(obj.x) || !isFiniteNumber(obj.y) || !isFiniteNumber(obj.w) || !isFiniteNumber(obj.h)) {
    return null;
  }
  if (obj.w <= 0 || obj.h <= 0) return null;
  return { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
}

export function serializeImageData(rect: ImageRect): string {
  const r = {
    x: Math.round(rect.x * 100) / 100,
    y: Math.round(rect.y * 100) / 100,
    w: Math.round(rect.w * 100) / 100,
    h: Math.round(rect.h * 100) / 100,
  };
  return JSON.stringify(r);
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 笔迹包围盒（不含线宽外扩），用于橡皮命中与缩略图定位 */
export function strokeBounds(stroke: InkStroke): Box | null {
  if (stroke.points.length === 0) return null;
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const point of stroke.points) {
    x0 = Math.min(x0, point.x);
    y0 = Math.min(y0, point.y);
    x1 = Math.max(x1, point.x);
    y1 = Math.max(y1, point.y);
  }
  return { x0, y0, x1, y1 };
}

export function pointInBox(box: Box, x: number, y: number, tolerance = 0): boolean {
  return x >= box.x0 - tolerance && x <= box.x1 + tolerance && y >= box.y0 - tolerance && y <= box.y1 + tolerance;
}

/**
 * 橡皮命中：从后往前找（后画的在上层），返回命中的笔画下标；
 * 容差取线宽的一半，小笔画也能点中，不必精确到像素。
 */
export function hitStroke(data: InkData, x: number, y: number, tolerance = 4): number {
  for (let i = data.strokes.length - 1; i >= 0; i--) {
    const stroke = data.strokes[i]!;
    const box = strokeBounds(stroke);
    if (!box) continue;
    const pad = tolerance + strokeWidth(stroke) / 2;
    if (pointInBox(box, x, y, pad)) return i;
  }
  return -1;
}

/** 清空单页笔迹以外的工具状态：删除一条笔画后是否还有内容 */
export function isEmptyInk(data: InkData): boolean {
  return data.strokes.length === 0;
}

/** 橡皮半径（PDF 点）：跟着粗细走，粗笔擦得也宽 */
export function eraserRadius(brushWidth: number): number {
  return Math.max(3, 3 + brushWidth * 1.6);
}

/** 橡皮轨迹上的一个采样点（PDF 点空间） */
export interface ErasePoint {
  x: number;
  y: number;
}

/** 点到线段的最短距离；线段退化为点时就按点算 */
function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** 轨迹预处理后的一段：线段两端 + 外扩 radius 的包围盒 */
interface EraseSegment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * 预处理过的擦除轨迹（D-089）。
 *
 * 橡皮卡顿的根因不在「算得不准」，而在「每来一个采样点就把整条轨迹重算一遍」：
 * 数位板每秒 200+ 个点被合并进一帧，一次手势结束时轨迹可能上千段，
 * 每段再乘上整页的字点数，就是每帧几十万次开方。
 *
 * 预处理把每段的外扩包围盒先算好：判定某个点是否被擦到时，先用盒排除掉
 * 绝大多数段（一次四次比较），只对真正接近的段算距离。轨迹越长收益越大，
 * 而轨迹本身在一次手势里只增不减，所以只在新增点时增量重建。
 */
export interface PreparedErase {
  points: readonly ErasePoint[];
  radius: number;
  segments: EraseSegment[];
  /** 整条轨迹的外扩包围盒：整笔快速排除 */
  box: Box;
}

export function prepareErase(trace: readonly ErasePoint[], radius: number): PreparedErase {
  const segments: EraseSegment[] = [];
  const first = trace[0];
  if (!first || trace.length === 0) {
    return { points: [], radius, segments, box: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  }
  if (trace.length === 1) {
    segments.push({
      ax: first.x, ay: first.y, bx: first.x, by: first.y,
      x0: first.x - radius, y0: first.y - radius, x1: first.x + radius, y1: first.y + radius,
    });
  } else {
    for (let i = 1; i < trace.length; i++) {
      const a = trace[i - 1]!;
      const b = trace[i]!;
      segments.push({
        ax: a.x, ay: a.y, bx: b.x, by: b.y,
        x0: Math.min(a.x, b.x) - radius,
        y0: Math.min(a.y, b.y) - radius,
        x1: Math.max(a.x, b.x) + radius,
        y1: Math.max(a.y, b.y) + radius,
      });
    }
  }
  const box: Box = { x0: Number.POSITIVE_INFINITY, y0: Number.POSITIVE_INFINITY, x1: Number.NEGATIVE_INFINITY, y1: Number.NEGATIVE_INFINITY };
  for (const p of trace) {
    box.x0 = Math.min(box.x0, p.x);
    box.y0 = Math.min(box.y0, p.y);
    box.x1 = Math.max(box.x1, p.x);
    box.y1 = Math.max(box.y1, p.y);
  }
  return {
    points: trace,
    radius,
    segments,
    box: { x0: box.x0 - radius, y0: box.y0 - radius, x1: box.x1 + radius, y1: box.y1 + radius },
  };
}

/** 橡皮是否扫到该点：先用每段的包围盒排除，再算距离 */
function touchedByPrepared(x: number, y: number, prepared: PreparedErase): boolean {
  const { radius } = prepared;
  for (const seg of prepared.segments) {
    if (x < seg.x0 || x > seg.x1 || y < seg.y0 || y > seg.y1) continue;
    if (distanceToSegment(x, y, seg.ax, seg.ay, seg.bx, seg.by) <= radius) return true;
  }
  return false;
}

/**
 * 按点擦除：擦过之处断开，一笔可以裂成多段，而不是整笔消失。
 *
 * 为什么不是位图擦除：笔迹存的是点序列（矢量），改成位图会让缩放变糊、
 * 也失去「按缩放无关」这一条。点级擦除的精度由采样间距（约 1.2 点）决定，
 * 视觉上已经足够「擦哪儿少哪儿」。
 */
export function eraseStrokes(
  strokes: readonly InkStroke[],
  trace: readonly ErasePoint[],
  radius: number,
  /** 只擦这一类笔（B-033）：墨迹与荧光叠在一起时，细擦容易连高亮一起擦掉 */
  accept?: (stroke: InkStroke) => boolean,
): InkStroke[] {
  if (trace.length === 0 || radius <= 0) return [...strokes];
  return eraseStrokesPrepared(strokes, prepareErase(trace, radius), accept);
}

/**
 * 已预处理轨迹的擦除：界面在拖拽中每帧复用同一份 prepared，
 * 只在轨迹新增点时重建（`prepareErase` 是 O(段数)，比逐点判定便宜一个量级）。
 */
export function eraseStrokesPrepared(
  strokes: readonly InkStroke[],
  prepared: PreparedErase,
  accept?: (stroke: InkStroke) => boolean,
): InkStroke[] {
  const { radius, box } = prepared;
  if (prepared.segments.length === 0 || radius <= 0) return [...strokes];
  const out: InkStroke[] = [];

  for (const stroke of strokes) {
    if (accept && !accept(stroke)) {
      out.push(stroke);
      continue;
    }
    const bounds = strokeBounds(stroke);
    // 快速排除：包围盒与轨迹盒不相交则原样保留
    if (bounds && (bounds.x1 < box.x0 || bounds.x0 > box.x1 || bounds.y1 < box.y0 || bounds.y0 > box.y1)) {
      out.push(stroke);
      continue;
    }

    const keep = stroke.points.map((p) => !touchedByPrepared(p.x, p.y, prepared));
    if (keep.every(Boolean)) {
      out.push(stroke);
      continue;
    }

    // 连续保留点成段；只留 ≥2 点的段，避免擦出一地碎点
    let run: InkPoint[] = [];
    const flush = () => {
      if (run.length >= 2) {
        out.push({
          tool: stroke.tool,
          points: run,
          ...(stroke.color ? { color: stroke.color } : {}),
          ...(stroke.width === undefined ? {} : { width: stroke.width }),
          ...(stroke.alpha === undefined ? {} : { alpha: stroke.alpha }),
        });
      }
      run = [];
    };
    for (let i = 0; i < stroke.points.length; i++) {
      if (keep[i]) run.push(stroke.points[i]!);
      else flush();
    }
    flush();
  }

  return out;
}

/**
 * 贴图缩放（B-016）：按手柄方向改尺寸。
 * 保持长宽比是默认（图片被拉变形基本等于画错了），按 Shift 才自由；
 * 尺寸与位置都夹在页内，避免拖到页外再也抓不回来。
 */
export function resizeImageRect(
  rect: ImageRect,
  handle: 'nw' | 'ne' | 'sw' | 'se',
  dx: number,
  dy: number,
  pageWidth: number,
  pageHeight: number,
  free = false,
  minSize = 24,
): ImageRect {
  let { x, y, w, h } = rect;
  const ratio = rect.w / Math.max(1, rect.h);
  const left = handle === 'nw' || handle === 'sw';
  const top = handle === 'nw' || handle === 'ne';
  if (left) {
    const nextW = Math.max(minSize, w - dx);
    x += w - nextW;
    w = nextW;
  } else {
    w = Math.max(minSize, w + dx);
  }
  if (top) {
    const nextH = Math.max(minSize, h - dy);
    y += h - nextH;
    h = nextH;
  } else {
    h = Math.max(minSize, h + dy);
  }
  if (!free) {
    // 以宽为准推高：宽度是用户最直接的意图，高度跟着比例走
    h = Math.max(minSize, w / ratio);
  }
  return clampImageRect({ x, y, w, h }, pageWidth, pageHeight, minSize);
}

/** 贴图限制在页内：越界部分裁掉，过小则给一个最小尺寸 */
export function clampImageRect(rect: ImageRect, pageWidth: number, pageHeight: number, minSize = 24): ImageRect {
  const w = Math.min(Math.max(rect.w, minSize), pageWidth);
  const h = Math.min(Math.max(rect.h, minSize), pageHeight);
  const x = Math.min(Math.max(rect.x, 0), Math.max(0, pageWidth - w));
  const y = Math.min(Math.max(rect.y, 0), Math.max(0, pageHeight - h));
  return { x, y, w, h };
}

/** 新贴图默认尺寸：页宽的 40%，按图片长宽比折算，页内居中 */
export function defaultImageRect(pageWidth: number, pageHeight: number, imageRatio: number): ImageRect {
  const w = pageWidth * 0.4;
  const h = w / (imageRatio > 0 ? imageRatio : 1);
  const fitted = h > pageHeight * 0.6 ? { w: (pageHeight * 0.6) * (imageRatio > 0 ? imageRatio : 1), h: pageHeight * 0.6 } : { w, h };
  return clampImageRect(
    { x: (pageWidth - fitted.w) / 2, y: (pageHeight - fitted.h) / 2, w: fitted.w, h: fitted.h },
    pageWidth,
    pageHeight,
  );
}
