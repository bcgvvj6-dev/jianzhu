/**
 * 文本层 + 选区。
 * 选择判定一律走「拖拽矩形 × 文本项几何」，不再依赖浏览器原生选区的字符吸附：
 * 原生选区在行间空隙会一路扩到行尾甚至整页末尾，是「只划一点却选中一大片」的根源。
 * 横向按行聚类（自上而下、行内自左向右），竖向按列聚类（右起），见 src/core/selection.ts。
 * 坐标一律换算成归一化页坐标（除以缩放），渲染时再乘回去。
 *
 * 多段选中（D-053）：选区是「片段数组」而不是单个矩形。按住 Ctrl 拖动即在上一次
 * 选区上追加，Ctrl 单击已有片段则取消该段——跨段引用（一词 + 一句）不必拆成两条批注。
 *
 * 跨页选中（B-009/B-015/B-041/B-047）：指针拖到页边界之外时，用命中测试找到相邻页，
 * 在那一页上另算一段。锚点因此存 pages（每页矩形），不再是单页单矩形。
 *
 * 点选与键盘（B-013/B-014）：双击选词、三击选行、Shift 拖动/点选扩选；
 * 拖拽层可聚焦，方向键逐字、上下键逐行，Shift+方向键扩选。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { TextLayer } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  unionRect,
  type HorizontalSelection,
  type Rect,
  type VerticalSelection,
} from '../../core/selection';
import { resolveVertical, selectForMode } from '../../core/verticalDetect';
import { cleanText } from '../../core/text';
import {
  buildPageTextIndex,
  charIndexAt,
  contiguousRangeOf,
  lineNeighbor,
  makePdfAnchor,
  normalizeText,
  rangeBetween,
  readableSlice,
  rectsForRange,
  columnRangeAt,
  rowRangeAt,
  serializeAnchor,
  stepIndex,
  wordRangeAt,
  type PageTextIndex,
} from '../../core/anchor';
import type { OcrPage } from '../../ocr/types';
import { patchItems, type PageTextPatch } from '../../core/textPatch';
import type { PDFDocumentProxy } from './pdfjs';
import { getPageGeom, getPageText, type PageGeom } from './textItems';
import { isPinching, onPinchBegin } from './gestureGate';
import { cursorFor } from '../../core/gesture/tools';
import { hitAny, type Box } from '../../core/gesture/hit-test';
import type { InputTool, VerticalMode } from '../../core/settings';

export interface TextSelectionPayload {
  page: number;
  text: string;
  /** 归一化页坐标（起始页） */
  rects: Rect[];
  /** 序列化后的锚点（含 prefix/suffix，供重定位） */
  anchorJson: string;
  /** 浮动菜单的定位点（视口坐标） */
  at: { x: number; y: number };
  /** 合并了几个选区片段（Ctrl 拖动追加） */
  parts?: number;
  /** 文字来自 OCR：引文可能认错，界面要提示核对 */
  fromOcr?: boolean;
  /** 跨页时覆盖的页数（> 1 即跨页选区） */
  pages?: number;
}


/**
 * 把「逐行拼接」的选区文本换成页面里的**连续**文本（D-118）。
 *
 * 拖动选区是按行取交集的：三行各截一段拼起来，行与行之间被跳过的字不在这个串里。
 * 而页面文本索引是连续的 —— 于是这个串在页面里根本搜不到，每条多行批注刚一建好
 * 就挂着「原位置找不到这段文字」，按引文重定位也无从下手（B-095）。
 * 这里用「选区命中的首字到末字」在索引里取连续切片：引文会连带行首行尾的一小段，
 * 但高亮矩形与位置不变，锚点从此可搜、可重定位。
 */
function contiguousText(index: PageTextIndex | null, picked: HorizontalSelection | VerticalSelection): string {
  if (!index) return picked.text;
  const groups = 'lines' in picked ? picked.lines : picked.columns;
  const bands = groups.map((g) => unionRect(g.items)).filter((band): band is Rect => band !== null);
  const range = contiguousRangeOf(index, bands);
  return range ? readableSlice(index, range.start, range.end) : picked.text;
}

interface Props {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  /** 文字方向模式：`auto` 按本页几何判定，`on` / `off` 是用户明确指定 */
  vertical: VerticalMode;
  onSelect: (payload: TextSelectionPayload) => void;
  /** 浮动菜单打开中：保留命中预览，让用户看清将要标注哪些字 */
  selectionPending?: boolean;
  /** 清空选区（片段被逐个取消到空）时通知父组件收起菜单 */
  onClearSelection?: () => void;
  /** 单击页面（非拖拽）：交给页级处理（用于穿透到高亮块） */
  onClickPage?: (clientX: number, clientY: number) => void;
  /**
   * 这一页的 OCR 结果。有值就用它当文字层——扫描件没有文字层，
   * 识别出的词框与 PDF 自带文本项结构一致，选区、锚点、检索全部照旧。
   */
  ocr?: OcrPage | null;
  /** 文本层补丁：手工补的字与删掉的误认项（D-090） */
  patch?: PageTextPatch | null;
  /**
   * 输入工具（方案 §7 / D-111）：默认手型——命中文字才进选中，空白处拖动平移；
   * 框选工具拖框回调 onBoxRect（新建补字框）；选中工具保持旧的「一按即选」。
   */
  inputTool?: InputTool;
  /** 框选工具拖出的框（归一化点空间矩形），由上层转成补字框 */
  onBoxRect?: (rect: Rect) => void;
  /** 手型下长按页空白（未命中文字）：交给页级「为此页批注」 */
  onLongPressPage?: () => void;
}

interface DragState {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 一次拖拽选中的一段文字与其矩形；跨页时每页各一段 */
interface Segment {
  page: number;
  /** 锚点用的检索文本：页面里的**连续**片段，能被 findInText 找到（D-118） */
  text: string;
  /** 卡片与浮动菜单里显示的引文：用户真正划中的那一小段，不掺行首行尾（B-095 收尾） */
  quote: string;
  rects: Rect[];
}

/** 拖拽位移小于该值（像素）视为点击，不出选区 */
const MIN_DRAG = 3;
/** 两段矩形完全重合（同一处再拖一次）时不算新片段 */
function sameGeometry(a: readonly Rect[], b: readonly Rect[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((r, i) => {
    const o = b[i]!;
    return Math.abs(r.x0 - o.x0) < 0.5 && Math.abs(r.y0 - o.y0) < 0.5 &&
      Math.abs(r.x1 - o.x1) < 0.5 && Math.abs(r.y1 - o.y1) < 0.5;
  });
}

function normalize(d: DragState): Rect {
  return {
    x0: Math.min(d.x0, d.x1),
    y0: Math.min(d.y0, d.y1),
    x1: Math.max(d.x0, d.x1),
    y1: Math.max(d.y0, d.y1),
  };
}

/** 页元素：拖到页外时用命中测试找邻页（跨页选中） */
function pageElementAt(clientX: number, clientY: number, viewRoot: Element | null): HTMLElement | null {
  const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
  const page = hit?.closest?.('.pdf-page') as HTMLElement | null;
  if (!page) return null;
  if (viewRoot && page.closest('.pdf-view') !== viewRoot) return null;
  return page;
}

/** 手型触摸的长按时长：按住这么久不动才算「长按」，挪开就转平移 */
const LONG_PRESS_MS = 500;

/** 长按成立时震一下：Android Chrome 支持，桌面没有 vibrate 就静默跳过 */
function buzz(): void {
  try {
    navigator.vibrate?.(12);
  } catch {
    /* 不支持就算了 */
  }
}

export function PdfTextLayer({
  pdf,
  pageNumber,
  scale,
  vertical,
  onSelect,
  selectionPending,
  onClearSelection,
  onClickPage,
  ocr,
  patch,
  inputTool = 'hand',
  onBoxRect,
  onLongPressPage,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const dragLayerRef = useRef<HTMLDivElement>(null);
  const geomRef = useRef<PageGeom | null>(null);
  const indexRef = useRef<PageTextIndex | null>(null);
  const dragRef = useRef<DragState | null>(null);
  /** 本次拖拽是否为「Ctrl 追加」：在 pointerdown 时定格，避免松手前松开 Ctrl 丢段 */
  const additiveRef = useRef(false);
  /** Shift 拖动 = 从上一次选区的终点继续扩选（B-014） */
  const extendFromRef = useRef<number | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  /** 本页**生效**的文字方向（`auto` 时由几何判定得出），只用于光标与样式类 */
  const [pageVertical, setPageVertical] = useState(vertical === 'on');
  const [preview, setPreview] = useState<Rect[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const segmentsRef = useRef<Segment[]>([]);
  /** 邻页几何（跨页选中时才取） */
  const otherGeom = useRef(new Map<number, PageGeom>());
  /** 邻页预览：只保留一页，够用且不会让界面变成一团 */
  const [foreign, setForeign] = useState<{ page: number; rects: Rect[] } | null>(null);
  /** 键盘光标：anchor 为起点，caret 为当前端 */
  const caretRef = useRef<{ anchor: number; caret: number } | null>(null);
  /** 命中测试用的归一化字形框（0~1），geom 变化时重算一次 */
  const boxesRef = useRef<Box[] | null>(null);
  /** 手型平移：记录按下点、滚动容器初始位置与最近速度（松手后做惯性） */
  const panRef = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    scroller: HTMLElement;
    vx: number;
    vy: number;
    lastX: number;
    lastY: number;
    t: number;
  } | null>(null);
  /** 触摸空白按下：先等 500ms 判断长按（页批注），挪出容差才转平移 */
  const panPendingRef = useRef<{ x: number; y: number; left: number; top: number; scroller: HTMLElement } | null>(null);
  const rafRef = useRef<number | null>(null);
  /** 框选工具拖出的框（屏幕像素） */
  const boxRef = useRef<DragState | null>(null);
  /** 手型长按：定时器与按下点 */
  const pressTimerRef = useRef<number | null>(null);
  const pressFromRef = useRef<{ x: number; y: number } | null>(null);
  /** 这次长按成立时要做什么：空白 = 为此页批注，文字 = 选词 */
  const pressKindRef = useRef<'page' | 'word' | null>(null);
  /** 长按判定期的落点圈（局部像素）：手指按住时屏幕得有点动静 */
  const [pressHint, setPressHint] = useState<{ x: number; y: number } | null>(null);
  /** 手指按下的这一轮由我们接管长按：系统的 contextmenu 不能再弹（否则会多开一个页批注 / 打断拖选） */
  const touchPressRef = useRef(false);

  const keepSegments = useCallback((next: Segment[]) => {
    segmentsRef.current = next;
    setSegments(next);
  }, []);

  // 页面几何：选择判定与锚点上下文共用，按文档缓存
  useEffect(() => {
    let alive = true;
    geomRef.current = null;
    indexRef.current = null;
    if (ocr) {
      // OCR 页用识别结果当文字层，不再等 pdf.js 的（它本来就是空的）
      const items = patchItems(ocr.items, patch);
      const isVertical = resolveVertical(vertical, items);
      geomRef.current = { page: pageNumber, width: ocr.width, height: ocr.height, items };
      indexRef.current = buildPageTextIndex(items, { vertical: isVertical });
      setPageVertical(isVertical);
      boxesRef.current = items.map((i) => ({
        x: i.x0 / ocr.width,
        y: i.y0 / ocr.height,
        w: (i.x1 - i.x0) / ocr.width,
        h: (i.y1 - i.y0) / ocr.height,
      }));
      return () => {
        alive = false;
      };
    }
    void getPageGeom(pdf, pageNumber).then((g) => {
      if (!alive) return;
      const items = patchItems(g.items, patch);
      const isVertical = resolveVertical(vertical, items);
      geomRef.current = { ...g, items };
      indexRef.current = buildPageTextIndex(items, { vertical: isVertical });
      setPageVertical(isVertical);
      boxesRef.current = items.map((i) => ({
        x: i.x0 / g.width,
        y: i.y0 / g.height,
        w: (i.x1 - i.x0) / g.width,
        h: (i.y1 - i.y0) / g.height,
      }));
    });
    return () => {
      alive = false;
    };
  }, [pdf, pageNumber, ocr, patch, vertical]);

  // 渲染 pdf.js 文本层（仅用于显示与无障碍，选择判定不依赖它）
  useEffect(() => {
    let alive = true;
    let layer: TextLayer | null = null;
    if (ocr) {
      // 识别页的原生文本层是空的，不必再取一次；清掉上一次的残留即可
      hostRef.current?.replaceChildren();
      return () => {
        alive = false;
      };
    }
    (async () => {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale });
      const content = await page.getTextContent();
      if (!alive || !hostRef.current) return;
      const container = hostRef.current;
      container.replaceChildren();
      container.style.setProperty('--scale-factor', String(scale));
      container.style.setProperty('--total-scale-factor', String(scale));
      container.style.setProperty('--scale-round-x', '1px');
      container.style.setProperty('--scale-round-y', '1px');
      layer = new TextLayer({ textContentSource: content, container, viewport });
      try {
        await layer.render();
      } catch {
        /* 页面被卸载或取消时忽略 */
      }
    })();
    return () => {
      alive = false;
      layer?.cancel();
    };
  }, [pdf, pageNumber, scale, ocr]);

  /** 组装选区：跨页时每页各存一段矩形；补上 prefix/suffix 并序列化锚点 */
  const emit = useCallback(
    async (segs: Segment[], at: { x: number; y: number }) => {
      if (segs.length === 0) return;
      // 页文本取「已合并补丁」的那一份：prefix/suffix 必须与字符下标同源，
      // 否则补过字的页上锚点上下文会整体错位
      const pageText =
        indexRef.current?.text ??
        (ocr ? buildPageTextIndex(patchItems(ocr.items, patch), { vertical: pageVertical }).text : await getPageText(pdf, pageNumber));
      const ordered = [...segs].sort((a, b) => a.page - b.page);
      // 锚点文本（检索用）与显示引文（用户划中的）是两件事，见 Segment 注释
      const text = cleanText(ordered.map((s) => s.text).join(' '));
      const quote = cleanText(ordered.map((s) => s.quote).join(' '));
      // 上下文用起始页那一段定位：跨页时整体文本在任一页里都不连续
      const startSeg = ordered.find((s) => s.page === pageNumber) ?? ordered[0]!;
      let start = Number.POSITIVE_INFINITY;
      let end = -1;
      let from = 0;
      for (const seg of ordered) {
        if (seg.page !== pageNumber) continue;
        const needle = normalizeText(seg.text);
        if (needle === '') continue;
        const hit = pageText.indexOf(needle, from);
        if (hit < 0) continue;
        start = Math.min(start, hit);
        end = Math.max(end, hit + needle.length);
        from = hit + needle.length;
      }
      const anchor = makePdfAnchor({
        page: startSeg.page,
        rects: startSeg.rects,
        text,
        pageText: startSeg.page === pageNumber ? pageText : undefined,
        range: Number.isFinite(start) && end > start ? { start, end } : undefined,
        spans: ordered.map((s) => ({ page: s.page, rects: s.rects })),
      });
      if (!anchor) return;
      onSelect({
        page: anchor.page,
        text: quote,
        rects: startSeg.rects,
        anchorJson: serializeAnchor(anchor),
        at,
        parts: ordered.length,
        fromOcr: Boolean(ocr),
        pages: anchor.pages?.length ?? 1,
      });
    },
    [pdf, pageNumber, onSelect, ocr, patch, pageVertical],
  );

  const localPoint = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const box = hostRef.current?.getBoundingClientRect();
    if (!box) return { x: 0, y: 0 };
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };

  /** 局部像素坐标是否落在文字上（归一化空间判定，与缩放无关） */
  const overTextAt = (x: number, y: number): boolean => {
    const geom = geomRef.current;
    const boxes = boxesRef.current;
    if (!geom || !boxes || geom.width <= 0 || geom.height <= 0) return false;
    return hitAny({ x: x / scale / geom.width, y: y / scale / geom.height }, boxes);
  };

  const scrollerOf = (): HTMLElement | null => {
    const found = hostRef.current?.closest('.pdf-scroll');
    return found instanceof HTMLElement ? found : null;
  };

  const clearPress = () => {
    if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
    pressFromRef.current = null;
    pressKindRef.current = null;
    setPressHint(null);
  };

  /** 手型光标：命中文字 text、空白 grab、拖动 grabbing（方案 §7.5 第 3 条） */
  const updateCursor = (e: { clientX: number; clientY: number }) => {
    const el = dragLayerRef.current;
    if (!el) return;
    const p = localPoint(e);
    el.style.cursor = pageVertical ? 'crosshair' : cursorFor(inputTool, overTextAt(p.x, p.y), false);
  };

  /** 由拖拽矩形（屏幕像素）算选区（归一化点） */
  const compute = useCallback(
    (d: DragState) => {
      const geom = geomRef.current;
      if (!geom) return null;
      const rect = normalize(d);
      const norm: Rect = { x0: rect.x0 / scale, y0: rect.y0 / scale, x1: rect.x1 / scale, y1: rect.y1 / scale };
      if (norm.x1 - norm.x0 < 0.1 && norm.y1 - norm.y0 < 0.1) return null;
      return selectForMode(geom.items, norm, vertical);
    },
    [scale, vertical],
  );

  /** 邻页上的一段：把视口坐标换算到那一页的归一化坐标再判定 */
  const computeOnPage = useCallback(
    (geom: PageGeom, el: HTMLElement, from: DragState): Segment | null => {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return null;
      const toLocal = (x: number, y: number) => ({
        x: (x - box.left) * (geom.width / box.width),
        y: (y - box.top) * (geom.height / box.height),
      });
      const a = toLocal(from.x0, from.y0);
      const b = toLocal(from.x1, from.y1);
      const norm: Rect = {
        x0: Math.min(a.x, b.x),
        y0: Math.min(a.y, b.y),
        x1: Math.max(a.x, b.x),
        y1: Math.max(a.y, b.y),
      };
      // 邻页上通常是从页首拖进去（或拖到页尾），矩形可能只有一条边：
      // 纵向补满整页，否则窄条判定会一个字都选不中
      if (norm.y1 - norm.y0 < 1) {
        norm.y0 = 0;
        norm.y1 = geom.height;
      }
      const picked = selectForMode(geom.items, norm, vertical);
      if (!picked || picked.text.trim() === '') return null;
      // 邻页也要拿连续文本，否则跨页批注那一半同样搜不到（D-118）
      const index = buildPageTextIndex(geom.items, { vertical: resolveVertical(vertical, geom.items) });
      return {
        page: geom.page,
        text: contiguousText(index, picked),
        quote: picked.text,
        rects: picked.rects,
      };
    },
    [vertical],
  );

  /** 拖到页外：找邻页几何（首次要异步取，取不到就这一帧不预览） */
  const foreignAt = useCallback(
    (e: { clientX: number; clientY: number }) => {
      const viewRoot = hostRef.current?.closest('.pdf-view') ?? null;
      const el = pageElementAt(e.clientX, e.clientY, viewRoot);
      if (!el) return null;
      const page = Number(el.dataset.page ?? '');
      if (!Number.isFinite(page) || page === pageNumber) return null;
      const cached = otherGeom.current.get(page);
      if (cached) return { el, geom: cached };
      void getPageGeom(pdf, page).then((g) => otherGeom.current.set(page, g));
      return null;
    },
    [pdf, pageNumber],
  );

  /**
   * 双指缩放开始：立刻放弃正在进行的手指拖选，并收起浮动菜单。
   * 不做这一步的话，缩放过程中文字层会继续按单指拖选走，松手时弹出一个选区菜单
   * （实测：双指张开后弹出「解释/疑难/衍生」）。
   */
  useEffect(
    () =>
      onPinchBegin(() => {
        dragRef.current = null;
        panRef.current = null;
        panPendingRef.current = null;
        boxRef.current = null;
        clearPress();
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        setDrag(null);
        setPreview([]);
        setForeign(null);
        if (segmentsRef.current.length > 0) keepSegments([]);
        onClearSelection?.();
      }),
    [keepSegments, onClearSelection],
  );

  // 卸载时停掉惯性帧，避免对已卸载的滚动容器继续写值
  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      clearPress();
    },
    [],
  );

  /**
   * 指针被系统取消（浏览器接管了手势 / 手指被别的手势打断）：一律**放弃**这次拖动。
   * 旧实现把它当松手处理，于是被取消的拖选照样弹出一个选区菜单。
   */
  const cancelDrag = () => {
    clearPress();
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    panRef.current = null;
    panPendingRef.current = null;
    boxRef.current = null;
    dragRef.current = null;
    additiveRef.current = false;
    extendFromRef.current = null;
    setDrag(null);
    setPreview([]);
    setForeign(null);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    touchPressRef.current = e.pointerType !== 'mouse';
    if (e.button !== 0) return;
    // 双指缩放期间不接受新的拖选（第二根手指落下时闸门已置位）
    if (isPinching()) return;
    const p = localPoint(e);
    const overText = overTextAt(p.x, p.y);

    // 框选工具：拖框新建补字框，不碰选区（方案 §7.6）
    if (inputTool === 'box') {
      const next = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      boxRef.current = next;
      setDrag(next);
      setPreview([]);
      setForeign(null);
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      return;
    }

    // 手型 + 空白：鼠标立即平移；触摸先等长按（空白长按 = 为此页批注），挪动才转平移
    if (inputTool === 'hand' && !overText) {
      const scroller = scrollerOf();
      if (!scroller) return;
      if (e.pointerType === 'mouse') {
        panRef.current = {
          x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop, scroller,
          vx: 0, vy: 0, lastX: e.clientX, lastY: e.clientY, t: e.timeStamp,
        };
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        (e.currentTarget as HTMLElement).style.cursor = 'grabbing';
        return;
      }
      pressFromRef.current = { x: e.clientX, y: e.clientY };
      pressKindRef.current = 'page';
      setPressHint(p);
      panPendingRef.current = { x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop, scroller };
      pressTimerRef.current = window.setTimeout(() => {
        pressTimerRef.current = null;
        pressFromRef.current = null;
        panPendingRef.current = null;
        pressKindRef.current = null;
        setPressHint(null);
        buzz();
        onLongPressPage?.();
      }, LONG_PRESS_MS);
      return;
    }

    // 手型 + 触摸 + 命中文字：单指不选中，长按才选词（方案 §7.2）；
    // 挪开则与空白处一样转平移 —— 扫描件 / 识别页整页都是字，只认空白就等于整页拖不动
    if (inputTool === 'hand' && e.pointerType !== 'mouse') {
      const scroller = scrollerOf();
      pressFromRef.current = { x: e.clientX, y: e.clientY };
      pressKindRef.current = 'word';
      setPressHint(p);
      panPendingRef.current = scroller
        ? { x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop, scroller }
        : null;
      pressTimerRef.current = window.setTimeout(() => {
        pressTimerRef.current = null;
        const from = pressFromRef.current;
        pressFromRef.current = null;
        panPendingRef.current = null;
        pressKindRef.current = null;
        setPressHint(null);
        if (!from) return;
        buzz();
        void pickAt(from.x, from.y, 'word', false);
        // 长按选中后继续拖 = 扩选：从按下点起一个拖选，松手时按矩形重算
        const start = localPoint({ clientX: from.x, clientY: from.y });
        const next = { x0: start.x, y0: start.y, x1: start.x, y1: start.y };
        dragRef.current = next;
        setDrag(next);
      }, LONG_PRESS_MS);
      return;
    }

    clearPress();
    const additive = e.ctrlKey || e.metaKey;
    additiveRef.current = additive;
    dragLayerRef.current?.focus({ preventScroll: true });
    // 普通拖动 = 重新开始；Ctrl 拖动 = 在已有选区上追加，不清空
    if (!additive && segmentsRef.current.length > 0) {
      keepSegments([]);
      onClearSelection?.();
    }
    // Shift 拖动 = 从上一次选区的末尾继续（有选区时）
    const index = indexRef.current;
    if (e.shiftKey && index && segmentsRef.current.length === 1) {
      const last = segmentsRef.current[0]!;
      if (last.page === pageNumber && last.rects.length > 0) {
        const tail = last.rects[last.rects.length - 1]!;
        extendFromRef.current = charIndexAt(index, (tail.x0 + tail.x1) / 2, (tail.y0 + tail.y1) / 2);
      }
    } else {
      extendFromRef.current = null;
    }
    const next = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    dragRef.current = next;
    setDrag(next);
    setPreview([]);
    setForeign(null);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    // 手型平移：直接改滚动容器，选区逻辑完全不参与
    const pan = panRef.current;
    if (pan) {
      const now = e.timeStamp;
      const dt = Math.max(1, now - pan.t);
      pan.vx = (e.clientX - pan.lastX) / dt;
      pan.vy = (e.clientY - pan.lastY) / dt;
      pan.lastX = e.clientX;
      pan.lastY = e.clientY;
      pan.t = now;
      pan.scroller.scrollLeft = pan.left - (e.clientX - pan.x);
      pan.scroller.scrollTop = pan.top - (e.clientY - pan.y);
      return;
    }
    // 触摸空白的长按判定期：挪出 10px 才转平移（方案 §7.4）
    const pending = panPendingRef.current;
    if (pending) {
      const from = pressFromRef.current;
      if (from && Math.abs(e.clientX - from.x) <= 10 && Math.abs(e.clientY - from.y) <= 10) return;
      clearPress();
      panPendingRef.current = null;
      panRef.current = { ...pending, vx: 0, vy: 0, lastX: e.clientX, lastY: e.clientY, t: e.timeStamp };
      pending.scroller.scrollLeft = pending.left - (e.clientX - pending.x);
      pending.scroller.scrollTop = pending.top - (e.clientY - pending.y);
      return;
    }
    // 框选工具：画框即可，松手才建
    const boxDrag = boxRef.current;
    if (boxDrag) {
      const p = localPoint(e);
      const next = { ...boxDrag, x1: p.x, y1: p.y };
      boxRef.current = next;
      setDrag(next);
      return;
    }
    // 长按判定期：手指挪出容差就不是长按（方案 §7.4）
    if (pressTimerRef.current !== null && pressFromRef.current) {
      const from = pressFromRef.current;
      if (Math.abs(e.clientX - from.x) > 10 || Math.abs(e.clientY - from.y) > 10) clearPress();
      return;
    }
    if (!dragRef.current) {
      if (inputTool === 'hand') updateCursor(e);
      return;
    }
    if (isPinching()) {
      dragRef.current = null;
      setDrag(null);
      setPreview([]);
      return;
    }
    const p = localPoint(e);
    const next = { ...dragRef.current, x1: p.x, y1: p.y };
    dragRef.current = next;
    setDrag(next);
    const own = compute(next);
    setPreview(own ? own.rects : []);
    const other = foreignAt(e);
    if (!other) {
      setForeign(null);
      return;
    }
    const seg = computeOnPage(other.geom, other.el, next);
    setForeign(seg ? { page: seg.page, rects: seg.rects } : null);
  };

  // 菜单关闭 → 清掉预览与已选片段
  useEffect(() => {
    if (selectionPending) return;
    setPreview([]);
    setForeign(null);
    caretRef.current = null;
    if (segmentsRef.current.length > 0) {
      segmentsRef.current = [];
      setSegments([]);
    }
  }, [selectionPending]);

  const finishDrag = async (e: React.PointerEvent) => {
    // 手型平移收尾：光标复位 + 惯性（速度衰减 0.92/帧，方案 §7.4）
    const pan = panRef.current;
    if (pan) {
      panRef.current = null;
      updateCursor(e);
      let vx = pan.vx;
      let vy = pan.vy;
      if (Math.abs(vx) > 0.02 || Math.abs(vy) > 0.02) {
        let last = performance.now();
        const step = (now: number) => {
          const dt = Math.min(32, now - last);
          last = now;
          vx *= 0.92;
          vy *= 0.92;
          pan.scroller.scrollLeft -= vx * dt;
          pan.scroller.scrollTop -= vy * dt;
          rafRef.current = Math.abs(vx) > 0.01 || Math.abs(vy) > 0.01 ? requestAnimationFrame(step) : null;
        };
        rafRef.current = requestAnimationFrame(step);
      }
      return;
    }
    // 触摸空白按下后没挪动也没到长按时长：算单击
    if (panPendingRef.current) {
      panPendingRef.current = null;
      clearPress();
      onClickPage?.(e.clientX, e.clientY);
      return;
    }
    // 框选收尾：太小的框不算（手抖不该建出一个针尖大的补字框）
    const boxDrag = boxRef.current;
    if (boxDrag) {
      boxRef.current = null;
      setDrag(null);
      const rect = normalize(boxDrag);
      if (rect.x1 - rect.x0 >= 6 && rect.y1 - rect.y0 >= 6) {
        onBoxRect?.({
          x0: rect.x0 / scale,
          y0: rect.y0 / scale,
          x1: rect.x1 / scale,
          y1: rect.y1 / scale,
        });
      }
      return;
    }
    // 手型触摸的短按：长按没到时间，按点击处理
    if (pressTimerRef.current !== null) {
      clearPress();
      onClickPage?.(e.clientX, e.clientY);
      return;
    }
    const current = dragRef.current;
    const additive = additiveRef.current;
    const extendFrom = extendFromRef.current;
    extendFromRef.current = null;
    dragRef.current = null;
    additiveRef.current = false;
    setDrag(null);
    setForeign(null);
    if (!current) return;
    const picked = compute(current);
    const moved = Math.abs(current.x1 - current.x0) < MIN_DRAG && Math.abs(current.y1 - current.y0) < MIN_DRAG;

    // 邻页那一段（松手位置不在本页时）
    const other = foreignAt(e);
    const otherSeg = other ? computeOnPage(other.geom, other.el, current) : null;

    if (!picked || picked.text.trim() === '') {
      setPreview([]);
      if (otherSeg) {
        const base = additive ? segmentsRef.current : [];
        keepSegments([...base.filter((s) => s.page !== otherSeg.page), otherSeg]);
        await emit([...base, otherSeg], { x: e.clientX, y: e.clientY });
        return;
      }
      if (moved) return;
      // Ctrl 单击已选片段 = 取消这一段
      if (additive && segmentsRef.current.length > 0) {
        const box = hostRef.current?.getBoundingClientRect();
        if (box) {
          const x = (e.clientX - box.left) / scale;
          const y = (e.clientY - box.top) / scale;
          const next = segmentsRef.current.filter(
            (seg) => !seg.rects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1),
          );
          if (next.length !== segmentsRef.current.length) {
            keepSegments(next);
            if (next.length === 0) onClearSelection?.();
            else await emit(next, { x: e.clientX, y: e.clientY });
            return;
          }
        }
      }
      // 位移过小或没选中任何字 → 视为单击
      onClickPage?.(e.clientX, e.clientY);
      return;
    }

    // 菜单用视口坐标（position: fixed）
    const at = { x: e.clientX, y: e.clientY };
    let base = additive ? segmentsRef.current : [];
    let segment: Segment = {
      page: pageNumber,
      text: contiguousText(indexRef.current, picked),
      quote: picked.text,
      rects: picked.rects,
    };
    // Shift 拖动：把上一次的终点与本次落点连成一段
    if (extendFrom !== null && indexRef.current) {
      const ended = charIndexAt(indexRef.current, (picked.rects[0]?.x0 ?? 0) + 0.5, (picked.rects[0]?.y0 ?? 0) + 0.5);
      if (ended >= 0) {
        const range = rangeBetween(extendFrom, ended);
        const rects = rectsForRange(indexRef.current, range.start, range.end);
        const shifted = readableSlice(indexRef.current, range.start, range.end);
        segment = { page: pageNumber, text: shifted, quote: shifted, rects };
        base = segmentsRef.current.filter((s) => s.page !== pageNumber);
      }
    }
    const next = [...base.filter((s) => !(s.page === segment.page && sameGeometry(s.rects, segment.rects))), segment];
    if (otherSeg) next.push(otherSeg);
    keepSegments(next);
    await emit(next, at);
  };

  /** 点选（双击选词 / 三击选行）与 Shift 扩选 */
  const pickAt = async (clientX: number, clientY: number, kind: 'word' | 'row', shift: boolean) => {
    const index = indexRef.current;
    if (!index) return;
    const p = localPoint({ clientX, clientY });
    const x = p.x / scale;
    const y = p.y / scale;
    const base = charIndexAt(index, x, y);
    if (base < 0) return;
    // 竖排页的「一行」是一列（P2-3）：三击若还按 y 取横带，会把几列不相干的字连成一段
    const lineRange = pageVertical ? columnRangeAt : rowRangeAt;
    let range = kind === 'word' ? wordRangeAt(index, x, y) : lineRange(index, x, y);
    if (!range) return;
    const last = segmentsRef.current.filter((s) => s.page === pageNumber).pop();
    if (shift && last && last.rects.length > 0) {
      const tail = last.rects[last.rects.length - 1]!;
      const from = charIndexAt(index, (tail.x0 + tail.x1) / 2, (tail.y0 + tail.y1) / 2);
      if (from >= 0) range = rangeBetween(from, base);
    }
    const rects = rectsForRange(index, range.start, range.end);
    if (rects.length === 0) return;
    const picked = readableSlice(index, range.start, range.end);
    const segment: Segment = { page: pageNumber, text: picked, quote: picked, rects };
    const baseSegs = segmentsRef.current.filter((s) => s.page !== pageNumber);
    const next = [...baseSegs, segment];
    keepSegments(next);
    caretRef.current = { anchor: base, caret: base };
    await emit(next, { x: clientX, y: clientY });
    // 双击后仍要能按 Shift+方向键扩选：把焦点留在拖拽层
    dragLayerRef.current?.focus({ preventScroll: true });
  };

  const pickRange = (e: React.MouseEvent, kind: 'word' | 'row') => {
    void pickAt(e.clientX, e.clientY, kind, e.shiftKey);
  };

  /** 键盘选择：方向键移动光标，Shift+方向键扩选（B-013/B-014） */
  const onKeyDown = async (e: React.KeyboardEvent) => {
    const index = indexRef.current;
    if (!index || index.text.length === 0) return;
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const caret = caretRef.current;
    let current = caret?.caret ?? -1;
    if (current < 0) {
      // 还没有光标：先落一个，再**接着走一次移动**。
      // 识别页没有 DOM 文字层（也就没有原生 caret），旧实现在这里直接 return，
      // 于是第一下 Shift+方向键只落光标、不出选区，用户看到的就是「按了没反应」（P1-3）。
      // 不按 Shift 时仍只落光标，保持「第一次按键只是定位」的手感。
      // Shift 的落点按方向挑：向上/Home 从页尾反选，其余从页首正选。
      const start = e.shiftKey && (e.key === 'ArrowUp' || e.key === 'Home') ? index.text.length - 1 : 0;
      caretRef.current = { anchor: start, caret: start };
      if (!e.shiftKey) return;
      current = start;
    }
    let next = current;
    if (e.key === 'ArrowLeft') next = stepIndex(index, current, -1);
    else if (e.key === 'ArrowRight') next = stepIndex(index, current, 1);
    else if (e.key === 'ArrowUp') next = lineNeighbor(index, current, -1);
    else if (e.key === 'ArrowDown') next = lineNeighbor(index, current, 1);
    else if (e.key === 'Home' || e.key === 'End') {
      // 竖排页的「行首 / 行尾」是一列的首 / 尾（P2-3）
      const cx = (index.rects[current]!.x0 + index.rects[current]!.x1) / 2;
      const cy = (index.rects[current]!.y0 + index.rects[current]!.y1) / 2;
      const line = pageVertical ? columnRangeAt(index, cx, cy) : rowRangeAt(index, cx, cy);
      next = e.key === 'Home' ? line?.start ?? 0 : (line?.end ?? index.text.length) - 1;
    }
    // 冷状态刚落的那个光标：`caret` 是 null，锚点取 current（= 刚落下的起点）
    const anchor = e.shiftKey ? (caret?.anchor ?? current) : next;
    caretRef.current = { anchor, caret: next };
    if (!e.shiftKey) {
      // 不按 Shift 只是移动光标：清掉选区，避免留下一条对不上的高亮
      if (segmentsRef.current.length > 0) {
        keepSegments([]);
        onClearSelection?.();
      }
      return;
    }
    const range = rangeBetween(anchor, next);
    const rects = rectsForRange(index, range.start, range.end);
    if (rects.length === 0) return;
    const picked = readableSlice(index, range.start, range.end);
    const segment: Segment = { page: pageNumber, text: picked, quote: picked, rects };
    keepSegments([...segmentsRef.current.filter((s) => s.page !== pageNumber), segment]);
    const box = hostRef.current?.getBoundingClientRect();
    const first = rects[0]!;
    await emit([segment], {
      x: (box?.left ?? 0) + ((first.x0 + first.x1) / 2) * scale,
      y: (box?.top ?? 0) + first.y1 * scale,
    });
  };

  /** 已选片段 + 本次拖动预览，一起显示（邻页的那一段也画出来，跨页才看得见） */
  const hits = [...segments.filter((s) => s.page === pageNumber).flatMap((s) => s.rects), ...preview];
  const crossing = Boolean(foreign && foreign.page !== pageNumber);

  return (
    <>
      <div ref={hostRef} className="textLayer" aria-hidden={false} />
      <div
        ref={dragLayerRef}
        className={`pdf-drag-layer pdf-drag-layer--${inputTool}${pageVertical ? ' pdf-drag-layer--vertical' : ''}`}
        tabIndex={0}
        role="application"
        aria-label={
          inputTool === 'box'
            ? '框选：拖一个框新建补字框'
            : inputTool === 'hand'
              ? '手型：鼠标划到字上即选中，空白处拖动平移；手指长按选中，单指拖动平移'
              : '选中：拖选文字；双击选词、三击选行；方向键移动，Shift+方向键扩选'
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => void finishDrag(e)}
        onPointerCancel={(e) => {
          // 鼠标的 pointercancel 多半是浏览器起原生拖放（拖的是刚选中的字），
          // 按松手处理；手指 / 笔被系统手势打断才是真放弃（D-134）
          if (e.pointerType === 'mouse') void finishDrag(e);
          else cancelDrag();
        }}
        onDragStart={(e) => e.preventDefault()}
        onContextMenu={(e) => {
          // 手指长按已经由 500ms 判定接管（选词 / 为此页批注），系统的菜单不能再弹一遍
          if (!touchPressRef.current) return;
          e.preventDefault();
          e.stopPropagation();
        }}
        onDoubleClick={(e) => void pickRange(e, 'word')}
        onClick={(e) => {
          // 三击选行必须走 click：Chromium 的 dblclick 只在第二下触发且 detail 恒为 2，
          // 挂在 onDoubleClick 上的 `e.detail >= 3` 永远进不去（B-122，实测三击 0 段）。
          if (e.detail >= 3) void pickRange(e, 'row');
        }}
        onKeyDown={(e) => void onKeyDown(e)}
      >
        {hits.map((r, i) => (
          <div
            key={i}
            className="pdf-hit"
            style={{
              left: r.x0 * scale,
              top: r.y0 * scale,
              width: (r.x1 - r.x0) * scale,
              height: (r.y1 - r.y0) * scale,
            }}
          />
        ))}
        {drag && hits.length === 0 && !crossing && (
          <div
            className={`pdf-drag-marquee${inputTool === 'box' ? ' pdf-drag-marquee--box' : ''}`}
            style={{
              left: Math.min(drag.x0, drag.x1),
              top: Math.min(drag.y0, drag.y1),
              width: Math.abs(drag.x1 - drag.x0),
              height: Math.abs(drag.y1 - drag.y0),
            }}
          />
        )}
        {crossing && (
          <div className="pdf-drag-hint" aria-hidden="true">已选到相邻页</div>
        )}
        {pressHint && (
          <div
            className="pdf-press-ring"
            style={{ left: pressHint.x, top: pressHint.y }}
            aria-hidden="true"
          />
        )}
      </div>
    </>
  );
}
