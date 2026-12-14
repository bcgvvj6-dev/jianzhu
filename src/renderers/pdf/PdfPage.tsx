import { useEffect, useMemo, useRef, useState } from 'react';
import { parseAnchor } from '../../core/anchor';
import type { Annotation } from '../../core/annotations';
import type { ErasePoint, ImageRect, InkStroke, Overlay } from '../../core/overlays';
import type { PageTextPatch } from '../../core/textPatch';
import type { InputTool, VerticalMode } from '../../core/settings';
import { pickCanvasBacking } from '../../core/canvasBudget';
import type { OcrPage } from '../../ocr/types';
import type { PDFDocumentProxy, PDFPageProxy } from './pdfjs';
import { HighlightLayer } from './HighlightLayer';
import { PdfTextLayer, type TextSelectionPayload } from './PdfTextLayer';
import { InkLayer, strokesForPage, type Brush, type DrawTool, type PressureSource } from './InkLayer';
import { ImageLayer } from './ImageLayer';
import { TextEditLayer, PatchTextLayer } from './TextEditLayer';

interface Props {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  /** CSS 像素下的缩放比例（1 = PDF 点） */
  scale: number;
  width: number;
  height: number;
  night: boolean;
  /** 文字方向模式：auto 时由页面几何判定（core/verticalDetect.ts） */
  verticalSelection: VerticalMode;
  annotations: readonly Annotation[];
  activeId: string | null;
  onSelect: (payload: TextSelectionPayload) => void;
  /** 浮动菜单是否打开（关闭时清掉选区预览） */
  selectionPending: boolean;
  /** 选区片段被逐个取消到空时收起菜单 */
  onClearSelection?: () => void;
  onOpenAnnotation: (annotation: Annotation) => void;
  onAnnotatePage: (page: number) => void;
  /** 本页的覆盖层（手绘与贴图） */
  pageOverlays: readonly Overlay[];
  /** 当前绘制工具；非空时让出文本选择，指针归手绘层 */
  tool: DrawTool | null;
  /** 当前笔的颜色与粗细 */
  brush: Brush;
  /** 数位板压感开关 */
  pressure: boolean;
  /** 压感强度（thinning，D-088） */
  inkStrength?: number;
  /** 压感来源上报（设备不报压感时改走速度模拟） */
  onPressureSource?: (source: PressureSource) => void;
  /** 橡皮只擦某一类笔（B-033） */
  eraseAccept?: (stroke: InkStroke) => boolean;
  onStroke: (stroke: InkStroke) => void;
  onEraseInk: (trace: ErasePoint[], radius: number) => void;
  onMoveImage: (id: string, rect: ImageRect) => void;
  onRemoveImage: (id: string) => void;
  /** 重新指定贴图文件（B-020） */
  onReplaceImage: (id: string, file: File) => void;
  /** 链接跳转后的闪烁提示（token 变化重新触发动画） */
  pulseToken: number | null;
  /** 这一页的 OCR 结果：有值即当文字层用 */
  ocr?: OcrPage | null;
  /** 标出识别置信度低的词，供人工核对 */
  showLowConf?: boolean;
  /** 文本层补丁（手工补字 / 删除误认） */
  textPatch?: PageTextPatch | null;
  /** 补字模式：整页虚化，可框选补字、点掉误认 */
  textEdit?: boolean;
  onTextPatchChange?: (patch: PageTextPatch) => void;
  /** 输入工具（D-111）：默认手型；框选工具拖框回调 onBoxRect */
  inputTool?: InputTool;
  onBoxRect?: (rect: { x0: number; y0: number; x1: number; y1: number }) => void;
  /** 框选工具拖出的框：本页匹配时进入补字模式并直接打开输入框 */
  pendingBox?: { x0: number; y0: number; x1: number; y1: number } | null;
}

const MAX_DPR = 2;
/**
 * 离屏渲染的后备像素上限：超过它就直接画到可见画布（会闪一下，但不多占一份内存）。
 * 6MP ≈ 24MB RGBA，手机上同时挂两三页也吃得消；再大就交给预算本身（D-102）。
 */
const OFFSCREEN_MAX_PIXELS = 6_000_000;
/** 与 postprocess 的 LOW_CONF 一致；单独写一份免得 PdfPage 依赖识别模块 */
const LOW_CONFIDENCE = 68;
const LONG_PRESS_MS = 550;

export function PdfPage({
  pdf,
  pageNumber,
  scale,
  width,
  height,
  night,
  verticalSelection,
  annotations,
  activeId,
  onSelect,
  selectionPending,
  onClearSelection,
  onOpenAnnotation,
  onAnnotatePage,
  pageOverlays,
  tool,
  brush,
  pressure,
  inkStrength,
  onPressureSource,
  eraseAccept,
  onStroke,
  onEraseInk,
  onMoveImage,
  onRemoveImage,
  onReplaceImage,
  pulseToken,
  ocr,
  showLowConf,
  textPatch,
  textEdit,
  onTextPatchChange,
  inputTool = 'hand',
  onBoxRect,
  pendingBox,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressFrom = useRef<{ x: number; y: number } | null>(null);

  // 页批注：页角折角 + 计数
  const pageNotes = annotations.filter((a) => {
    const anchor = parseAnchor(a.anchorJson);
    return anchor?.kind === 'page' && anchor.page === pageNumber;
  });

  // 手绘与贴图：坐标用 PDF 点空间，与缩放无关
  const pointWidth = scale > 0 ? width / scale : width;
  const pointHeight = scale > 0 ? height / scale : height;
  const strokes = useMemo(() => strokesForPage(pageOverlays, pageNumber), [pageOverlays, pageNumber]);
  const images = useMemo(() => pageOverlays.filter((o) => o.kind === 'image'), [pageOverlays]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: ReturnType<PDFPageProxy['render']> | undefined;
    setError(null);
    (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      // 高倍缩放时画布会撑到上百 MB（A4@400%+dpr2 ≈ 128MB，对开翻倍）。
      // 由预算决定后备像素，CSS 尺寸不变，只是位图没那么细——模糊胜过崩（见 core/canvasBudget）
      const backing = pickCanvasBacking(width, height, dpr);
      const viewport = page.getViewport({ scale: scale * backing.dpr });
      // 先画到离屏画布再整块贴回：直接改 canvas.width 会清空画布，重渲染期间整页是白的
      //（缩放按钮、Ctrl+=、窗口缩放都会闪一下；捏合预览已改成不重渲染，见 D-134）。
      // 离屏多占一份后备像素，超过预算的大页仍直接渲染，宁可闪一下也不多占内存。
      const offscreen = backing.width * backing.height <= OFFSCREEN_MAX_PIXELS;
      const target = offscreen ? document.createElement('canvas') : canvas;
      target.width = backing.width;
      target.height = backing.height;
      const targetCtx = target.getContext('2d');
      if (!targetCtx) throw new Error('无法创建画布');
      renderTask = page.render({ canvasContext: targetCtx, viewport });
      await renderTask.promise;
      if (cancelled || !offscreen) return;
      canvas.width = backing.width;
      canvas.height = backing.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建画布');
      ctx.drawImage(target, 0, 0);
    })().catch((err: unknown) => {
      if (cancelled || (err instanceof Error && err.name === 'RenderingCancelledException')) return;
      setError(err instanceof Error ? err.message : String(err));
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdf, pageNumber, scale, width, height]);

  /** 单击穿透：拖拽层在高亮层之上，用命中测试把点击还原给高亮块/角标 */
  const openHighlightAt = (clientX: number, clientY: number) => {
    const hit = document
      .elementsFromPoint(clientX, clientY)
      .map((node) => (node as HTMLElement).closest?.('[data-ann-id]') as HTMLElement | null)
      .find((node): node is HTMLElement => node !== null);
    const id = hit?.dataset.annId;
    if (!id) return;
    const annotation = annotations.find((a) => a.id === id);
    if (annotation) onOpenAnnotation(annotation);
  };

  const clearPress = () => {
    if (pressTimer.current !== null) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  // 触屏长按 → 为此页批注；拖动超过 8px 视为选择，取消长按；绘制 / 补字模式下不抢事件。
  // 手型（D-111）下长按由文字层判定：命中文字选词，空白才回调这里批注，故本层不再起定时器。
  const startPress = (e: React.PointerEvent) => {
    if (tool || textEdit) return;
    if (inputTool === 'hand') return;
    clearPress();
    const from = { x: e.clientX, y: e.clientY };
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      onAnnotatePage(pageNumber);
    }, LONG_PRESS_MS);
    pressFrom.current = from;
  };

  const movePress = (e: React.PointerEvent) => {
    const from = pressFrom.current;
    if (!from) return;
    if (Math.abs(e.clientX - from.x) > 8 || Math.abs(e.clientY - from.y) > 8) clearPress();
  };

  return (
    <div
      className={`pdf-page${night ? ' pdf-page--night' : ''}${tool ? ' pdf-page--drawing' : ''}${textEdit ? ' pdf-page--text-edit' : ''}`}
      data-page={pageNumber}
      style={{ width: Math.floor(width), height: Math.floor(height) }}
      onContextMenu={(e) => {
        // 页空白右键 → 为此页批注；选中文字时的右键交给浏览器复制；绘制 / 补字模式不响应
        if (tool || textEdit) return;
        if ((window.getSelection()?.toString() ?? '') !== '') return;
        e.preventDefault();
        onAnnotatePage(pageNumber);
      }}
      onPointerDown={startPress}
      onPointerMove={movePress}
      onPointerUp={clearPress}
      onPointerCancel={clearPress}
      onPointerLeave={clearPress}
    >
      <canvas ref={canvasRef} />
      <ImageLayer
        pageWidth={pointWidth}
        pageHeight={pointHeight}
        images={images}
        interactive={!tool}
        onMove={onMoveImage}
        onResize={onMoveImage}
        onRemove={onRemoveImage}
        onReplace={onReplaceImage}
      />
      {ocr && showLowConf && (
        <div className="pdf-ocr-marks" aria-hidden="true">
          {ocr.words
            .filter((w) => w.conf < LOW_CONFIDENCE)
            .map((w, i) => (
              <span
                key={i}
                style={{
                  left: w.x0 * scale,
                  top: w.y0 * scale,
                  width: Math.max(1, (w.x1 - w.x0) * scale),
                  height: Math.max(1, (w.y1 - w.y0) * scale),
                }}
              />
            ))}
        </div>
      )}
      <PdfTextLayer
        pdf={pdf}
        pageNumber={pageNumber}
        scale={scale}
        vertical={verticalSelection}
        onSelect={onSelect}
        selectionPending={selectionPending}
        onClearSelection={onClearSelection}
        onClickPage={openHighlightAt}
        ocr={ocr}
        patch={textPatch}
        inputTool={inputTool}
        onBoxRect={onBoxRect}
        onLongPressPage={() => onAnnotatePage(pageNumber)}
      />
      <HighlightLayer
        annotations={annotations}
        pageNumber={pageNumber}
        scale={scale}
        activeId={activeId}
        onOpen={onOpenAnnotation}
      />
      <InkLayer
        pageWidth={pointWidth}
        pageHeight={pointHeight}
        strokes={strokes}
        tool={textEdit ? null : tool}
        brush={brush}
        pressure={pressure}
        strength={inkStrength}
        eraseAccept={eraseAccept}
        onPressureSource={onPressureSource}
        onStroke={onStroke}
        onErase={onEraseInk}
      />
      {textEdit && onTextPatchChange && (
        <TextEditLayer
          pdf={pdf}
          pageNumber={pageNumber}
          scale={scale}
          pageWidth={pointWidth}
          pageHeight={pointHeight}
          ocr={ocr}
          patch={textPatch ?? null}
          onChange={onTextPatchChange}
          pendingBox={pendingBox}
        />
      )}
      {!textEdit && <PatchTextLayer patch={textPatch ?? null} scale={scale} night={night} />}
      {pulseToken !== null && <div key={pulseToken} className="pdf-pulse" />}
      {pageNotes.length > 0 && (
        <button
          type="button"
          className="pdf-page__fold"
          title={`本页有 ${pageNotes.length} 条页批注`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenAnnotation(pageNotes[0]!);
          }}
        >
          <span>{pageNotes.length}</span>
        </button>
      )}
      {error && <div className="pdf-page__error">第 {pageNumber} 页渲染失败：{error}</div>}
    </div>
  );
}
