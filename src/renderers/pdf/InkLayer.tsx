/**
 * 手绘层：笔 / 橡皮。
 * 用 SVG 的 viewBox 铺满页（单位 = PDF 点），坐标天然与缩放无关；
 * 线宽也随缩放变化，符合"画在纸上"的直觉。
 * Pointer Events 采集 {x, y, pressure}，perfect-freehand 平滑成实心轮廓。
 *
 * 数位板相关（D-047）：
 * - 取 getCoalescedEvents()：浏览器每帧只派发一次 pointermove，数位板 200+ 次/秒的
 *   采样会被合并掉，只取事件本身等于把笔迹降频到 60Hz，高速书写会出折角。
 * - 悬停显示笔宽圈：非屏幕数位板看不见笔尖，没有这个圈等于盲写。
 * - 笔侧键 / 笔尾（Windows Ink 报 button 5 或 buttons bit 32）临时当橡皮。
 * - 见过笔之后忽略手指（掌托误触）；纯触屏设备仍可用手指书写。
 *
 * 橡皮按点擦（D-043）：手势轨迹在本地实时预览擦除结果，抬笔才落库一次。
 *
 * 性能（D-089）：所有高频状态（悬停圈、正在写的笔画、橡皮轨迹）都过一帧一次的
 * 批处理，笔画组件用 memo 挡住重渲染；橡皮轨迹预先算好每段的外扩包围盒。
 * 此前每个合并采样点都触发一次全页重算 + 全页重渲染，按住不动时也在空转，
 * 表现就是「橡皮一顿一顿，鼠标停在原处还在卡」。
 *
 * 压感（D-088）：强度（thinning）可调；设备报不出压感时自动改用行笔速度模拟，
 * 并把这件事告诉侧栏，而不是让用户对着一支「怎么按都一样粗」的笔猜。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getStroke } from 'perfect-freehand';
import {
  applyPressure,
  eraseStrokesPrepared,
  eraserRadius,
  parseInkData,
  penCursorRadius,
  prepareErase,
  strokeAlpha,
  tiltBoost,
  strokeColor,
  strokeWidth,
  type ErasePoint,
  type InkPoint,
  type InkStroke,
  type InkTool,
  type Overlay,
} from '../../core/overlays';

export const DRAW_TOOLS = ['pen', 'eraser'] as const;
export type DrawTool = (typeof DRAW_TOOLS)[number];

/** 当前笔（色、粗细、不透明度）；橡皮只用粗细换算擦除半径 */
export interface Brush {
  color: string;
  width: number;
  /** 0.12–1；荧光笔并入笔之后，半透明由这一档负责（D-087） */
  alpha?: number;
}

/** 压感来源：设备真的报了压感 / 靠行笔速度模拟 / 关掉 */
export type PressureSource = 'native' | 'velocity' | 'off';

/** 该页所有笔画（一页一条 ink 记录） */
export function strokesForPage(overlays: readonly Overlay[], pageIndex: number): InkStroke[] {
  const ink = overlays.find((o) => o.kind === 'ink' && o.pageIndex === pageIndex);
  return ink ? parseInkData(ink.dataJson).strokes : [];
}

function outlineToPath(outline: number[][]): string {
  if (outline.length === 0) return '';
  if (outline.length < 3) return '';
  const d: (string | number)[] = ['M', outline[0]![0]!, outline[0]![1]!];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i]!;
    const b = outline[(i + 1) % outline.length]!;
    d.push('Q', a[0]!, a[1]!, (a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2);
  }
  d.push('Z');
  return d.join(' ');
}

/**
 * 单笔渲染：笔走完美平滑的实心轮廓，历史的下划线段走细折线。
 * memo 是必要的：橡皮与悬停每帧都会让父组件重渲染，没有它就要把整页的
 * 轮廓重算一遍（一笔一次平滑，几十笔就是几十次）。
 */
const StrokeView = memo(function StrokeView({ stroke, strength = 0.78 }: { stroke: InkStroke; strength?: number }) {
  const points = stroke.points;
  const width = strokeWidth(stroke);
  const tool = stroke.tool;
  const d = useMemo(() => {
    if (points.length === 0) return '';
    if (tool === 'underline') {
      return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    }
    const outline = getStroke(
      points.map((p) => ({ x: p.x, y: p.y, pressure: p.p })),
      {
        size: width,
        // 压感强度直接决定「最细处」：0 等宽，1 几乎归零
        thinning: tool === 'highlighter' ? 0.1 : strength,
        smoothing: 0.6,
        streamline: 0.4,
        simulatePressure: false,
        last: true,
      },
    );
    return outlineToPath(outline as number[][]);
  }, [points, tool, width, strength]);

  if (d === '') return null;

  if (tool === 'underline') {
    return (
      <path
        d={d}
        fill="none"
        stroke={strokeColor(stroke)}
        strokeWidth={width}
        strokeOpacity={strokeAlpha(stroke)}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }
  return <path d={d} fill={strokeColor(stroke)} fillOpacity={strokeAlpha(stroke)} />;
});

interface Props {
  pageWidth: number;
  pageHeight: number;
  strokes: readonly InkStroke[];
  tool: DrawTool | null;
  brush: Brush;
  /** 数位板压感：关掉则恒为等宽笔画 */
  pressure: boolean;
  /** 压感强度（thinning，D-088） */
  strength?: number;
  onStroke: (stroke: InkStroke) => void;
  /** 抬笔时提交一次擦除：轨迹 + 半径 */
  onErase: (trace: ErasePoint[], radius: number) => void;
  /** 只擦某一类笔（B-033）：如「只擦墨」时高亮原样保留 */
  eraseAccept?: (stroke: InkStroke) => boolean;
  /** 压感来源变化：侧栏据此给出可操作的提示 */
  onPressureSource?: (source: PressureSource) => void;
}

/** 采样间隔（PDF 点）：太密只会让路径变重，不会更准 */
const MIN_STEP = 1.2;
/** 位移不足但压感变了，也要留点：提按发生在几乎不移动的时候 */
const MIN_DP = 0.12;
/** 单笔点数上限，避免超长一笔把内存与路径撑爆 */
const MAX_POINTS = 4000;
/** 橡皮轨迹的采样间隔（PDF 点）：按折线算距离，1 点已足够连续 */
const ERASE_STEP = 1;
/** 判定「设备没在报压感」的阈值：整笔压感几乎不变即视为恒定 */
const FLAT_PRESSURE = 0.03;

/** 合并事件：把这一帧内所有真实采样点都取出来 */
function samplesOf(e: React.PointerEvent): PointerEvent[] {
  const native = e.nativeEvent;
  const list = typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [];
  return list && list.length > 0 ? list : [native];
}

/** 鼠标没有压感：传 0 让 applyPressure 回落到恒定 0.5，避免鼠标笔迹被压细 */
function rawPressureOf(e: { pointerType: string; pressure: number }): number {
  return e.pointerType === 'mouse' ? 0 : e.pressure;
}

/** 笔尾橡皮 / 侧键：Windows Ink 下是 button 5，部分驱动只给 buttons bit 32 */
function isEraseGesture(e: React.PointerEvent): boolean {
  if (e.pointerType !== 'pen') return false;
  return e.button === 5 || (e.buttons & 32) !== 0;
}

/**
 * 行笔速度 → 压感（D-088）。
 * 设备报不出压感时（部分 Windows Ink 驱动、远程桌面、某些笔在 WebView 里
 * 一律给 0），用它兜底：快写细、慢写粗，至少笔锋是活的。
 * 速度单位是 PDF 点 / 毫秒，正常书写约 0.1–0.9。
 */
function speedPressure(speed: number): number {
  return Math.min(1, Math.max(0.25, 1.02 - speed * 0.9));
}

export function InkLayer({
  pageWidth,
  pageHeight,
  strokes,
  tool,
  brush,
  pressure,
  strength = 0.78,
  onStroke,
  onErase,
  eraseAccept,
  onPressureSource,
}: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drawing = useRef<InkPoint[] | null>(null);
  const [live, setLive] = useState<InkPoint[] | null>(null);
  /** 橡皮手势轨迹：本地实时预览，抬笔提交 */
  const erasing = useRef<ErasePoint[] | null>(null);
  const [eraseTrace, setEraseTrace] = useState<ErasePoint[] | null>(null);
  /** 悬停光标：显示笔宽 / 擦除半径 */
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  /** 本次手势是写还是擦（侧键可在「笔」工具下临时擦） */
  const gesture = useRef<'draw' | 'erase' | null>(null);
  const gestureTool = useRef<InkTool>('pen');
  /** 见过笔之后忽略手指，挡掌托 */
  const penSeen = useRef(false);
  /** 压感来源：未知 → 第一笔结束后判定 */
  const pressureSource = useRef<PressureSource>(pressure ? 'native' : 'off');
  /** 上一帧的采样点（算行笔速度用） */
  const lastSample = useRef<{ x: number; y: number; t: number } | null>(null);

  /** 一帧一次的批处理：高频状态不再逐采样点触发重渲染 */
  const rafRef = useRef<number | null>(null);
  const pending = useRef<{ cursor?: { x: number; y: number } | null; live?: InkPoint[] | null; trace?: ErasePoint[] | null }>({});

  const flush = useCallback(() => {
    rafRef.current = null;
    const p = pending.current;
    pending.current = {};
    if ('cursor' in p) setCursor(p.cursor ?? null);
    if ('live' in p) setLive(p.live ?? null);
    if ('trace' in p) setEraseTrace(p.trace ?? null);
  }, []);

  const schedule = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(flush);
  }, [flush]);

  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
  }, []);

  useEffect(() => {
    pressureSource.current = pressure ? 'native' : 'off';
    onPressureSource?.(pressureSource.current);
  }, [pressure, onPressureSource]);

  const toPage = useCallback(
    (clientX: number, clientY: number, rawPressure: number, tiltX = 0, tiltY = 0): InkPoint => {
      const box = svgRef.current?.getBoundingClientRect();
      // 压感曲线之后再叠倾斜加成：侧锋写宽，竖直下笔不变
      const p = Math.min(1, applyPressure(rawPressure, pressure) * tiltBoost(tiltX, tiltY));
      if (!box || box.width === 0 || box.height === 0) return { x: 0, y: 0, p };
      return {
        x: ((clientX - box.left) / box.width) * pageWidth,
        y: ((clientY - box.top) / box.height) * pageHeight,
        p,
      };
    },
    [pageWidth, pageHeight, pressure],
  );

  const radius = eraserRadius(brush.width);

  /** 擦除预览：把当前轨迹套到笔画上，得到"擦完的样子" */
  const visible = useMemo(() => {
    if (!eraseTrace || eraseTrace.length === 0) return strokes;
    return eraseStrokesPrepared(strokes, prepareErase(eraseTrace, radius), eraseAccept);
  }, [strokes, eraseTrace, radius, eraseAccept]);

  if (!tool) {
    return (
      <svg
        ref={svgRef}
        className="ink-layer"
        viewBox={`0 0 ${pageWidth} ${pageHeight}`}
        preserveAspectRatio="none"
        aria-hidden
      >
        {strokes.map((stroke, i) => (
          <StrokeView key={i} stroke={stroke} strength={strength} />
        ))}
      </svg>
    );
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // 掌托：已经用笔写过，就忽略手指（纯触屏设备没笔，仍可指写）
    if (e.pointerType === 'touch' && penSeen.current) return;
    if (e.pointerType === 'pen') penSeen.current = true;
    e.preventDefault();
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch {
      // 指针已被取消（或来自合成事件）时捕获会抛错，不影响本次绘制
    }
    const erase = tool === 'eraser' || isEraseGesture(e);
    gesture.current = erase ? 'erase' : 'draw';
    gestureTool.current = erase ? 'pen' : tool;
    const point = toPage(e.clientX, e.clientY, rawPressureOf(e), e.tiltX, e.tiltY);
    lastSample.current = { x: point.x, y: point.y, t: e.timeStamp };
    if (erase) {
      erasing.current = [{ x: point.x, y: point.y }];
      setEraseTrace([{ x: point.x, y: point.y }]);
      return;
    }
    drawing.current = [point];
    setLive([point]);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    // 未落笔：只更新光标圈，让笔尖位置与笔宽可见
    if (gesture.current === null) {
      pending.current.cursor = toPage(e.clientX, e.clientY, rawPressureOf(e));
      schedule();
      return;
    }
    for (const sample of samplesOf(e)) {
      let point = toPage(sample.clientX, sample.clientY, rawPressureOf(sample), sample.tiltX, sample.tiltY);
      const last = lastSample.current;
      // 压感不可用（驱动不报）时用行笔速度兜底：至少笔锋会跟着快慢变
      if (pressureSource.current === 'velocity' && pressure && e.pointerType === 'pen' && last) {
        const dt = Math.max(1, sample.timeStamp - last.t);
        const speed = Math.hypot(point.x - last.x, point.y - last.y) / dt;
        point = { ...point, p: speedPressure(speed) };
      }
      lastSample.current = { x: point.x, y: point.y, t: sample.timeStamp };
      if (gesture.current === 'erase') {
        const trace = erasing.current;
        if (!trace) continue;
        const tail = trace[trace.length - 1]!;
        if (Math.hypot(point.x - tail.x, point.y - tail.y) < ERASE_STEP) continue;
        const next = [...trace, { x: point.x, y: point.y }];
        erasing.current = next;
        pending.current.trace = next;
        schedule();
        continue;
      }
      const points = drawing.current;
      if (!points) continue;
      if (points.length >= MAX_POINTS) continue;
      const tail = points[points.length - 1]!;
      const moved = Math.hypot(point.x - tail.x, point.y - tail.y);
      // 位移够大，或压感明显变了（提按）都留点
      if (moved < MIN_STEP && Math.abs(point.p - tail.p) < MIN_DP) continue;
      const next = [...points, point];
      drawing.current = next;
      pending.current.live = next;
      schedule();
    }
  };

  const finish = () => {
    const mode = gesture.current;
    gesture.current = null;
    lastSample.current = null;
    if (mode === 'erase') {
      const trace = erasing.current;
      erasing.current = null;
      setEraseTrace(null);
      if (trace && trace.length > 0) onErase(trace, radius);
      return;
    }
    if (mode !== 'draw') return;
    const points = drawing.current;
    drawing.current = null;
    setLive(null);
    if (!points || points.length === 0) return;
    // 判定压感是否真的在起作用：整笔几乎不变 → 下一笔改用速度模拟
    if (pressure && points.length >= 4) {
      let min = 1;
      let max = 0;
      for (const p of points) {
        min = Math.min(min, p.p);
        max = Math.max(max, p.p);
      }
      if (max - min < FLAT_PRESSURE && pressureSource.current !== 'velocity') {
        pressureSource.current = 'velocity';
        onPressureSource?.('velocity');
      }
    }
    onStroke({ tool: gestureTool.current, points, color: brush.color, width: brush.width, ...(brush.alpha === undefined ? {} : { alpha: brush.alpha }) });
  };

  const cursorRadius = tool === 'eraser' ? radius : penCursorRadius(brush.width);

  return (
    <svg
      ref={svgRef}
      className={`ink-layer ink-layer--active ink-layer--${tool}`}
      viewBox={`0 0 ${pageWidth} ${pageHeight}`}
      preserveAspectRatio="none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onPointerLeave={() => {
        // 清掉排队中的光标更新，否则离开后还会被补画回来
        pending.current = {};
        setCursor(null);
        finish();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {visible.map((stroke, i) => (
        <StrokeView key={i} stroke={stroke} strength={strength} />
      ))}
      {live && (
        <StrokeView stroke={{ tool: 'pen', points: live, color: brush.color, width: brush.width, ...(brush.alpha === undefined ? {} : { alpha: brush.alpha }) }} strength={strength} />
      )}
      {cursor && (
        <g>
          <circle
            className={`ink-cursor${tool === 'eraser' ? ' ink-cursor--eraser' : ' ink-cursor--pen'}`}
            cx={cursor.x}
            cy={cursor.y}
            r={cursorRadius}
          />
          {/* 中心点：圈再小也能一眼看出笔尖落在哪 */}
          <circle className="ink-cursor__dot" cx={cursor.x} cy={cursor.y} r={0.7} />
        </g>
      )}
    </svg>
  );
}
