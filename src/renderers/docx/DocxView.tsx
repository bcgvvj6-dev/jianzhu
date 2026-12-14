/**
 * DOCX 阅读视图：foliate-js（Web Component）的 React 包装层。
 *
 * 为什么需要包装层：foliate 的 `View` 是非 React 的 CustomElement，
 * 自己管理 iframe 与滚动模型。这里只做三件事——挂载/销毁、把 CustomEvent 翻成回调、
 * 把 React 的 props 存进 ref 供事件处理器读取（避免重开书）。
 *
 * 坐标与锚点：选区一律经 `view.getCFI()` 转成 EPUB CFI 存库（D-029），
 * CFI 失效时用 prefix+text+suffix 在节文本里回退（core/docx.ts 的 relocateCfiAnchor）。
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { View, makeBook } from 'foliate-js/view.js';
import { Overlayer } from 'foliate-js/overlayer.js';
import { CATEGORIES, type Annotation } from '../../core/annotations';
import { makeCfiAnchor, normalizeText, parseAnchor, serializeAnchor, type Anchor, type CfiTextAnchor } from '../../core/anchor';
import { relocateCfiAnchor, tocIndexAt, type DocxBlock, type TocEntry } from '../../core/docx';
import { FONT_SIZE_MAX, FONT_SIZE_MIN, type ReaderSettings } from '../../core/settings';
import { distance, fontStep, limitGestureZoom, pinchZoom } from '../../core/gesture/zoom';
import {
  EMPTY_WHEEL_BURST_STATE,
  FIRST_FRAME_HOLD_MS,
  flushHeldFrame,
  planWheelFrame,
  type BurstFrame,
  type WheelBurst,
} from '../../core/gesture/wheelBurst';
import { getPlatform, type DocumentRecord } from '../../platform';
import { readColorToken } from '../../app/theme';
import { convertDocx, loadDocxContent } from '../../platform/docxConvert';
import { buildDocxEpub, epubSizes, epubStyle } from './buildEpub';
import { patchPaginatorRender } from './foliatePatch';
import { blockOf, buildNormalizedTextMap, contextAroundRange, rangeFromOffsets, textRangeOf } from './domText';

/**
 * 正文字体的绝对 URL（D-093）：DOCX 渲染在 blob: iframe 里，相对路径没有可靠的基准，
 * 只有基于 document.baseURI 算出来的绝对地址在浏览器（http://localhost:5173）与
 * Tauri（tauri://localhost）下都能命中 public/fonts 里的字体文件。
 */
function docFontUrl(): string | undefined {
  try {
    return new URL('fonts/kinghwa-oldsong.woff2', document.baseURI).href;
  } catch {
    return undefined;
  }
}

export interface DocxSelectionPayload {
  text: string;
  /** 序列化后的 CFI 锚点 */
  anchorJson: string;
  /** 仅用于菜单文案；DOCX 无真实页码，取 0 表示不适用 */
  page: number;
  at: { x: number; y: number };
  /** 选区所在段落 id（目录「以选中文字设标题」用） */
  blockId: string | null;
}

export interface DocxProgress {
  /** 0–100 */
  percent: number;
  /** 当前位置所属目录项序号 */
  tocIndex: number | null;
  cfi: string | null;
}

export interface DocxViewHandle {
  /** 跳到批注锚点：先试 CFI，失败按文本回退；成功返回 true */
  jumpToAnchor: (anchor: Anchor) => Promise<boolean>;
  jumpToToc: (entry: TocEntry) => Promise<void>;
  /** 当前选区所在段落 id（无选区返回 null） */
  selectionBlockId: () => string | null;
  /** 当前选区文字（无选区返回空串） */
  selectionText: () => string;
}

interface Props {
  doc: DocumentRecord;
  settings: ReaderSettings;
  toc: readonly TocEntry[];
  annotations: readonly Annotation[];
  onSelect: (payload: DocxSelectionPayload) => void;
  onOpenAnnotation: (annotation: Annotation) => void;
  onProgress: (progress: DocxProgress) => void;
  /** 段落块（供目录编辑按正则识别） */
  onBlocks?: (blocks: DocxBlock[]) => void;
  /** 手势缩放（触控板捏合 / 双指 / Ctrl+滚轮）改字号：DOCX 没有缩放比例，只有磅值（D-116） */
  onFontSize?: (size: number) => void;
}

/**
 * 按「节 + 锚点」定位必须走 renderer：View.goTo 只接受页码/CFI/href，
 * 传对象会被当成 href 去 split。直接调 paginator.goTo 可传函数锚点。
 */
async function goToResolved(
  view: View,
  index: number,
  anchor: (docEl: Document) => Range | Element | number,
): Promise<void> {
  await view.renderer?.goTo?.({ index, anchor });
}

/** 方向键 / PageUp / PageDown / 空格翻页；rtl 下左右互换 */
function handleNavKey(event: KeyboardEvent, view: View | null, rtl: boolean): void {
  if (!view) return;
  const target = event.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
  const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
  if (event.key === forward || event.key === 'ArrowDown' || event.key === 'PageDown' || event.key === ' ') {
    event.preventDefault();
    void view.next();
  } else if (event.key === backward || event.key === 'ArrowUp' || event.key === 'PageUp') {
    event.preventDefault();
    void view.prev();
  }
}

/** foliate 的 getContents 在 renderer 上（View 只转发事件），统一从这里取 */
function contentsOf(view: View | null): { index: number; doc: Document; overlayer: unknown }[] {
  return view?.renderer?.getContents() ?? [];
}

const PULSE_KEY = '__jianzhu_pulse__';
const PULSE_MS = 1500;
/** 跳转脉冲色：落进 foliate 的 iframe，取不到外层的自定义属性，只能运行时取值 */
const pulseColor = () => readColorToken('--gold-pulse');
const SELECTION_DELAY = 0;

function cfiOf(annotation: Annotation): string | null {
  const anchor = parseAnchor(annotation.anchorJson);
  return anchor?.kind === 'cfi' ? anchor.cfi : null;
}

/**
 * 用 CFI 画高亮；CFI 失效（文档被重新转换、分节变化）时按 prefix+text+suffix
 * 回退定位，直接画在算出的 Range 上——否则批注会「静默消失」，用户以为丢了。
 */
async function drawAnnotation(view: View, annotation: Annotation): Promise<void> {
  const cfi = cfiOf(annotation);
  if (!cfi) return;
  try {
    await view.addAnnotation({ value: cfi });
    return;
  } catch {
    /* 落到文本回退 */
  }
  const anchor = parseAnchor(annotation.anchorJson);
  if (!anchor || anchor.kind !== 'cfi') return;
  const located = await locate(view, anchor);
  if (!located) return;
  const overlayer = contentsOf(view).find((c) => c.index === located.index)?.overlayer;
  if (overlayer instanceof Overlayer) {
    overlayer.add(cfi, located.range, Overlayer.highlight, { color: CATEGORIES[annotation.category].color });
  }
}

/** 由 tocItem.href（text/doc.xhtml#h-3）取锚点 id */
function anchorIdOfHref(href: string | undefined): string | null {
  if (!href) return null;
  const hash = href.indexOf('#');
  return hash >= 0 ? href.slice(hash + 1) : null;
}

export const DocxView = forwardRef<DocxViewHandle, Props>(function DocxView(
  { doc, settings, toc, annotations, onSelect, onOpenAnnotation, onProgress, onBlocks, onFontSize },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /**
   * 手势缩放的字号草稿（D-116）：捏合过程中只改这一份，抬手（滚轮停顿 260ms）才提交进设置。
   * 不直接写 settings 的原因与 PDF 的 zoomDraft 相同——逐帧落库既慢，又会让「自动保存」闪。
   */
  const [fontDraft, setFontDraft] = useState<number | null>(null);
  /**
   * 草稿只在「设置还没跟上」时存在（D-117）。
   * 提交后 props.settings.fontSize 就会变成同一个值，此时必须把草稿清空——
   * 否则草稿永远压着 props，用户接着拖左下角缩放条会发现「拖了没反应」。
   */
  useEffect(() => {
    if (fontDraft !== null && Math.abs(settings.fontSize - fontDraft) < 0.5) setFontDraft(null);
  }, [settings.fontSize, fontDraft]);

  // 事件处理器读取最新 props，避免因 props 变化重开整本书
  const docRef = useRef(doc);
  docRef.current = doc;
  /** 生效设置 = props.settings + 手势草稿的字号；所有读设置的处理器都走这一份 */
  const effective = fontDraft === null ? settings : { ...settings, fontSize: fontDraft };
  const settingsRef = useRef(effective);
  settingsRef.current = effective;
  const onFontSizeRef = useRef(onFontSize);
  onFontSizeRef.current = onFontSize;
  const tocRef = useRef(toc);
  tocRef.current = toc;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onOpenRef = useRef(onOpenAnnotation);
  onOpenRef.current = onOpenAnnotation;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onBlocksRef = useRef(onBlocks);
  onBlocksRef.current = onBlocks;

  /** 已挂到 overlayer 的批注 CFI，用于增删同步 */
  const drawnRef = useRef<Set<string>>(new Set());
  /** 重建视图前记下位置，重建后恢复 */
  const lastCfiRef = useRef<string | null>(null);
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWheelRef = useRef(0);
  /** 已写入 iframe 的样式文本，避免重复 setStyles（见下方 effect 注释） */
  const appliedStyleRef = useRef(epubStyle(settings, docFontUrl()));

  /** 所有影响排版的设置；变化时重排当前节（不销毁 view，避免 foliate 拆卸竞态） */
  const settingsKey = [
    settings.vertical === 'on' ? 'v' : 'h',
    settings.direction,
    settings.mode,
    settings.theme,
    effective.fontSize,
    settings.lineHeight,
    settings.zoom,
  ].join('|');

  useEffect(() => () => {
    if (pulseTimer.current !== null) clearTimeout(pulseTimer.current);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    let view: View | null = null;
    let disposed = false;
    drawnRef.current = new Set();

    /**
     * 拆视图：只做一次，且容忍 foliate 的空句柄（D-081）。
     * `Paginator.destroy()` 直接调内部 `#view.destroy()`，而 `#view` 要等首次
     * render 才建立——`open()` 返回后、`init()` 之前被关掉就会抛
     * 「Cannot read properties of undefined (reading 'destroy')」。
     * 同一次卸载有两个出口（提前放弃 + rAF 收尾），第二次 close 必然撞上空句柄，
     * 而那个出口在 rAF 回调里、抛出去就是未捕获错误。故：只关一次，关的时候兜住。
     */
    const dispose = (target: View) => {
      if (disposed) return;
      disposed = true;
      try {
        target.close();
      } catch {
        /* 内部视图尚未建立，没有可释放的渲染资源 */
      }
      target.remove();
    };
    setLoading(true);
    setError(null);

    const addAllAnnotations = () => {
      if (!view) return;
      const wanted = new Set<string>();
      for (const annotation of annotationsRef.current) {
        const cfi = cfiOf(annotation);
        if (!cfi) continue;
        wanted.add(cfi);
        void drawAnnotation(view, annotation);
      }
      drawnRef.current = wanted;
    };

    const currentDoc = (): Document | null => contentsOf(view)[0]?.doc ?? null;

    const handleSelect = () => {
      const docEl = currentDoc();
      if (!docEl || !view) return;
      const selection = docEl.getSelection?.() ?? docEl.defaultView?.getSelection() ?? null;
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      // 三击/整段选中会给出「元素偏移」的 Range，直接算 CFI 会退化成点（无法高亮、跳转不准）
      const range = textRangeOf(selection.getRangeAt(0));
      const text = normalizeText(selection.toString()) === '' ? '' : selection.toString().trim();
      if (text === '') return;
      const index = contentsOf(view)[0]?.index ?? 0;
      let cfi: string;
      try {
        cfi = view.getCFI(index, range);
      } catch {
        return;
      }
      const { prefix, suffix } = contextAroundRange(range, 30);
      const anchor = makeCfiAnchor(cfi, text, prefix, suffix);
      const frame = docEl.defaultView?.frameElement as HTMLElement | null;
      const frameRect = frame?.getBoundingClientRect();
      const rect = range.getBoundingClientRect();
      const block = blockOf(range.startContainer);
      onSelectRef.current({
        text,
        anchorJson: serializeAnchor(anchor),
        page: 0,
        at: {
          x: (frameRect?.left ?? 0) + rect.left + rect.width / 2,
          y: (frameRect?.top ?? 0) + rect.bottom,
        },
        blockId: block?.id || null,
      });
    };

    const onPointerUp = () => {
      // 等浏览器结算完选区（触屏与鼠标结算时机不同）
      window.setTimeout(handleSelect, SELECTION_DELAY);
    };

    /** 双指捏合（触屏 / Android）：与 PDF 的手势同一套数学，作用于字号 */
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const [a, b] = event.touches;
      touchBase = settingsRef.current.fontSize;
      touchStartDist = distance({ x: a.clientX, y: a.clientY }, { x: b.clientX, y: b.clientY });
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 2 || !(touchStartDist > 0)) return;
      event.preventDefault();
      const [a, b] = event.touches;
      const now = distance({ x: a.clientX, y: a.clientY }, { x: b.clientX, y: b.clientY });
      const raw = pinchZoom(touchBase, now / touchStartDist, FONT_SIZE_MIN, FONT_SIZE_MAX);
      previewFont(limitGestureZoom(touchBase, raw));
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) touchStartDist = 0;
    };

    /**
     * 手势缩放只改字号草稿（D-116 / D-117）：rAF 合并、停顿 260ms 才提交。
     * 为什么必须合并：每改一次字号 foliate 就要重排当前节，触控板一帧一个事件，
     * 逐帧重排会让捏合变成幻灯片。合并后一帧最多一次。
     */
    let fontRaf: number | null = null;
    let fontPending: number | null = null;
    let fontCommit: ReturnType<typeof setTimeout> | null = null;
    /** 浮点累积：18 磅 ×1.005 = 18.09，每帧取整就永远停在 18（「捏不动」的真身） */
    let fontWheelExact = 0;
    let fontWheelBase = 0;
    /** 这一串 wheel 的帧编排：第一帧先按住等第二帧判设备，认定后整串锁定（D-134） */
    let fontBurst: WheelBurst = EMPTY_WHEEL_BURST_STATE;
    let fontHold: ReturnType<typeof setTimeout> | null = null;
    let touchBase = 0;
    let touchStartDist = 0;

    const flushFontCommit = () => {
      fontCommit = null;
      if (fontPending !== null) onFontSizeRef.current?.(fontPending);
      // 一串手势结束：下一次捏合重新取基线，否则限幅会一直相对旧基线
      fontWheelBase = 0;
      fontWheelExact = 0;
      fontBurst = EMPTY_WHEEL_BURST_STATE;
    };

    const applyFontFrames = (frames: BurstFrame[]) => {
      for (const frame of frames) {
        const step = fontStep(
          fontWheelExact,
          frame.deltaY,
          frame.deltaMode,
          frame.gapMs,
          FONT_SIZE_MIN,
          FONT_SIZE_MAX,
          frame.forceTrackpad,
        );
        fontWheelExact = limitGestureZoom(fontWheelBase, step.size);
      }
      if (frames.length > 0) previewFont(fontWheelExact);
    };

    const previewFont = (size: number) => {
      const clamped = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(size)));
      fontPending = clamped;
      if (fontRaf === null) {
        fontRaf = requestAnimationFrame(() => {
          fontRaf = null;
          if (fontPending !== null) setFontDraft(fontPending);
        });
      }
      if (fontCommit !== null) clearTimeout(fontCommit);
      fontCommit = setTimeout(flushFontCommit, 260);
    };

    /** 滚轮：iframe 自己吃掉了 wheel，必须在这里转发给 foliate（它没有内置滚轮支持） */
    const onWheel = (event: WheelEvent) => {
      if (!view) return;

      /**
       * Ctrl / meta + 滚轮 = 触控板捏合（浏览器就是这么派发的）。
       * 这里原先是无条件 preventDefault 后当翻页，于是「捏一下」等于「翻一页」——
       * B-094 报的就是这个。iframe 的 wheel 不跨 document 冒泡，父层的 usePinchZoom 收不到，
       * 所以只能在这一层自己改字号。
       */
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const stamp = event.timeStamp || performance.now();
        if (!fontBurst.active) {
          fontWheelBase = settingsRef.current.fontSize;
          fontWheelExact = fontWheelBase;
        }
        const planned = planWheelFrame(fontBurst, event.deltaY, event.deltaMode, stamp);
        fontBurst = planned.burst;
        if (planned.frames.length > 0) {
          if (fontHold !== null) clearTimeout(fontHold);
          fontHold = null;
          applyFontFrames(planned.frames);
          return;
        }
        // 第一帧按住：等第二帧来判设备；等不到就按孤立事件（鼠标滚轮）补上
        if (fontHold !== null) clearTimeout(fontHold);
        fontHold = setTimeout(() => {
          fontHold = null;
          const flushed = flushHeldFrame(fontBurst);
          fontBurst = flushed.burst;
          applyFontFrames(flushed.frames);
        }, FIRST_FRAME_HOLD_MS);
        return;
      }

      event.preventDefault();
      const now = Date.now();
      if (now - lastWheelRef.current < 120) return;
      lastWheelRef.current = now;
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX)
        ? event.deltaY
        : (settingsRef.current.direction === 'rtl' ? -event.deltaX : event.deltaX);
      if (delta === 0) return;
      const distance = Math.min(1600, Math.max(160, Math.abs(delta) * 2));
      if (delta > 0) void view.next(distance);
      else void view.prev(distance);
    };

    const handleLoad = (event: Event) => {
      const detail = (event as CustomEvent<{ doc: Document }>).detail;
      const docEl = detail.doc;
      docEl.addEventListener('pointerup', onPointerUp);
      docEl.addEventListener('touchend', onPointerUp);
      docEl.addEventListener('touchstart', onTouchStart, { passive: true });
      docEl.addEventListener('touchmove', onTouchMove, { passive: false });
      docEl.addEventListener('touchend', onTouchEnd, { passive: true });
      docEl.addEventListener('wheel', onWheel, { passive: false });
      // 焦点在 iframe 内时键盘事件不会冒泡到父窗口，必须单独挂
      docEl.addEventListener('keydown', (e) => handleNavKey(e, view, settingsRef.current.direction === 'rtl'));
      // 节重新加载后样式表会丢（EPUB 里的 style.css 是构建时的快照），这里补上当前设置
      applyDocStyle(docEl, epubStyle(settingsRef.current, docFontUrl()));
      addAllAnnotations();
    };

    const handleRelocate = (event: Event) => {
      const detail = (event as CustomEvent<{ fraction?: number; cfi?: string; tocItem?: { href?: string } }>).detail;
      if (detail.cfi) lastCfiRef.current = detail.cfi;
      // 翻页模式的 fraction 是「第几栏」，短文档只有 1 栏时恒为 1；改用 page/pages 更直观
      const renderer = view?.renderer;
      const page = renderer?.page;
      const pages = renderer?.pages;
      const fraction = typeof detail.fraction === 'number' ? detail.fraction : 0;
      const percent = page !== undefined && pages !== undefined && pages > 1
        ? ((page - 1) / (pages - 1)) * 100
        : fraction * 100;
      const anchorId = anchorIdOfHref(detail.tocItem?.href);
      onProgressRef.current({
        percent: Math.max(0, Math.min(100, Math.round(percent))),
        tocIndex: tocIndexAt(tocRef.current, anchorId),
        cfi: detail.cfi ?? null,
      });
    };

    const handleDraw = (event: Event) => {
      const detail = (event as CustomEvent<{
        draw: (fn: typeof Overlayer.highlight, options?: { color?: string }) => void;
        annotation: { value: string };
      }>).detail;
      const annotation = annotationsRef.current.find((a) => cfiOf(a) === detail.annotation.value);
      const color = annotation ? CATEGORIES[annotation.category].color : CATEGORIES.explain.color;
      detail.draw(Overlayer.highlight, { color });
    };

    const handleShow = (event: Event) => {
      const detail = (event as CustomEvent<{ value: string }>).detail;
      const annotation = annotationsRef.current.find((a) => cfiOf(a) === detail.value);
      if (annotation) onOpenRef.current(annotation);
    };

    const applyLayout = (target: View) => {
      const renderer = target.renderer;
      if (!renderer) return;
      const sizes = epubSizes(settingsRef.current);
      renderer.setAttribute('flow', settingsRef.current.mode === 'paged' ? 'paginated' : 'scrolled');
      renderer.setAttribute('gap', '7%');
      renderer.setAttribute('margin', '48px');
      renderer.setAttribute('max-inline-size', `${sizes.inline}px`);
      renderer.setAttribute('max-block-size', `${sizes.block}px`);
      renderer.setAttribute('max-column-count', '1');
    };

    const open = async () => {
      try {
        const bytes = await (await getPlatform()).readDocumentBytes(docRef.current);
        const content = await loadDocxContent(docRef.current.id, () => convertDocx(bytes));
        if (!alive) return;
        onBlocksRef.current?.(content.blocks);
        const blob = await buildDocxEpub({
          html: content.html,
          title: docRef.current.title,
          toc: tocRef.current,
          settings: settingsRef.current,
          fontUrl: docFontUrl(),
        });
        if (!alive) return;
        const book = await makeBook(new File([blob], 'book.epub', { type: 'application/epub+zip' }));
        if (!alive) return;
        view = document.createElement('foliate-view') as View;
        view.addEventListener('relocate', handleRelocate);
        view.addEventListener('load', handleLoad);
        view.addEventListener('draw-annotation', handleDraw);
        view.addEventListener('show-annotation', handleShow);
        host.appendChild(view);
        await view.open(book);
        // renderer 由 open 创建；这里补丁要在 init 加载第一节之前打好
        patchPaginatorRender(view.renderer);
        if (!alive) {
          dispose(view);
          return;
        }
        viewRef.current = view;
        // foliate 不会自动渲染第一节：必须 init 或 goTo，否则永远没有 iframe
        await view.init({ showTextStart: true });
        // 版心属性放到加载完再设：加载途中改属性会触发 paginator.render，
        // 那时 iframe 的 documentElement 还是 null，foliate 会抛错（D-035）
        applyLayout(view);
        if (!alive) return;
        setLoading(false);
        const restore = lastCfiRef.current;
        if (restore) await view.goTo(restore);
        addAllAnnotations();
      } catch (err) {
        if (!alive) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : String(err));
      }
    };

    void open();
    return () => {
      alive = false;
      viewRef.current = null;
      // 字号草稿的合并帧与提交定时器：卸载后还在跑的话会 setState 到已卸组件
      if (fontRaf !== null) cancelAnimationFrame(fontRaf);
      if (fontCommit !== null) clearTimeout(fontCommit);
      if (fontHold !== null) clearTimeout(fontHold);
      const stale = view;
      if (stale) {
        // foliate 的 setStyles 会在 rAF 里读 view.docBackground；立刻 close 会把
        // 内部 _view 置 null，那一帧就抛「Cannot read properties of null」。
        // 让已排队的帧先跑完，再拆视图。
        requestAnimationFrame(() => dispose(stale));
      }
    };
    // 竖排与主题会改 iframe 底色/书写模式，且是 foliate 在 load 时判定的：
    // 重建 EPUB（zip 在内存里，毫秒级）比事后改样式更可靠
  }, [doc.id, settings.vertical, settings.theme]);

  /**
   * 软设置（字号 / 行距 / 缩放 / 翻页方式）：就地改属性与 iframe 内样式，
   * 不重开书也不重建视图——这是最常用的操作，不能有闪烁。
   * 竖排与主题在 open 的依赖里，走重建 EPUB。
   */
  useEffect(() => {
    const view = viewRef.current;
    const renderer = view?.renderer;
    if (!view || !renderer) return;
    const current = settingsRef.current;
    const sizes = epubSizes(current);
    renderer.setAttribute('flow', current.mode === 'paged' ? 'paginated' : 'scrolled');
    renderer.setAttribute('max-inline-size', `${sizes.inline}px`);
    renderer.setAttribute('max-block-size', `${sizes.block}px`);
    const css = epubStyle(current, docFontUrl());
    if (css === appliedStyleRef.current) return;
    appliedStyleRef.current = css;
    for (const contents of contentsOf(view)) applyDocStyle(contents.doc, css);
  }, [settingsKey]);

  // 键盘翻页（焦点在应用界面时；焦点在 iframe 内由 handleLoad 里的监听负责）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      handleNavKey(event, viewRef.current, settingsRef.current.direction === 'rtl');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 批注增删同步到页内高亮（不重开书）
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const wanted = new Set<string>();
    for (const annotation of annotations) {
      const cfi = cfiOf(annotation);
      if (cfi) wanted.add(cfi);
    }
    for (const annotation of annotations) {
      const cfi = cfiOf(annotation);
      if (cfi && !drawnRef.current.has(cfi)) void drawAnnotation(view, annotation);
    }
    for (const cfi of drawnRef.current) {
      if (!wanted.has(cfi)) void view.deleteAnnotation({ value: cfi }).catch(() => undefined);
    }
    drawnRef.current = wanted;
  }, [annotations]);

  useImperativeHandle(ref, () => ({
    async jumpToAnchor(anchor: Anchor): Promise<boolean> {
      const view = viewRef.current;
      if (!view) return false;
      if (anchor.kind !== 'cfi') return false;
      const located = await locate(view, anchor);
      if (!located) return false;
      const { index, range } = located;
      await goToResolved(view, index, () => range);
      const overlayer = contentsOf(view).find((c) => c.index === index)?.overlayer;
      if (overlayer instanceof Overlayer) {
        overlayer.add(PULSE_KEY, range, Overlayer.outline, { color: pulseColor() || 'gold', width: 2 });
        if (pulseTimer.current !== null) clearTimeout(pulseTimer.current);
        pulseTimer.current = setTimeout(() => overlayer.remove(PULSE_KEY), PULSE_MS);
      }
      return true;
    },

    async jumpToToc(entry: TocEntry): Promise<void> {
      const view = viewRef.current;
      if (!view) return;
      // 单节书：直接按元素锚点定位，避免依赖 href 相对路径解析（EPUB 内 href 以 OEBPS 为根）
      await goToResolved(view, 0, (docEl: Document) => docEl.getElementById(entry.anchorId) ?? 0);
    },

    selectionBlockId(): string | null {
      const docEl = contentsOf(viewRef.current)[0]?.doc;
      const selection = docEl?.defaultView?.getSelection();
      if (!docEl || !selection || selection.rangeCount === 0) return null;
      const block = blockOf(selection.getRangeAt(0).startContainer);
      return block?.id || null;
    },

    selectionText(): string {
      const docEl = contentsOf(viewRef.current)[0]?.doc;
      return docEl?.defaultView?.getSelection()?.toString().trim() ?? '';
    },
  }), []);

  return (
    <div className={`docx-view docx-view--${settings.mode}`}>
      {error && <div className="notice notice--error">无法打开文档：{error}</div>}
      {!error && loading && <div className="notice">正在排版…</div>}
      <div className="docx-view__host" ref={hostRef} />
    </div>
  );
});

const STYLE_ID = 'jz-reader-style';

/**
 * 直接写 iframe 里的样式表，不用 `renderer.setStyles`：
 * 后者在 rAF 里读 `#view.docBackground`，一旦期间换 View 就抛
 * `Cannot destructure property 'style' of 'el' as it is null`（DECISIONS D-034）。
 * 主题/竖排这类要重算底色的改动走「重建 EPUB」而不是改样式。
 */
function applyDocStyle(doc: Document, css: string): void {
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    doc.head?.append(style);
  }
  style.textContent = css;
}

/** 跨 realm 的 Range 判定（foliate 在 iframe 里 createRange） */
function asRange(value: unknown): Range | null {
  const candidate = value as Range | null;
  if (!candidate) return null;
  return typeof candidate.getBoundingClientRect === 'function'
    && typeof candidate.commonAncestorContainer !== 'undefined'
    ? candidate
    : null;
}

interface Located {
  index: number;
  range: Range;
}

/** 先用 CFI 定位；CFI 失效时按文本回退（单节书，直接在渲染中的文档上找） */
async function locate(view: View, anchor: CfiTextAnchor): Promise<Located | null> {
  try {
    const resolved = view.resolveCFI(anchor.cfi);
    const contents = contentsOf(view).find((c) => c.index === resolved.index);
    if (contents) {
      const target = resolved.anchor(contents.doc);
      // Range 来自 iframe 的 realm，用主窗口的 instanceof 判不出来
      const range = asRange(target);
      if (range) return { index: resolved.index, range };
    }
  } catch {
    /* 落到文本回退 */
  }
  const contents = contentsOf(view)[0];
  if (!contents) return null;
  const map = buildNormalizedTextMap(contents.doc);
  const result = relocateCfiAnchor(anchor, [{ index: contents.index, text: map.text }]);
  if (result.status === 'lost') return null;
  const range = rangeFromOffsets(contents.doc, map, result.start, result.end);
  return range ? { index: contents.index, range } : null;
}
