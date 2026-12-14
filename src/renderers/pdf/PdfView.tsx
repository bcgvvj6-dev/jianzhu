import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { ReaderSettings } from '../../core/settings';
import type { InputTool } from '../../core/settings';
import { ZOOM_MAX, ZOOM_MIN } from '../../core/settings';
import { usePinchZoom } from '../usePinchZoom';
import { anchoredScroll } from '../../core/gesture/zoom';
import type { Annotation } from '../../core/annotations';
import type { ErasePoint, ImageRect, InkStroke, Overlay } from '../../core/overlays';
import { buildSheets, sheetIndexOf, type Sheet } from '../../core/spread';
import {
  findInPageItems,
  parseAnchor,
  rectsForRange,
  type PdfTextAnchor,
} from '../../core/anchor';
import { getPlatform, type DocumentRecord } from '../../platform';
import { PdfPage } from './PdfPage';
import { loadPdf } from './loader';
import { getPageGeom } from './textItems';
import type { PDFDocumentProxy } from './pdfjs';
import type { TextSelectionPayload } from './PdfTextLayer';
import { isOcrCancelled, ocrPage, releaseOcr, type OcrOrientation } from '../../ocr/engine';
import { raceGuard } from '../../ocr/cancel';
import { deleteOcrPage, readOcrDoc, writeOcrPage } from '../../ocr/cache';
import { pageTextOf, reflowPageText } from '../../ocr/postprocess';
import type { OcrPage } from '../../ocr/types';
import type { Brush, DrawTool, PressureSource } from './InkLayer';
import { orphanRemoved, patchItems, type PageTextPatch } from '../../core/textPatch';
import { glyphPatches, patchToGlyphs, type Glyph } from '../../core/glyph';
import { pageItemsToText } from '../../core/transcript';
import { resolveVertical } from '../../core/verticalDetect';
import { readColorToken } from '../../app/theme';
import { clearPatchDoc, readPatchDoc } from '../../ocr/patchCache';

/** 扫描件与识别状态：上报给阅读器，由顶栏下方那条说明来呈现 */
export interface OcrStatus {
  /** 全书没有文字层 */
  scanned: boolean;
  /** 当前页已识别 */
  done: boolean;
  confidence: number;
  /** 当前页置信度偏低的词数 */
  low: number;
  task: { page: number; done: number; total: number; ratio: number; stage: string } | null;
  error: string | null;
  /** 当前页确实没有文字层（不只整本扫描件）：说明条据此出现，替掉压在页面上的那行提示 */
  noText: boolean;
  /** 存疑标记是否打开 */
  lowShown: boolean;
  /** 整本识别被暂停（B-054） */
  paused: boolean;
  /** 本次队列还剩几页没做（含当前页） */
  queued: number;
  /** 版面方向指认（B-057） */
  orientation: OcrOrientation;
  /**
   * 当前页认不回来的「删字」补丁数（P2-5）：重做识别 / 校对回写之后几何变了，
   * 原来标为删除的误认字对不上号。> 0 时说明条给一句可执行提示，而不是让删字静默失效。
   */
  patchLost: number;
}

export interface PdfViewHandle {
  jumpTo: (page: number) => void;
  /** 供目录、链接与锚点重定位复用同一个 pdf.js 文档实例 */
  getPdf: () => PDFDocumentProxy | null;
  /** 识别当前页（对开时两页一起） */
  recognizeCurrent: () => void;
  /** 只识别剩下的页（已识别的跳过），断点续做（B-054） */
  recognizeRemaining: () => void;
  /** 暂停 / 继续整本识别（当前页会做完，再从下一页接上） */
  pauseOcr: () => void;
  resumeOcr: () => void;
  /** 取消：当前页立刻作废、不写缓存（B-058） */
  cancelOcr: () => void;
  /** 指定版面方向；'auto' 才让引擎自己猜 */
  setOrientation: (orientation: OcrOrientation) => void;
  /** 当前页的识别文本，供整页校对（B-055） */
  pageText: () => string | null;
  /** 全书录文（逐页文字层，含识别 / 校对 / 补字），供导出 TXT */
  transcript: () => Promise<{ page: number; text: string }[]>;
  /** 回写校对后的整页文本；竖排页段数与列数不一致时 reject（消息直接给用户看） */
  applyPageText: (text: string) => Promise<boolean>;
  /** 在工作区删掉当前页的识别结果 */
  clearCurrentOcr: () => void;
  /** 切换「存疑字」标记 */
  toggleLowConf: () => void;
  /** 校验批注锚点是否还对得上（B-007）：ok / 已在别处（moved）/ 找不到（lost） */
  checkAnchors: (items: readonly { id: string; anchorJson: string }[]) => Promise<AnchorHealth[]>;
  /** 按引文重定位一条失效锚点；成功时给出新页码与矩形 */
  relocateAnchor: (anchorJson: string) => Promise<AnchorHealth | null>;
}

/** 锚点健康度：位置一直在、位置漂了、彻底找不到 */
export interface AnchorHealth {
  id: string;
  status: 'ok' | 'moved' | 'lost';
  page?: number;
  rects?: { x0: number; y0: number; x1: number; y1: number }[];
}

interface Props {
  doc: DocumentRecord;
  settings: ReaderSettings;
  page: number;
  scrollTop: number;
  annotations: readonly Annotation[];
  activeId: string | null;
  onPageChange: (page: number) => void;
  onScrollTopChange: (scrollTop: number) => void;
  /** 手势缩放提交（双指 / 手指双击 / Ctrl+滚轮）：写回每标签设置 */
  onZoom?: (zoom: number) => void;
  onSelect: (payload: TextSelectionPayload) => void;
  /** 浮动菜单是否打开：关闭时清掉页内选区预览 */
  selectionPending: boolean;
  /** 多段选区被逐段取消到空时收起菜单 */
  onClearSelection?: () => void;
  onOpenAnnotation: (annotation: Annotation) => void;
  onAnnotatePage: (page: number) => void;
  /** 覆盖层（手绘与贴图） */
  overlays: readonly Overlay[];
  tool: DrawTool | null;
  brush: Brush;
  /** 数位板压感开关（D-047） */
  pressure: boolean;
  /** 压感强度（thinning，D-088） */
  inkStrength?: number;
  /** 压感来源：设备不报压感时改走速度模拟 */
  onPressureSource?: (source: PressureSource) => void;
  /** 橡皮只擦哪一类（B-033） */
  eraseAccept?: (stroke: InkStroke) => boolean;
  onStroke: (page: number, stroke: InkStroke) => void;
  /** 橡皮一次手势：轨迹与半径（PDF 点空间） */
  onEraseInk: (page: number, trace: ErasePoint[], radius: number) => void;
  onMoveImage: (id: string, rect: ImageRect) => void;
  onRemoveImage: (id: string) => void;
  onReplaceImage: (id: string, file: File) => void;
  /** 跳转后的闪烁提示 */
  pulse: { page: number; token: number } | null;
  /** 文档加载后的通知（带真实页数）：目录等依赖 pdf 实例的功能据此重取 */
  onReady?: (numPages: number) => void;
  /** 当前这「折」覆盖的页码（对开时是两页）：顶栏据此显示 6–7（B-046） */
  onSheetPages?: (pages: number[]) => void;
  /** 扫描件与识别状态上报（决定顶栏下方那条说明的内容） */
  onOcrStatus?: (status: OcrStatus) => void;
  /** 文本层补录模式（D-090） */
  textEdit?: boolean;
  /** 退出补字模式 */
  onExitTextEdit?: () => void;
  /** 输入工具（D-111）：手型 / 框选 / 选中 */
  inputTool?: InputTool;
  /** 框选工具拖出的框（PDF 点空间），上层据此打开补字框 */
  onBoxRect?: (page: number, rect: { x0: number; y0: number; x1: number; y1: number }) => void;
  /** 待打开的补字框：只对目标页生效 */
  pendingBox?: { page: number; rect: { x0: number; y0: number; x1: number; y1: number } } | null;
  /** 当前页**生效**的文字方向（`auto` 时由几何判定）：竖排快捷键据此反转用户看到的方向 */
  onEffectiveVertical?: (vertical: boolean) => void;
}

interface PageSize {
  width: number;
  height: number;
}

const PAGE_GAP = 24;
/** 对开时两页之间只留书脊缝，比折间距窄 */
const SPREAD_GAP = 16;
/**
 * 上下留白：与 .pdf-stage / .pdf-scroll 的 padding 保持一致。
 * 从 24 加到 56（与左右同宽），一为让页顶的状态条落在留白里不压正文，
 * 二为让页面像摊在案上的一张纸，而不是顶到屏幕边的图（D-066）。
 */
const PAGE_PADDING = 56;
/** 左右留白更宽：给两侧竹帘让位，页面不再贴屏边（D-061） */
const PAGE_PADDING_X = 56;
/**
 * 窄屏的左右留白（D-093）：≤720px 竹帘与书口线都让位了，那 56px 就没有让位的对象，
 * 留着只会把 390px 的手机挤成「页面 278px 宽」——字小到看不清，补字虚化后整页像背景。
 * 这个值必须与 styles.css 里 `.pdf-scroll` 的窄屏 padding 一致。
 */
const PAGE_PADDING_X_NARROW = 12;

/** 视口够窄就用窄留白；判据是渲染区宽度（侧栏打开时也算窄，页面略宽一点无害） */
function pagePaddingX(availableWidth: number): number {
  return availableWidth <= 720 ? PAGE_PADDING_X_NARROW : PAGE_PADDING_X;
}
const RENDER_MARGIN = 800;
const SCROLL_SAVE_DELAY = 300;

/**
 * 滚动模式下只渲染视口附近的折（单页一折或对开一折），离开后卸载以控制内存。
 * 占位容器必须带真实尺寸，否则未挂载的折高度为 0，滚动位置与跳页计算都会错。
 */
function LazySheet({ root, width, height, ratio, children }: { root: RefObject<Element>; width: number; height: number; ratio: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = ref.current;
    const rootEl = root.current;
    if (!el || !rootEl) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: rootEl,
      rootMargin: `${RENDER_MARGIN}px`,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);

  return (
    // 手势中的预览只缩放布局（CSS zoom），不重渲染画布——每帧重设 canvas 尺寸会清空
    // 画布，捏合时整页闪白，而且 pdf.js 重建 + TextLayer 重建会把帧率拖到 6fps（D-134）。
    <div
      ref={ref}
      className="pdf-slot"
      style={{ width: Math.floor(width), height: Math.floor(height), zoom: ratio }}
    >
      {near ? children : null}
    </div>
  );
}

export const PdfView = forwardRef<PdfViewHandle, Props>(function PdfView(
  {
    doc, settings, page, scrollTop, annotations, activeId, onPageChange, onScrollTopChange, onSelect,
    selectionPending, onClearSelection, onOpenAnnotation, onAnnotatePage,
    overlays, tool, brush, pressure, inkStrength, onPressureSource, eraseAccept, onStroke, onEraseInk, onMoveImage, onRemoveImage, onReplaceImage, pulse, onReady, onOcrStatus, onSheetPages, textEdit, onExitTextEdit, onZoom, inputTool, onBoxRect, pendingBox, onEffectiveVertical,
  },
  ref,
) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PageSize[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  /**
   * 是否「扫描件」（全书没有文字层）。抽样前若干页判定：
   * 这类文件选不中字是必然的，逐页提示「此页无文本层」只会变成噪音，
   * 改成一条整体说明，并明确还能做什么（整页批注 / 手绘）。
   */
  const [scanned, setScanned] = useState(false);
  /** 已识别的页：有记录就以它当该页文字层 */
  const [ocrPages, setOcrPages] = useState<Map<number, OcrPage>>(() => new Map());
  /**
   * 人工补字的字形（B-079 / D-106）：持久化真值在 glyph 表，坐标归一化 0~1。
   * `patches` 由它按当前页尺寸投影出来，供文字层 / 锚点 / 查询照旧使用——
   * 显示层一行不改，仍吃 `TextItemLike[]`（D-090）。
   */
  const [glyphs, setGlyphs] = useState<Glyph[]>([]);
  const glyphsRef = useRef<Glyph[]>([]);
  glyphsRef.current = glyphs;
  const patches = useMemo(() => glyphPatches(glyphs, (page) => sizes?.[page - 1] ?? null), [glyphs, sizes]);
  /** 当前页有没有文字层（整本扫描件之外的单页也管）：没有就在顶栏下方说明，不在页面上盖东西 */
  const [pageHasText, setPageHasText] = useState(true);
  /** 当前页认不回来的删字补丁数（P2-5） */
  const [patchLost, setPatchLost] = useState(0);
  /** 识别任务（串行，一次一页）；null 表示空闲 */
  const [ocrTask, setOcrTask] = useState<{ page: number; done: number; total: number; ratio: number; stage: string } | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  /** 正在显示「存疑字」标记的页 */
  const [lowConfPage, setLowConfPage] = useState<number | null>(null);
  const ocrTaskRef = useRef(false);
  const lastOcrRef = useRef<{ page: number; conf: number } | null>(null);
  /** 取消 / 暂停标志（B-058、B-054）：用 ref，循环里读得到最新值 */
  const ocrCancelledRef = useRef(false);
  const ocrPausedRef = useRef(false);
  const [ocrPaused, setOcrPaused] = useState(false);
  /** 版面方向指认（B-057）：默认让引擎自己猜，用户指认后本页与整本都按它来 */
  const [ocrOrientation, setOcrOrientationState] = useState<OcrOrientation>('auto');
  const ocrOrientationRef = useRef<OcrOrientation>('auto');
  ocrOrientationRef.current = ocrOrientation;
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  /**
   * 手势缩放（P2）：双指 pinch / 手指双击 / Ctrl+滚轮 都先改这个「草稿」，
   * 抬手才提交到每标签设置。中途每帧都写库既慢又会把 settings 变成高频对象。
   * 草稿与设置值一致后自动清掉，交回 settings 主导（缩放条、快捷键仍然管用）。
   */
  const [zoomDraft, setZoomDraft] = useState<number | null>(null);
  const zoom = zoomDraft ?? settings.zoom;
  useEffect(() => {
    if (zoomDraft !== null && Math.abs(zoomDraft - settings.zoom) < 0.5) setZoomDraft(null);
  }, [zoomDraft, settings.zoom]);
  /**
   * 手势预览只改布局比例（CSS zoom），画布与文字层仍按「已提交的缩放」渲染，抬手才重渲染。
   * 每帧都重渲染的代价实测过：可见页画布 100% 采样为空白（重设 canvas 尺寸会清空它），
   * 事件间隔被拖到中位数 168ms，约 6 帧/秒（D-134）。
   */
  const gestureRatio = zoomDraft !== null && settings.zoom > 0 ? zoomDraft / settings.zoom : 1;
  /** 手势提交后不要再按「页 + 比例」重定位：预览期间锚点已经由我们自己跟住了 */
  const gestureCommitRef = useRef(false);
  const wheelFocalRef = useRef<{ x: number; y: number } | null>(null);
  const wheelStartScrollRef = useRef<{ left: number; top: number } | null>(null);
  usePinchZoom(rootRef, {
    zoom,
    min: ZOOM_MIN,
    max: ZOOM_MAX,
    onPreview: setZoomDraft,
    onCommit: (next) => {
      gestureCommitRef.current = true;
      wheelStartScrollRef.current = null;
      setZoomDraft(next);
      onZoom?.(next);
    },
    // 触控板捏合：记下指针位置与手势开始时的滚动位置，预览期间自己跟住那一行
    //（布局真的按比例变了，anchoredScroll 照样成立；提交时比例归 1，视觉上完全等价）
    onWheelFocal: (clientX, clientY) => {
      wheelFocalRef.current = { x: clientX, y: clientY };
      const el = scrollRef.current;
      if (el && wheelStartScrollRef.current === null) {
        wheelStartScrollRef.current = { left: el.scrollLeft, top: el.scrollTop };
      }
    },
  });

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const start = wheelStartScrollRef.current;
    const focal = wheelFocalRef.current;
    if (!el || !start || !focal || gestureRatio === 1) return;
    const rect = el.getBoundingClientRect();
    el.scrollLeft = anchoredScroll(start.left, focal.x - rect.left, 1, gestureRatio);
    el.scrollTop = anchoredScroll(start.top, focal.y - rect.top, 1, gestureRatio);
  }, [gestureRatio]);
  const restoredRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  // 用 ref 持有 doc：设置更新会换对象，但不应触发重新加载
  const docRef = useRef(doc);
  docRef.current = doc;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  // 加载文档并测量每页尺寸（尺寸用于占位，保证滚动条稳定）
  useEffect(() => {
    let alive = true;
    setPdf(null);
    setSizes(null);
    setError(null);
    restoredRef.current = false;
    loadPdf(docRef.current.id, async () => (await getPlatform()).readDocumentBytes(docRef.current))
      .then(async (loaded) => {
        if (!alive) return;
        setPdf(loaded);
        // 先用第 1 页尺寸铺满全书：大文件逐页测量可能几十秒，
        // 这段时间若只挂已测到的页，用户会以为「只有这么多页」，滚到底也翻不过去。
        const first = (await loaded.getPage(1)).getViewport({ scale: 1 });
        const measured: PageSize[] = Array.from({ length: loaded.numPages }, () => ({
          width: first.width,
          height: first.height,
        }));
        if (!alive) return;
        setSizes([...measured]);
        // 再逐页校正真实尺寸（同一本书里横页、插图页尺寸会不同）。
        // 分批让出主线程：743 页连轴 getPage 会把首屏滚动与点击卡住（B-029）
        let exact = 0;
        const idle = () =>
          new Promise<void>((resolve) => {
            const anyWindow = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
            if (typeof anyWindow.requestIdleCallback === 'function') anyWindow.requestIdleCallback(() => resolve(), { timeout: 200 });
            else setTimeout(resolve, 16);
          });
        for (let start = 1; start <= loaded.numPages; start += 12) {
          await idle();
          if (!alive) return;
          for (let i = start; i < Math.min(start + 12, loaded.numPages + 1); i++) {
            try {
              const viewport = (await loaded.getPage(i)).getViewport({ scale: 1 });
              measured[i - 1] = { width: viewport.width, height: viewport.height };
              exact++;
            } catch {
              /* 单页损坏不该拖垮整本：保留第 1 页尺寸继续 */
            }
          }
          if (!alive) return;
          if (exact > 0) setSizes([...measured]);
        }
        setSizes([...measured]);
        // pdf 实例可用后通知上层：目录要用同一个实例取 outline，早于此时只能拿到空
        readyRef.current?.(loaded.numPages);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [doc.id, doc.filePath]);

  // 抽样判断文字层：只看文本项，不渲染，几百页也只要几十毫秒
  useEffect(() => {
    let alive = true;
    setScanned(false);
    if (!pdf) return;
    (async () => {
      const sample = Math.min(pdf.numPages, 6);
      for (let i = 1; i <= sample; i++) {
        try {
          const content = await (await pdf.getPage(i)).getTextContent();
          if (content.items.some((it) => 'str' in it && it.str.trim() !== '')) {
            if (alive) setScanned(false);
            return;
          }
        } catch {
          /* 单页取不出文本不算证据，继续看下一页 */
        }
        if (!alive) return;
      }
      if (alive) setScanned(true);
    })();
    return () => {
      alive = false;
    };
  }, [pdf]);

  // 已识别过的页：打开书时一次取回。单页几十 KB，整本几百页也只有几 MB，
  // 一次读比翻到哪页再读要好——翻页时不该等 IO。
  useEffect(() => {
    let alive = true;
    setOcrPages(new Map());
    setLowConfPage(null);
    void readOcrDoc(doc.id).then((map) => {
      if (alive && map.size > 0) setOcrPages(map);
    });
    return () => {
      alive = false;
    };
  }, [doc.id]);

  /**
   * 补字：字形是持久化真值（D-106），打开书时一次读回，翻页不必等 IO。
   * 若库里还没有字形，就查一次旧 IndexedDB 补丁（D-090），按每页真实尺寸
   * 归一化后写入 glyph 表并清掉旧库 —— 这一次性迁移让老用户的补字不丢。
   * 迁移必须等 pdf 就绪：补丁存的是 PDF 点空间，归一化要页宽高。
   */
  useEffect(() => {
    let alive = true;
    setGlyphs([]);
    void (async () => {
      const platform = await getPlatform();
      const stored = await platform.listGlyphs(doc.id);
      if (stored.length > 0) {
        if (alive) setGlyphs(stored);
        return;
      }
      if (!pdf) return;
      const legacy = await readPatchDoc(doc.id);
      if (legacy.size === 0 || !alive) return;
      const migrated: Glyph[] = [];
      for (const [page, patch] of legacy) {
        if (page < 1 || page > pdf.numPages) continue;
        try {
          const viewport = (await pdf.getPage(page)).getViewport({ scale: 1 });
          migrated.push(
            ...patchToGlyphs(patch, {
              docId: doc.id,
              pageNo: page,
              pageWidth: viewport.width,
              pageHeight: viewport.height,
              now: Date.now(),
            }),
          );
        } catch {
          // 单页拿不到尺寸就跳过；旧库先不清，下次打开还能重试
        }
      }
      if (migrated.length === 0 || !alive) return;
      await platform.saveGlyphs(doc.id, migrated);
      await clearPatchDoc(doc.id);
      if (alive) setGlyphs(migrated);
    })().catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [doc.id, pdf]);

  /** 写回一页补字：补丁投影成字形，按 id 沿用旧字形的 rev / 列号 */
  const savePatch = (pageNumber: number, next: PageTextPatch) => {
    const size = sizes?.[pageNumber - 1];
    if (!size || size.width <= 0 || size.height <= 0) return;
    const docId = docRef.current.id;
    const fresh = patchToGlyphs(
      next,
      { docId, pageNo: pageNumber, pageWidth: size.width, pageHeight: size.height, now: Date.now() },
      glyphsRef.current.filter((g) => g.pageNo === pageNumber),
    );
    const all = [...glyphsRef.current.filter((g) => g.pageNo !== pageNumber), ...fresh];
    glyphsRef.current = all;
    setGlyphs(all);
    void getPlatform()
      .then((platform) => platform.saveGlyphs(docId, all))
      .catch(() => undefined);
  };

  /**
   * 把某页渲染成画布交给 OCR：按长边 ≥1600 渲染，预处理会再放大到 2400。
   * 渲染也要能取消——大页（海报尺寸扫描件）光栅化可能好几秒，卡在这里时
   * 「取消」按下去会像没反应（B-062）。
   */
  const renderForOcr = async (target: PDFDocumentProxy, pageNumber: number, isCancelled: () => boolean) => {
    const proxy = await target.getPage(pageNumber);
    const base = proxy.getViewport({ scale: 1 });
    const long = Math.max(base.width, base.height);
    const renderScale = Math.min(3, Math.max(1.2, 1600 / Math.max(1, long)));
    const viewport = proxy.getViewport({ scale: renderScale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建画布');
    // 书页底色取令牌而不是写死：纸页永远是白的，但它得跟原始层走同一处声明
    ctx.fillStyle = readColorToken('--page-white') || 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const task = proxy.render({ canvasContext: ctx, viewport });
    await raceGuard(task.promise, {
      isCancelled,
      pollMs: 80,
      onCancel: () => task.cancel(),
    });
    return { canvas, width: base.width, height: base.height };
  };

  /**
   * 串行识别：一页认完再认下一页，进度按「第几页 / 共几页」与页内阶段两层给。
   * `force` 才会重认已经识别过的页（「重做」按钮），否则整本识别一律跳过已有结果。
   */
  const recognizePages = async (list: readonly number[], force = false) => {
    const target = pdf;
    if (!target || ocrTaskRef.current || list.length === 0) return;
    // 认到一半换了书：结果既不该写进新书的缓存，也不该继续跑旧书的页
    const docId = docRef.current.id;
    const stillHere = () => docRef.current.id === docId;
    ocrTaskRef.current = true;
    ocrCancelledRef.current = false;
    setOcrPaused(false);
    setOcrError(null);
    const total = list.length;
    const isCancelled = () => ocrCancelledRef.current || !stillHere();
    try {
      for (let i = 0; i < total; i++) {
        // 页与页之间先问一次；页内由引擎的取消探针兜（tesseract 不可中断，只能杀 worker）
        if (isCancelled()) break;
        while (ocrPausedRef.current && !isCancelled()) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (isCancelled()) break;
        const pageNumber = list[i]!;
        if (!force && ocrPages.has(pageNumber)) {
          // 断点续做：缓存里已有就跳过（整本识别中断后再点一次可接着来）
          setOcrTask({ page: pageNumber, done: i + 1, total, ratio: 1, stage: '已有结果' });
          continue;
        }
        setOcrTask({ page: pageNumber, done: i, total, ratio: 0, stage: '准备' });
        const shot = await renderForOcr(target, pageNumber, isCancelled);
        if (isCancelled()) break;
        const result = await ocrPage({
          canvas: shot.canvas,
          page: pageNumber,
          pageWidth: shot.width,
          pageHeight: shot.height,
          orientation: ocrOrientationRef.current,
          isCancelled,
          onProgress: (ratio, stage) =>
            setOcrTask((t) => (t && t.page === pageNumber ? { ...t, ratio, stage } : t)),
        });
        setOcrPages((prev) => {
          const next = new Map(prev);
          next.set(pageNumber, result);
          return next;
        });
        await writeOcrPage(docId, result);
        lastOcrRef.current = { page: pageNumber, conf: result.confidence };
      }
      // 不自动打开存疑标记：整页小虚框比错字本身更干扰读，让用户点「存疑 N」再开
      setLowConfPage(null);
    } catch (err) {
      // 取消不算失败，不弹红字
      if (!isOcrCancelled(err)) setOcrError(err instanceof Error ? err.message : String(err));
    } finally {
      ocrTaskRef.current = false;
      setOcrTask(null);
      setOcrPaused(false);
      ocrPausedRef.current = false;
      ocrCancelledRef.current = false;
    }
  };

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const night = settings.theme === 'night';
  const rtl = settings.direction === 'rtl';
  const paged = settings.mode === 'paged';
  const spread = settings.spread;
  const columns = spread ? 2 : 1;

  const pageCount = pdf?.numPages ?? 0;
  const currentPage = Math.min(Math.max(1, page), pageCount || 1);

  /**
   * 缩放基准分两种：
   * 上下滚动只按宽度适配（高了就滚）；
   * 左右翻页还要按高度适配，否则一页屏装不下得靠滚动，翻页就没意义了。
   */
  const scale = box.width > 0 && sizes && sizes.length > 0
    ? (() => {
        const padX = pagePaddingX(box.width);
        const widthFit =
          (box.width - padX * 2 - (columns - 1) * SPREAD_GAP) / (sizes[0]!.width * columns);
        const heightFit = (box.height - PAGE_PADDING * 2) / sizes[0]!.height;
        const fit = paged ? Math.min(widthFit, heightFit) : widthFit;
        // 用「已提交的缩放」：手势中的预览由 gestureRatio 在布局上放大，不重渲染画布
        return Math.max(0.05, fit * (settings.zoom / 100));
      })()
    : 0;
  /** 屏幕上真实的缩放：滚动位置 / 页码换算必须按它算，否则手势中页码会乱跳 */
  const visualScale = scale * gestureRatio;

  const sheets = useMemo<Sheet[]>(
    () => buildSheets(sizes ?? [], spread, settings.direction),
    [sizes, spread, settings.direction],
  );

  /** 折宽：组内各页缩放后相加，页与页之间留一条缝 */
  const sheetWidth = (sheet: Sheet) => sheet.width * scale + (sheet.pages.length - 1) * SPREAD_GAP;
  const sheetHeight = (sheet: Sheet) => sheet.height * scale;
  /** 对开两页高度不同（横页配竖页）：给折加一道底边渐隐，别看着像错位（B-049） */
  const isUneven = (sheet: Sheet) =>
    sheet.pages.length > 1 &&
    new Set(sheet.pages.map((p) => sizes?.[p - 1]?.height ?? 0)).size > 1;

  const currentIndex = sheets.length > 0
    ? Math.max(0, Math.min(sheets.length - 1, sheetIndexOf(sheets, currentPage)))
    : 0;
  const currentSheet = sheets[currentIndex];
  const atStart = currentIndex <= 0;
  const atEnd = sheets.length === 0 || currentIndex >= sheets.length - 1;

  // 滚动模式：跳转到指定页所在的那一折（用瞬时滚动，避免平滑动画途中把页码算成上一页）
  const pendingJump = useRef<number | null>(null);
  const scrollToPage = useCallback(
    (target: number) => {
      const el = scrollRef.current;
      if (!el || sheets.length === 0 || scale <= 0) {
        // 文档尚未加载完：先挂起，尺寸就绪后自动执行（跨文档链接跳转会走到这里）
        pendingJump.current = target;
        return;
      }
      const index = Math.max(0, Math.min(sheets.length - 1, sheetIndexOf(sheets, target)));
      let top = PAGE_PADDING;
      for (let i = 0; i < index; i++) top += sheets[i]!.height * scale + PAGE_GAP;
      el.scrollTop = Math.max(0, top - PAGE_GAP);
      onPageChange(Math.min(...sheets[index]!.pages));
    },
    [sheets, scale, onPageChange],
  );

  // 上报当前折的页码区间（对开时两页）：顶栏显示 6–7 而不是只显示 6
  const sheetPagesKey = currentSheet ? currentSheet.pages.join(',') : '';
  useEffect(() => {
    if (!currentSheet) return;
    onSheetPages?.([...currentSheet.pages]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 以页码串为依赖，避免数组每次新建
  }, [sheetPagesKey, onSheetPages]);

  // 挂起的跳转：尺寸就绪后补执行
  useEffect(() => {
    const target = pendingJump.current;
    if (target === null || sheets.length === 0 || scale <= 0) return;
    pendingJump.current = null;
    scrollToPage(target);
  }, [sheets, scale, scrollToPage]);

  /** 翻页模式：以「折」为单位前后移动（对开时一次翻两页） */
  const goToSheet = useCallback(
    (delta: number) => {
      const next = sheets[currentIndex + delta];
      if (!next) return;
      onPageChange(Math.min(...next.pages));
    },
    [sheets, currentIndex, onPageChange],
  );

  /** 翻页模式也接滚轮：否则「一页占满屏、滚不动」很容易被当成只剩一页 */
  const wheelRef = useRef({ acc: 0, at: 0 });
  const onWheelPaged = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) return;
    const now = Date.now();
    const state = wheelRef.current;
    if (now - state.at > 420) state.acc = 0;
    state.at = now;
    state.acc += e.deltaY;
    if (Math.abs(state.acc) < 60) return;
    const forward = state.acc > 0;
    state.acc = 0;
    // 右起时「往下」是往回读
    goToSheet(rtl ? (forward ? -1 : 1) : (forward ? 1 : -1));
  };

  // 翻页模式：方向键 / PageUp / PageDown；rtl 下左右含义互换（右起：ArrowLeft = 下一页）
  useEffect(() => {
    if (!paged) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return;
      const forwardKey = rtl ? 'ArrowLeft' : 'ArrowRight';
      const backwardKey = rtl ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === forwardKey || e.key === 'PageDown') {
        e.preventDefault();
        goToSheet(1);
      } else if (e.key === backwardKey || e.key === 'PageUp') {
        e.preventDefault();
        goToSheet(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 滚动模式：尺寸就绪后恢复上次位置；没有滚动位置但有页码（如跨文档链接跳转）则滚到该页
  useEffect(() => {
    const el = scrollRef.current;
    if (paged || !el || sheets.length === 0 || restoredRef.current) return;
    restoredRef.current = true;
    lastScale.current = scale;
    if (scrollTop > 0) el.scrollTop = scrollTop;
    else if (pageRef.current > 1) scrollToPage(pageRef.current);
  }, [paged, sheets, scrollTop, scrollToPage, scale]);

  // 缩放变化（窗口缩放 / 侧栏拖动 / 对开切换）后按「页 + 比例」把位置放回去
  useEffect(() => {
    const el = scrollRef.current;
    const pos = posRef.current;
    if (paged || !el || !pos || sheets.length === 0 || scale <= 0) return;
    if (lastScale.current === 0) {
      lastScale.current = scale;
      return;
    }
    if (Math.abs(lastScale.current - scale) < 0.0005) return;
    lastScale.current = scale;
    // 手势提交：预览期间锚点已经跟住了，再按「页 + 比例」重算会把位置拽走
    if (gestureCommitRef.current) {
      gestureCommitRef.current = false;
      return;
    }
    let top = PAGE_PADDING;
    for (const sheet of sheets) {
      if (sheet.pages.includes(pos.page)) break;
      top += sheet.height * scale + PAGE_GAP;
    }
    const sheet = sheets.find((s) => s.pages.includes(pos.page));
    el.scrollTop = Math.max(0, top + (sheet ? sheet.height * scale * pos.ratio : 0) - PAGE_GAP);
  }, [scale, sheets, paged]);

  // 滚动模式：节流计算当前页，防抖保存滚动位置
  useEffect(() => {
    if (paged) return;
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
    };
  }, [paged]);

  /**
   * 滚动位置按「页 + 页内比例」记住（B-004）。
   * 只存 scrollTop 像素的话，窗口一缩放页面高度变了，位置就漂到别的行。
   */
  const posRef = useRef<{ page: number; ratio: number } | null>(null);
  const lastScale = useRef(0);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || sheets.length === 0 || visualScale <= 0) return;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const top = el.scrollTop;
      const probe = top + el.clientHeight * 0.3;
      let acc = PAGE_PADDING;
      let hit = sheets.length - 1;
      for (let i = 0; i < sheets.length; i++) {
        const height = sheets[i]!.height * visualScale + PAGE_GAP;
        if (probe < acc + height) {
          hit = i;
          break;
        }
        acc += height;
      }
      const sheetHeightPx = sheets[hit]!.height * visualScale + PAGE_GAP;
      posRef.current = { page: Math.min(...sheets[hit]!.pages), ratio: Math.max(0, Math.min(1, (top - acc) / Math.max(1, sheetHeightPx))) };
      const firstPage = Math.min(...sheets[hit]!.pages);
      if (firstPage !== pageRef.current) onPageChange(firstPage);
      if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => onScrollTopChange(top), SCROLL_SAVE_DELAY);
    });
  };

  const curOcr = ocrPages.get(currentPage) ?? null;
  const curLow = curOcr ? curOcr.words.filter((w) => w.conf < 68).length : 0;
  /** 对开时一次识别两页，省得来回切 */
  const ocrTargets = paged && currentSheet ? currentSheet.pages : [currentPage];

  /**
   * 当前页有没有文字层。取的是已缓存的页几何，PdfTextLayer 拿的是同一份，不重复解析。
   * 以前这件事由压在页面左下角的一行提示承担，那行字挡住了正文——
   * 现在改由顶栏下方的说明条承担，页面上除了批注不再有任何覆盖物（D-084）。
   */
  useEffect(() => {
    let alive = true;
    setPageHasText(true);
    setPatchLost(0);
    if (!pdf) return;
    const patch = patches.get(currentPage);
    if (ocrPages.has(currentPage)) {
      const base = ocrPages.get(currentPage)!.items;
      const items = patchItems(base, patch);
      setPageHasText(items.length > 0);
      setPatchLost(orphanRemoved(patch, base).length);
      onEffectiveVertical?.(resolveVertical(settings.vertical, items));
      return;
    }
    void getPageGeom(pdf, currentPage)
      .then((geom) => {
        if (!alive) return;
        const items = patchItems(geom.items, patch);
        setPageHasText(items.length > 0);
        setPatchLost(orphanRemoved(patch, geom.items).length);
        onEffectiveVertical?.(resolveVertical(settings.vertical, items));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [pdf, currentPage, ocrPages, patches, settings.vertical, onEffectiveVertical]);

  /** 清掉当前页的识别结果（连同缓存），回到「没有文字层」 */
  // 换文档就取消在跑的识别与暂停态：跑到别的书上写缓存既浪费电也脏数据
  useEffect(() => {
    ocrCancelledRef.current = true;
    ocrPausedRef.current = false;
    setOcrPaused(false);
    return () => {
      void releaseOcr();
    };
  }, [doc.id]);

  const clearCurrentOcr = async () => {
    const pageNumber = currentPage;
    setOcrPages((prev) => {
      const next = new Map(prev);
      next.delete(pageNumber);
      return next;
    });
    setLowConfPage(null);
    await deleteOcrPage(docRef.current.id, pageNumber);
  };

  /** 某页的文字项：识别过的页用 OCR，其余走 pdf.js；两者都套上补丁 */
  const itemsOfPage = async (target: PDFDocumentProxy, pageNumber: number) => {
    const recognized = ocrPages.get(pageNumber);
    const base = recognized ? recognized.items : (await getPageGeom(target, pageNumber)).items;
    return patchItems(base, patches.get(pageNumber));
  };

  /** 在指定页范围里按「正文 + 上下文」找锚点 */
  const locateIn = async (anchor: PdfTextAnchor, from: number, to: number, skip?: number) => {
    const target = pdf;
    if (!target) return null;
    for (let page = Math.max(1, from); page <= Math.min(target.numPages, to); page++) {
      if (page === skip) continue;
      const found = findInPageItems(await itemsOfPage(target, page), anchor);
      if (!found) continue;
      const rects = rectsForRange(found.index, found.match.start, found.match.end);
      if (rects.length === 0) continue;
      return { page, rects };
    }
    return null;
  };

  /**
   * 校验锚点：先看原页，再找邻近几页。
   * 只查「附近」——一本书里同一句话可能重复，全书乱找很容易把批注指到别处（D-014）。
   */
  const checkAnchors = async (list: readonly { id: string; anchorJson: string }[]): Promise<AnchorHealth[]> => {
    const target = pdf;
    if (!target) return list.map((item) => ({ id: item.id, status: 'ok' as const }));
    const out: AnchorHealth[] = [];
    for (const item of list) {
      const anchor = parseAnchor(item.anchorJson);
      if (!anchor || anchor.kind !== 'pdf') {
        out.push({ id: item.id, status: 'ok' });
        continue;
      }
      if (anchor.page > target.numPages) {
        out.push({ id: item.id, status: 'lost' });
        continue;
      }
      const own = findInPageItems(await itemsOfPage(target, anchor.page), anchor);
      if (own) {
        out.push({ id: item.id, status: 'ok' });
        continue;
      }
      const moved = await locateIn(anchor, anchor.page - 3, anchor.page + 3, anchor.page);
      out.push(moved ? { id: item.id, status: 'moved', page: moved.page, rects: moved.rects } : { id: item.id, status: 'lost' });
    }
    return out;
  };

  /** 按引文重定位：先近后远（±30 页），再全书扫一遍 */
  const relocateAnchor = async (anchorJson: string): Promise<AnchorHealth | null> => {
    const target = pdf;
    const anchor = parseAnchor(anchorJson);
    if (!target || !anchor || anchor.kind !== 'pdf') return null;
    const near = await locateIn(anchor, anchor.page - 30, anchor.page + 30);
    const hit = near ?? (await locateIn(anchor, 1, target.numPages));
    if (!hit) return null;
    return { id: '', status: hit.page === anchor.page ? 'ok' : 'moved', page: hit.page, rects: hit.rects };
  };

  // 上报给阅读器：说明条在顶栏下方参与布局，不再浮在页面上遮正文
  useEffect(() => {
    onOcrStatus?.({
      scanned,
      done: Boolean(curOcr),
      confidence: curOcr?.confidence ?? 0,
      low: curLow,
      task: ocrTask,
      error: ocrError,
      noText: !pageHasText,
      lowShown: lowConfPage === currentPage,
      paused: ocrPaused,
      queued: ocrTask ? Math.max(0, ocrTask.total - ocrTask.done) : 0,
      orientation: ocrOrientation,
      patchLost,
    });
  }, [onOcrStatus, scanned, curOcr, curLow, ocrTask, ocrError, pageHasText, lowConfPage, currentPage, ocrPaused, ocrOrientation, patchLost]);

  useImperativeHandle(
    ref,
    () => ({
      jumpTo: scrollToPage,
      getPdf: () => pdf,
      recognizeCurrent: () => void recognizePages(ocrTargets, true),
      recognizeRemaining: () => {
        const total = pdf?.numPages ?? 0;
        if (total === 0) return;
        // 已识别的页不发出来；一页都没有才提示（由阅读器读队列长度决定要不要问）
        const list: number[] = [];
        for (let page = 1; page <= total; page++) if (!ocrPages.has(page)) list.push(page);
        void recognizePages(list);
      },
      pauseOcr: () => {
        ocrPausedRef.current = true;
        setOcrPaused(true);
      },
      resumeOcr: () => {
        ocrPausedRef.current = false;
        setOcrPaused(false);
      },
      cancelOcr: () => {
        ocrCancelledRef.current = true;
        ocrPausedRef.current = false;
        setOcrPaused(false);
        // 页内识别要杀 worker 才停得下来（几十毫秒），先给个「正在停止」，
        // 否则按钮按下去像没反应，用户只会再按几次（B-062）
        setOcrTask((t) => (t ? { ...t, stage: '正在停止' } : t));
      },
      setOrientation: (next) => {
        ocrOrientationRef.current = next;
        setOcrOrientationState(next);
      },
      pageText: () => {
        const recognized = ocrPages.get(currentPage);
        if (!recognized) return null;
        // 竖排页按列还原：恒按横排聚行得到的是横跨多列的碎片，校对框里没法改（P1-8）
        return pageTextOf(recognized, { vertical: resolveVertical(settings.vertical, recognized.items) });
      },
      /**
       * 全书录文：逐页取文字层，导出 TXT 用。
       * 优先用识别（含整页校对）的结果；没有就取原生文字层，并叠上补字补丁
       * （补丁插 / 删的正是同一份 `TextItemLike[]`，所以补的字会出现在导出里）。
       * 拼文本必须走 `pageItemsToText`——文本项是排版碎片，直接 join 会把整页
       * 粘成一条长行（横排按视觉行、竖排按列，见 core/transcript.ts）。
       * 扫描件若整页都没识别，这一页就是空串——导出时由 core/export 跳过。
       */
      transcript: async () => {
        const ready = pdf;
        if (!ready) return [];
        const out: { page: number; text: string }[] = [];
        for (let page = 1; page <= ready.numPages; page++) {
          const recognized = ocrPages.get(page);
          const patch = patches.get(page) ?? null;
          if (recognized) {
            // 识别页也走同一套聚行 / 聚列：`pageTextOf` 恒按横排聚行，竖排页导出来是乱的
            const items = patchItems(recognized.items, patch);
            out.push({ page, text: pageItemsToText(items, { vertical: resolveVertical(settings.vertical, items) }) });
            continue;
          }
          try {
            const geom = await getPageGeom(ready, page);
            const items = patchItems(geom.items, patch);
            out.push({ page, text: pageItemsToText(items, { vertical: resolveVertical(settings.vertical, items) }) });
          } catch {
            out.push({ page, text: '' });
          }
        }
        return out;
      },
      applyPageText: async (text) => {
        const recognized = ocrPages.get(currentPage);
        if (!recognized) return false;
        // 竖排按列回写；段数与列数对不上时这里会抛（消息给用户看），绝不静默产出垃圾几何（P1-6）
        const next = reflowPageText(recognized, text, {
          vertical: resolveVertical(settings.vertical, recognized.items),
        });
        setOcrPages((prev) => {
          const map = new Map(prev);
          map.set(currentPage, next);
          return map;
        });
        await writeOcrPage(docRef.current.id, next);
        return true;
      },
      clearCurrentOcr: () => void clearCurrentOcr(),
      toggleLowConf: () => setLowConfPage((p) => (p === currentPage ? null : currentPage)),
      checkAnchors: (items) => checkAnchors(items),
      relocateAnchor: (anchorJson) => relocateAnchor(anchorJson),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recognizePages 每帧重建，跟 ref 走即可
    [scrollToPage, pdf, recognizePages, currentPage, ocrTargets.join(','), ocrPages, settings.vertical],
  );

  /**
   * 绘制模式下的笔势翻页（B-036）：手绘工具激活时页面不再响应拖拽滚动，
   * 但笔尖仍要能往下走。左右（翻页模式）或上下（滚动模式）各给一条窄热区，
   * 只在绘制时出现，点一下走一屏——不必先切回选择工具。
   */
  const turnEdge = (dir: -1 | 1) => {
    if (paged) {
      goToSheet(dir);
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ top: dir * el.clientHeight * 0.9, behavior: 'smooth' });
  };

  const pageProps = (pageNumber: number, ready: PDFDocumentProxy) => ({
    pdf: ready,
    pageNumber,
    scale,
    width: (sizes?.[pageNumber - 1]?.width ?? 0) * scale,
    height: (sizes?.[pageNumber - 1]?.height ?? 0) * scale,
    night,
    verticalSelection: settings.vertical,
    annotations,
    activeId,
    onSelect,
    selectionPending,
    onClearSelection,
    onOpenAnnotation,
    onAnnotatePage,
    pageOverlays: overlays.filter((o) => o.pageIndex === pageNumber),
    tool,
    brush,
    pressure,
    inkStrength,
    onPressureSource,
    eraseAccept,
    onStroke: (stroke: InkStroke) => onStroke(pageNumber, stroke),
    onEraseInk: (trace: ErasePoint[], radius: number) => onEraseInk(pageNumber, trace, radius),
    onMoveImage,
    onRemoveImage,
    onReplaceImage,
    pulseToken: pulse && pulse.page === pageNumber ? pulse.token : null,
    ocr: ocrPages.get(pageNumber) ?? null,
    showLowConf: lowConfPage === pageNumber,
    textPatch: patches.get(pageNumber) ?? null,
    textEdit,
    onTextPatchChange: (next: PageTextPatch) => savePatch(pageNumber, next),
    inputTool,
    onBoxRect: onBoxRect ? (rect: { x0: number; y0: number; x1: number; y1: number }) => onBoxRect(pageNumber, rect) : undefined,
    pendingBox: pendingBox && pendingBox.page === pageNumber ? pendingBox.rect : null,
  });

  return (
    <div ref={rootRef} className={`pdf-view pdf-view--${settings.mode}${rtl ? ' pdf-view--rtl' : ''}`}>
      {textEdit && (
        <div className="textedit-bar" role="status">
          <span className="textedit-bar__mark" aria-hidden="true">补</span>
          <span className="textedit-bar__text">
            <span className="textedit-bar__long">
              第 {currentPage} 页 · 在空白处拖一个框再输入文字；点一下已有文字即删除（再点恢复）。
            </span>
            {/* 窄屏只留一句：说明条压在页顶，多一行就多吃掉一行正文（D-093） */}
            <span className="textedit-bar__short">第 {currentPage} 页 · 拖框补字，点字删字</span>
          </span>
          <button
            type="button"
            className="btn btn--mini btn--ghost"
            disabled={!patches.has(currentPage)}
            title="撤掉本页所有补字与删除，恢复成识别/原生文字层"
            onClick={() => savePatch(currentPage, { added: [], removed: [] })}
          >
            清本页
          </button>
          <button type="button" className="btn btn--mini btn--primary" onClick={onExitTextEdit}>
            完成
          </button>
        </div>
      )}
      {error && <div className="notice notice--error">无法打开文档：{error}</div>}
      {!error && (!pdf || !currentSheet || scale <= 0) && <div className="notice">正在载入…</div>}
      {pdf && currentSheet && scale > 0 && paged && (
        <>
          <button
            type="button"
            className="pdf-nav pdf-nav--prev"
            onClick={() => goToSheet(-1)}
            disabled={atStart}
            aria-label="上一页"
            title="上一页"
          >
            {rtl ? '›' : '‹'}
          </button>
          <div className="pdf-stage" onWheel={onWheelPaged}>
            <div
              className={`pdf-sheet${rtl ? ' pdf-sheet--rtl' : ''}${isUneven(currentSheet) ? ' pdf-sheet--uneven' : ''}`}
              style={{ zoom: gestureRatio }}
            >
              {currentSheet.pages.map((pageNumber) => (
                <PdfPage key={pageNumber} {...pageProps(pageNumber, pdf)} />
              ))}
            </div>
          </div>
          <button
            type="button"
            className="pdf-nav pdf-nav--next"
            onClick={() => goToSheet(1)}
            disabled={atEnd}
            aria-label="下一页"
            title="下一页"
          >
            {rtl ? '‹' : '›'}
          </button>
        </>
      )}
      {pdf && scale > 0 && tool !== null && (
        <>
          <button
            type="button"
            className={`ink-nav ink-nav--prev${!paged ? ' ink-nav--vertical' : ''}`}
            aria-label={paged ? '上一页' : '上翻'}
            title={paged ? '上一页（点页边翻页）' : '上翻一屏（点页边翻页）'}
            onClick={() => turnEdge(-1)}
          >
            {paged ? (rtl ? '›' : '‹') : '⌃'}
          </button>
          <button
            type="button"
            className={`ink-nav ink-nav--next${!paged ? ' ink-nav--vertical' : ''}`}
            aria-label={paged ? '下一页' : '下翻'}
            title={paged ? '下一页（点页边翻页）' : '下翻一屏（点页边翻页）'}
            onClick={() => turnEdge(1)}
          >
            {paged ? (rtl ? '‹' : '›') : '⌄'}
          </button>
        </>
      )}

      {pdf && sheets.length > 0 && scale > 0 && !paged && (
        <div className="pdf-scroll" ref={scrollRef} onScroll={handleScroll}>
          {sheets.map((sheet, index) => (
            <LazySheet key={index} root={scrollRef} width={sheetWidth(sheet)} height={sheetHeight(sheet)} ratio={gestureRatio}>
              <div className={`pdf-sheet${rtl ? ' pdf-sheet--rtl' : ''}${isUneven(sheet) ? ' pdf-sheet--uneven' : ''}`}>
                {sheet.pages.map((pageNumber) => (
                  <PdfPage key={pageNumber} {...pageProps(pageNumber, pdf)} />
                ))}
              </div>
            </LazySheet>
          ))}
        </div>
      )}
    </div>
  );
});
