import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { FONT_SIZE_MAX, FONT_SIZE_MIN, parseKeySpec, parseSettings, ZOOM_MAX, ZOOM_MIN } from '../../core/settings';
import type { InputTool } from '../../core/settings';
import { TOOLS } from '../../core/gesture/tools';
import { stepZoom } from '../../core/gesture/zoom';
import { isDictTab } from '../../core/tabs';
import { serializeAnchor, parseAnchor, type AnnotationScope, type CfiTextAnchor } from '../../core/anchor';
import { parseToc, serializeToc, tocEntryAt, type DocxBlock, type TocEntry } from '../../core/docx';
import type { Annotation, Category } from '../../core/annotations';
import { dictEntryIdOf, describeLinkTarget, type AnnotationLink } from '../../core/links';
import { annotationsToMarkdown, exportFileName, toExportAnnotation, transcriptToTxt } from '../../core/export';
import { defaultImageRect, inkColorsFor } from '../../core/overlays';
import { PdfView, type PdfViewHandle } from '../../renderers/pdf/PdfView';
import type { TextSelectionPayload } from '../../renderers/pdf/PdfTextLayer';
import { DocxView, type DocxProgress, type DocxSelectionPayload, type DocxViewHandle } from '../../renderers/docx/DocxView';
import type { Brush, DrawTool, PressureSource } from '../../renderers/pdf/InkLayer';
import { loadOutline, type OutlineItem } from '../../renderers/pdf/outline';
import { parsePdfToc, pdfTocToFlat, serializePdfToc, type FlatTocItem } from '../../core/pdfToc';
import { useLibrary, useSession } from '../store';
import { copyText } from '../clipboard';
import { pushBack } from '../../core/backStack';
import { loadAppTheme } from '../theme';
import { getPlatform } from '../../platform';
import { useAnnotations, useDocAnnotations } from '../store/annotations';
import { useLinks, useDocLinks } from '../store/links';
import { useDocOverlays, useOverlays } from '../store/overlays';
import { useDictionary } from '../store/dictionary';
import { TabBar } from './TabBar';
import { SettingsPanel } from './SettingsPanel';
import { SelectionMenu } from './SelectionMenu';
import { pageLabel } from '../../core/cnNumber';
import type { OcrStatus } from '../../renderers/pdf/PdfView';
import type { OcrOrientation } from '../../ocr/langs';
import { AnnotationSidebar } from './AnnotationSidebar';
import { TocPanel, type TocItem } from './TocPanel';
import { TocEditor } from './TocEditor';
import { PdfTocEditor } from './PdfTocEditor';
import { MetaDialog } from '../home/MetaDialog';
import { InkPanel } from './InkPanel';
import { PageTextDialog } from './PageTextDialog';
import { ZoomBar } from './ZoomBar';
import {
  loadInkPrefs,
  rememberColor,
  saveBrushPref,
  savePressurePref,
  saveStrengthPref,
} from '../store/inkPrefs';
import {
  clampSidebarWidth,
  hasSeenHint,
  loadSidebarWidth,
  markHintSeen,
  saveSidebarWidth,
} from '../store/uiPrefs';
import { DictView } from '../dict/DictView';
import { rememberReaderTheme } from '../dict/dictTheme';

/** 页 / 节 / 书批注的默认类别（保守取「解释」，用户可在侧栏改） */
const DEFAULT_SCOPE_CATEGORY: Category = 'explain';

/**
 * 链接跳转目标（B-018）：页码最直接；节要查目录；CFI 要等 DOCX 渲染。
 * 三种都可能「现在还不能跳」，所以统一进 pendingJump 排队重试。
 */
type LinkJump = { page: number } | { section: number } | { cfi: string };

/** 选区载荷：PDF 带几何与页号，DOCX 只有 CFI 与段落 id */
interface PendingSelection {
  text: string;
  anchorJson: string;
  /** PDF 页码；DOCX 为 0（无稳定页码） */
  page: number;
  at: { x: number; y: number };
  blockId?: string | null;
  /** PDF 多段选中时的段数（Ctrl 拖动追加），DOCX 恒为 1 */
  parts?: number;
  /** 引文来自 OCR：形近字可能认错，菜单要提示核对 */
  fromOcr?: boolean;
  /** 跨页选中时覆盖的页数（> 1 时菜单上标明） */
  pages?: number;
}

/** 焦点在输入类元素上：快捷键一律让路（批注正文里要打 `-`、数字与 `=`） */
function isTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  );
}

export function Reader({ onBack }: { onBack: () => void }) {
  const tabs = useSession((s) => s.tabs);
  const activeId = useSession((s) => s.activeId);
  const update = useSession((s) => s.update);
  const documents = useLibrary((s) => s.documents);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pageInput, setPageInput] = useState('');
  const pdfRef = useRef<PdfViewHandle>(null);
  const docxRef = useRef<DocxViewHandle>(null);
  const tab = tabs.find((t) => t.id === activeId);
  const doc = documents.find((d) => d.id === tab?.docId);
  /** 本书是否开了夜读（早返回之前就要算，effect 不能放在条件之后） */
  const bookNight = doc ? parseSettings(doc.settingsJson).theme === 'night' : false;
  // 本书开了夜读：整块界面转深色。主题必须打在 <html> 上——语义层与组件层只在 :root
  // 声明 var()，而 var() 在声明处求值，挂在子元素上的 data-theme 覆盖不到它们（实测顶栏会留一条浅色）。
  useEffect(() => {
    if (!bookNight) return;
    document.documentElement.dataset.theme = 'dark';
    return () => {
      document.documentElement.dataset.theme = loadAppTheme();
    };
  }, [bookNight]);
  const tabId = tab?.id;
  const tabPage = tab?.page;

  const docId = doc?.id;
  const isDocx = doc?.format === 'docx';
  const annotations = useDocAnnotations(docId);
  const overlays = useDocOverlays(docId);
  const loadAnnotations = useAnnotations((s) => s.load);
  const createAnnotation = useAnnotations((s) => s.create);
  const updateAnnotation = useAnnotations((s) => s.update);
  const loadLinks = useLinks((s) => s.load);
  const loadOverlays = useOverlays((s) => s.load);
  const appendStroke = useOverlays((s) => s.appendStroke);
  const eraseInk = useOverlays((s) => s.eraseInk);
  const undoInk = useOverlays((s) => s.undoInk);
  const redoInk = useOverlays((s) => s.redoInk);
  const clearInk = useOverlays((s) => s.clearInk);
  const inkHistory = useOverlays((s) => s.history);
  const addImage = useOverlays((s) => s.addImage);
  const moveImage = useOverlays((s) => s.moveImage);
  const removeOverlay = useOverlays((s) => s.remove);
  const replaceImage = useOverlays((s) => s.replaceImage);
  const openTab = useSession((s) => s.open);
  const openDict = useSession((s) => s.openDict);
  const updateToc = useLibrary((s) => s.updateToc);
  const updateMeta = useLibrary((s) => s.updateMeta);
  const updateSettings = useLibrary((s) => s.updateSettings);

  /** 快捷键相关设置要在「词典标签 / 无标签」早退之前读——钩子不能放在 return 之后 */
  const settingsJson = doc?.settingsJson ?? '{}';
  const keySettings = useMemo(() => parseSettings(settingsJson), [settingsJson]);
  const keyDocId = doc?.id;

  const [pending, setPending] = useState<PendingSelection | null>(null);
  /**
   * 当前页**生效**的文字方向：由 PdfView 按页面几何判定后上报（D-121）。
   * 快捷键要反转的是用户此刻看到的方向，而不是设置里的模式值——
   * `auto` 下的竖排书按一下就该变横排，而不是先把模式改成 `on`（看起来毫无变化）。
   */
  const effectiveVerticalRef = useRef(false);
  const handleEffectiveVertical = useCallback((vertical: boolean) => {
    effectiveVerticalRef.current = vertical;
  }, []);
  /** 扫描件识别状态：由 PdfView 上报，说明条在顶栏下方参与布局 */
  const [ocrStatus, setOcrStatus] = useState<OcrStatus | null>(null);
  const [ocrDismissed, setOcrDismissed] = useState(false);
  /**
   * 识别进度分两层：进度条走「本页」，文字里带「第几页 / 全书」。
   * 整本识别时总体百分比在头几百页长期是 0%——只给一个 0% 会被当成死掉了（B-062）。
   */
  const ocrPagePercent = ocrStatus?.task ? Math.round(ocrStatus.task.ratio * 100) : 0;
  const ocrBookPercent =
    ocrStatus?.task && ocrStatus.task.total > 1
      ? Math.round(((ocrStatus.task.done + ocrStatus.task.ratio) / ocrStatus.task.total) * 100)
      : null;
  /** 整页校对（B-055）：打开时取当前页识别文本 */
  const [pageTextEdit, setPageTextEdit] = useState<{ page: number; text: string } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  /** 批注侧栏宽度：拖动手柄调节，落在本地（设备属性，不随文档走） */
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);
  const resizeSidebar = (width: number) => {
    const next = clampSidebarWidth(width);
    setSidebarWidth(next);
    saveSidebarWidth(next);
  };
  /** 操作失败的轻量提示（如贴图写盘失败） */
  const [notice, setNotice] = useState<string | null>(null);
  /** 当前文档的跨文档链接：导出批注时要把「链接去向」翻成人话 */
  const docLinks = useDocLinks(docId);

  /**
   * 导出批注 Markdown。
   * 链接只导出「标签 → 人话位置」：导出物是给人读的，回读用的是数据库里的锚点 JSON。
   */
  const exportAnnotations = useCallback(async () => {
    if (!doc) return;
    const byAnnotation = new Map<string, { label: string; target: string }[]>();
    for (const link of docLinks) {
      const entryId = dictEntryIdOf(link);
      const term = entryId ? useDictionary.getState().entries.find((e) => e.id === entryId)?.term : undefined;
      const target =
        link.targetKind === 'dict'
          ? `词典：${term ?? describeLinkTarget(link.targetAnchorJson, term)}`
          : `${documents.find((d) => d.id === link.targetDocId)?.title ?? '（已删除的书）'} · ${describeLinkTarget(link.targetAnchorJson)}`;
      const list = byAnnotation.get(link.annotationId) ?? [];
      list.push({ label: link.label, target });
      byAnnotation.set(link.annotationId, list);
    }

    const md = annotationsToMarkdown(
      { title: doc.title, author: doc.author },
      annotations.map((a) => toExportAnnotation(a, byAnnotation.get(a.id) ?? [])),
    );
    try {
      const saved = await (await getPlatform()).saveTextFile(exportFileName(doc.title, 'md'), md);
      if (saved) setNotice(`已导出 ${annotations.length} 条批注。`);
    } catch (err) {
      setNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [doc, docLinks, documents, annotations]);

  /** 导出录文 TXT：逐页取文字层（识别 / 校对 / 补字都算），DOCX 暂无入口 */
  const exportTranscript = useCallback(async () => {
    if (!doc || !pdfRef.current) return;
    try {
      const pages = await pdfRef.current.transcript();
      const txt = transcriptToTxt({ title: doc.title, author: doc.author }, pages);
      const saved = await (await getPlatform()).saveTextFile(exportFileName(doc.title, 'txt'), txt);
      if (saved) {
        const filled = pages.filter((p) => p.text.trim() !== '').length;
        setNotice(filled > 0 ? `已导出 ${filled} 页录文。` : '这本书还没有可导出的录文（扫描件需先识别）。');
      }
    } catch (err) {
      setNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [doc]);
  /** 侧栏要聚焦的批注（token 变化才会重新触发，便于同一批注二次聚焦） */
  const [focus, setFocus] = useState<{ id: string; edit: boolean; token: number } | null>(null);
  const [activeAnnId, setActiveAnnId] = useState<string | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocEditing, setTocEditing] = useState(false);
  const [pdfTocEditing, setPdfTocEditing] = useState(false);
  /** 书籍信息（书名/作者/分类）对话框，顶栏「编辑」打开 */
  const [metaOpen, setMetaOpen] = useState(false);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [outlineLoading, setOutlineLoading] = useState(false);
  const outlineRef = useRef<OutlineItem[] | null>(null);
  /** DOCX 目录（存 documents.toc_json） */
  const [docxToc, setDocxToc] = useState<TocEntry[]>([]);
  const [docxBlocks, setDocxBlocks] = useState<DocxBlock[]>([]);
  const [docxProgress, setDocxProgress] = useState<DocxProgress>({ percent: 0, tocIndex: null, cfi: null });
  const focusToken = useRef(0);
  /** 手绘工具（null = 文本选择模式）与当前笔 */
  const [tool, setTool] = useState<DrawTool | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);

  /**
   * 手型的第一次提示（B-101）：默认工具是手型，第一下在正文上拖动看着像「翻页」，
   * 实际是选字——这件事只在第一次需要说明。看过一次就不再出现（跨书、跨会话）。
   */
  const [toolHint, setToolHint] = useState(() => !hasSeenHint('input-tool'));
  const dismissToolHint = () => {
    setToolHint(false);
    markHintSeen('input-tool');
  };
  useEffect(() => {
    if (!toolHint) return;
    // 12 秒后自己收走：不点也会消失，别在顶栏挂一块永久膏药
    const timer = setTimeout(() => dismissToolHint(), 12000);
    return () => clearTimeout(timer);
  }, [toolHint]);

  /**
   * 右侧三块面板（目录 / 批注 / 手绘）互斥：同时开两块会把正文挤到不足一半宽。
   * 传 null 表示全部收起。
   */
  const showPanel = (panel: 'toc' | 'sidebar' | 'tools' | null) => {
    setTocOpen(panel === 'toc');
    setSidebarOpen(panel === 'sidebar');
    setToolsOpen(panel === 'tools');
  };
  /** 笔的色、粗细与不透明度跨会话记住（B-032 / D-087），压感强度同存（D-088） */
  const initialInk = useRef(loadInkPrefs());
  const [brush, setBrushState] = useState<Brush>({
    color: initialInk.current.color,
    width: initialInk.current.width,
    alpha: initialInk.current.alpha,
  });
  const setBrush = (next: Brush) => {
    setBrushState(next);
    saveBrushPref(next.color, next.width, next.alpha);
  };
  /** 数位板压感（跨会话记住，见 store/inkPrefs） */
  const [pressure, setPressure] = useState(initialInk.current.pressure);
  const [strength, setStrength] = useState(initialInk.current.strength);
  /** 压感来源：由手绘层实测上报（设备不报压感时改走速度模拟，D-088） */
  const [pressureSource, setPressureSource] = useState<PressureSource>(initialInk.current.pressure ? 'native' : 'off');
  const [recentColors, setRecentColors] = useState<string[]>(initialInk.current.recent);
  /** 补字模式：整页虚化后框选输入文字 / 点掉误认（D-090） */
  const [textEdit, setTextEdit] = useState(false);
  /** 框选工具拖完框后待打开的补字框（D-111）：进入补字模式并直接弹输入框 */
  const [pendingBox, setPendingBox] = useState<{
    page: number;
    rect: { x0: number; y0: number; x1: number; y1: number };
  } | null>(null);
  /** pdf 实例就绪计数：目录要用同一个实例取 outline，早于此时只能拿到空 */
  const [pdfReady, setPdfReady] = useState(0);
  /** 当前这一折的页码（对开时两页），顶栏显示 6–7（B-046） */
  const [sheetPages, setSheetPages] = useState<number[]>([]);
  /** 窄屏「更多」菜单（B-048） */
  const [moreOpen, setMoreOpen] = useState(false);
  /** 失效锚点：id → 状态（只记非 ok 的，避免每次渲染都遍历） */
  const [anchorHealth, setAnchorHealth] = useState<Record<string, 'moved' | 'lost'>>({});
  /** 链接跳转后的闪烁提示 */
  const [pulse, setPulse] = useState<{ page: number; token: number } | null>(null);
  const pulseToken = useRef(0);
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 跨文档 / 需要等资源就绪的跳转（B-018）：
   * 页码立刻能跳；节要等目录、CFI 要等 DOCX 渲染完，所以统一排队。
   */
  const pendingJump = useRef<{ docId: string; jump: LinkJump } | null>(null);

  // 标签全部关闭 → 回书架
  useEffect(() => {
    if (tabs.length === 0) onBack();
  }, [tabs.length, onBack]);

  /**
   * Android 返回键：先关最上面那层浮层（对话框 → 菜单 → 选区菜单 → 侧栏 → 补字模式），
   * 都没有才由 App 退回书架。用 ref 存最新的关闭链，处理器只登记一次。
   */
  const closeTopRef = useRef<() => boolean>(() => false);
  closeTopRef.current = () => {
    if (pageTextEdit) {
      setPageTextEdit(null);
      return true;
    }
    if (metaOpen) {
      setMetaOpen(false);
      return true;
    }
    if (pdfTocEditing) {
      setPdfTocEditing(false);
      return true;
    }
    if (tocEditing) {
      setTocEditing(false);
      return true;
    }
    if (settingsOpen) {
      setSettingsOpen(false);
      return true;
    }
    if (moreOpen) {
      setMoreOpen(false);
      return true;
    }
    if (pending) {
      setPending(null);
      return true;
    }
    if (pendingBox) {
      setPendingBox(null);
      return true;
    }
    if (tocOpen || sidebarOpen || toolsOpen) {
      showPanel(null);
      return true;
    }
    if (textEdit) {
      setTextEdit(false);
      return true;
    }
    if (tool) {
      setTool(null);
      return true;
    }
    return false;
  };
  useEffect(() => pushBack(() => closeTopRef.current()), []);

  // 切换主标签时收起浮层并同步页码输入；绘制工具不跨文档
  useEffect(() => {
    setSettingsOpen(false);
    setPending(null);
    setActiveAnnId(null);
    setFocus(null);
    setTocOpen(false);
    setTocEditing(false);
    setPdfTocEditing(false);
    setMetaOpen(false);
    setTool(null);
    setTextEdit(false);
    setMoreOpen(false);
  }, [activeId]);

  useEffect(() => () => {
    if (pulseTimer.current !== null) clearTimeout(pulseTimer.current);
  }, []);
  useEffect(() => {
    setPageInput(tabPage === undefined ? '' : String(tabPage));
  }, [tabPage, tabId]);

  // 切换文档时载入批注并清空目录缓存
  useEffect(() => {
    if (docId) void loadAnnotations(docId);
  }, [docId, loadAnnotations]);
  // 链接与覆盖层随文档载入
  useEffect(() => {
    if (!docId) return;
    void loadLinks(docId);
    void loadOverlays(docId);
  }, [docId, loadLinks, loadOverlays]);

  // 跨文档链接：新标签挂载后补跳（排队与重试见下面的 applyJump）
  useEffect(() => {
    outlineRef.current = null;
    setOutline([]);
    setDocxProgress({ percent: 0, tocIndex: null, cfi: null });
    setDocxBlocks([]);
  }, [docId]);

  /**
   * 校验文字批注的锚点是否还对得上（B-007）。
   * 只在 pdf.js 就绪后做一次：每页文本有缓存，几十条批注也只是几十次查表。
   */
  useEffect(() => {
    if (isDocx || !pdfReady) return;
    const list = annotations
      .filter((a) => parseAnchor(a.anchorJson)?.kind === 'pdf')
      .map((a) => ({ id: a.id, anchorJson: a.anchorJson }));
    if (list.length === 0) {
      setAnchorHealth({});
      return;
    }
    let alive = true;
    void pdfRef.current
      ?.checkAnchors(list)
      .then((rows) => {
        if (!alive) return;
        const next: Record<string, 'moved' | 'lost'> = {};
        for (const row of rows) if (row.status !== 'ok') next[row.id] = row.status;
        setAnchorHealth(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isDocx, pdfReady, annotations]);
  /**
   * 一键切换横排/竖排（D-052）：单击修饰键才触发。
   * 判定守得很紧，因为 Shift 本身是选区扩展键：
   * 按下后只要发生过别的按键、指针按下（拖选）或已有非折叠选区，就不切换。
   */
  useEffect(() => {
    const key = keySettings.verticalKey;
    if (!keyDocId || key === 'off') return;
    const toggle = () => {
      const state = useLibrary.getState();
      const current = state.documents.find((d) => d.id === keyDocId);
      if (!current) return;
      // DOCX 是流式排版，没有几何可判，只有明确选了 `on` 才竖排
      const shown = current.format === 'docx'
        ? parseSettings(current.settingsJson).vertical === 'on'
        : effectiveVerticalRef.current;
      void state.updateSettings(keyDocId, { vertical: shown ? 'off' : 'on' });
    };

    // 自定义组合键（B-042）：按下即切，不必等抬起；修饰键用 event 自身的状态判断
    const spec = parseKeySpec(key);
    if (spec) {
      const onCombo = (e: KeyboardEvent) => {
        if (e.repeat || isTextField(e.target)) return;
        if (e.code !== spec.code) return;
        if (e.ctrlKey !== spec.ctrl || e.altKey !== spec.alt || e.shiftKey !== spec.shift || e.metaKey !== spec.meta) return;
        e.preventDefault();
        toggle();
      };
      window.addEventListener('keydown', onCombo);
      return () => window.removeEventListener('keydown', onCombo);
    }

    const code = key === 'left-shift' ? 'ShiftLeft' : 'ShiftRight';
    let armed = false;
    const disarm = () => {
      armed = false;
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.code === code) {
        armed = !e.repeat && !isTextField(e.target);
        return;
      }
      // 另一个 Shift 或任何组合键都算「在用 Shift 做别的事」
      if (e.key !== 'Shift') armed = false;
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code !== code || !armed) return;
      armed = false;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      toggle();
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('pointerdown', disarm, true);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('pointerdown', disarm, true);
    };
  }, [keySettings.verticalKey, keyDocId]);

  /**
   * 桌面端缩放快捷键（P1-5）：`Ctrl/⌘ + =`、`Ctrl/⌘ + -`、`Ctrl/⌘ + 0`。
   *
   * 与缩放条按钮、触控板捏合走同一条提交路径（`updateSettings`），所以三处口径一致：
   * 都是乘法步进（`stepZoom`，每格 ×1.1），`Ctrl+0` 回到「适宽 100%」/「18 磅」。
   * 焦点在输入框里时让路——批注正文要打 `-`、数字和 `=`。
   * `Ctrl+滚轮` 由各视图自己的 wheel 处理（D-117），这里只管键盘。
   */
  useEffect(() => {
    if (!doc) return;
    const docId = doc.id;
    const docx = doc.format === 'docx';
    const min = docx ? FONT_SIZE_MIN : ZOOM_MIN;
    const max = docx ? FONT_SIZE_MAX : ZOOM_MAX;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (isTextField(e.target)) return;
      const dir: 1 | -1 | 0 =
        e.key === '=' || e.key === '+' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0;
      if (dir === 0 && e.key !== '0') return;
      e.preventDefault();
      // 从 store 现取，而不是闭包里的 `settings`：按住键连发时，闭包那份可能落后一帧
      const state = useLibrary.getState();
      const current = state.documents.find((d) => d.id === docId);
      if (!current) return;
      if (dir === 0) {
        void state.updateSettings(docId, docx ? { fontSize: 18 } : { zoom: 100 });
        return;
      }
      const cur = parseSettings(current.settingsJson);
      void state.updateSettings(
        docId,
        docx ? { fontSize: stepZoom(cur.fontSize, dir, min, max) } : { zoom: stepZoom(cur.zoom, dir, min, max) },
      );
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc]);

  /**
   * 目录数据只在「本文档的 toc_json 变了」时重解析。
   * 曾经把 documents 数组放进依赖：改任一本书的设置（含切竖向）都会换数组，
   * 于是目录被清空且不会重取——「开目录→切竖向→目录空了」就是这么来的。
   */
  const docTocJson = documents.find((d) => d.id === docId)?.tocJson ?? '{}';
  useEffect(() => {
    setDocxToc(parseToc(docTocJson));
  }, [docId, docTocJson]);

  /**
   * PDF 目录来源：自定义目录（toc_json）优先，没有才回落到内嵌书签（D-048）。
   * 自定义目录里 index 就是数组下标，节批注的 tocIndex 直接对齐它。
   */
  const pdfToc = useMemo(() => (isDocx ? [] : parsePdfToc(docTocJson)), [isDocx, docTocJson]);
  const tocEntries = useMemo<FlatTocItem[]>(
    () => (isDocx ? [] : pdfToc.length > 0 ? pdfTocToFlat(pdfToc) : outline),
    [isDocx, pdfToc, outline],
  );

  /** 目录只取一次，供目录面板与「本节标注」共用；空结果不缓存，pdf 就绪后还能重试 */
  const ensureOutline = useCallback(async (): Promise<OutlineItem[]> => {
    if (outlineRef.current && outlineRef.current.length > 0) return outlineRef.current;
    const pdf = pdfRef.current?.getPdf();
    if (!pdf) return [];
    const items = await loadOutline(pdf);
    if (items.length > 0) outlineRef.current = items;
    setOutline(items);
    return items;
  }, []);

  // 打开目录时读取 outline；pdf 实例就绪（pdfReady）后再补一次，避免文档还在载入时拿到空目录
  useEffect(() => {
    if (!tocOpen || isDocx) return;
    let alive = true;
    setOutlineLoading(true);
    void ensureOutline().then((items) => {
      if (!alive) return;
      setOutline(items);
      setOutlineLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [tocOpen, ensureOutline, isDocx, pdfReady]);

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  // 记下最近一次阅读的主题：词典页没有文档设置，靠它「跟随夜读」（B-028）
  useEffect(() => {
    if (!keyDocId) return;
    rememberReaderTheme(keySettings.theme);
  }, [keyDocId, keySettings.theme]);

  /**
   * 执行一次链接跳转；返回 false 表示「资源还没就绪，稍后再试」。
   * 页码永远立刻可跳；节要目录、CFI 要 DOCX 视图，两者未就绪时由调用方的
   * pendingJump 保留请求，等依赖变化（目录到位 / 进度推进）再重试。
   */
  const applyJump = useCallback(
    (jump: LinkJump): boolean => {
      const state = useSession.getState();
      const currentTab = state.tabs.find((t) => t.id === state.activeId);
      if (!currentTab) return false;
      const paged = keySettings.mode === 'paged';

      if ('page' in jump) {
        const total = doc?.pageCount ?? 0;
        const page = total > 0 ? Math.min(Math.max(1, jump.page), total) : Math.max(1, jump.page);
        if (paged) update(currentTab.id, { page });
        else pdfRef.current?.jumpTo(page);
        return true;
      }

      if ('section' in jump) {
        if (isDocx) {
          const entry = tocEntryAt(docxToc, jump.section);
          if (!entry) return false;
          void docxRef.current?.jumpToToc(entry);
          return true;
        }
        const item = tocEntries.find((o) => o.index === jump.section);
        if (!item) return false;
        if (paged) update(currentTab.id, { page: item.page });
        else pdfRef.current?.jumpTo(item.page);
        return true;
      }

      if (!isDocx) return true;
      const handle = docxRef.current;
      if (!handle) return false;
      void handle
        .jumpToAnchor({ kind: 'cfi', cfi: jump.cfi, prefix: '', suffix: '', text: '' })
        .then((ok) => {
          if (ok) pendingJump.current = null;
        })
        .catch(() => undefined);
      // 由 promise 收尾：成功即清除，失败留待下次依赖变化重试
      return false;
    },
    [doc?.pageCount, docxToc, isDocx, keySettings.mode, tocEntries, update],
  );

  /** 待跳转：目标文档的目录 / DOCX 就绪后再执行（依赖变化即重试） */
  useEffect(() => {
    const target = pendingJump.current;
    if (!target || target.docId !== docId) return;
    if (applyJump(target.jump)) pendingJump.current = null;
  }, [activeId, applyJump, docId, docxProgress.percent, pdfReady]);

  // 词典标签：不绑定文档，独立页面（D-036）
  if (isDictTab(tab)) {
    return (
      <div className="reader reader--dict">
        <DictView onBack={onBack} />
        <TabBar />
      </div>
    );
  }

  if (!tab || !doc) {
    return (
      <div className="reader reader--empty">
        <button type="button" className="btn" onClick={onBack}>返回书架</button>
      </div>
    );
  }

  const settings = parseSettings(doc.settingsJson);
  const night = settings.theme === 'night';

  const submitPage = () => {
    const n = Number.parseInt(pageInput, 10);
    if (!Number.isFinite(n)) {
      setPageInput(String(tab.page));
      return;
    }
    const clamped = Math.min(Math.max(1, n), doc.pageCount || 1);
    if (settings.mode === 'paged') update(tab.id, { page: clamped });
    else pdfRef.current?.jumpTo(clamped);
    setPageInput(String(clamped));
  };

  /** 打开侧栏并聚焦某条批注；edit = 是否直接进编辑态 */
  const openInSidebar = (annotation: Annotation, edit = false) => {
    showPanel('sidebar');
    setActiveAnnId(annotation.id);
    focusToken.current += 1;
    setFocus({ id: annotation.id, edit, token: focusToken.current });
  };

  const createScoped = async (
    scope: AnnotationScope,
    anchorJson: string,
    quoteText: string,
    category: Category = DEFAULT_SCOPE_CATEGORY,
  ) => {
    const annotation = await createAnnotation({
      docId: doc.id,
      category,
      scope,
      anchorJson,
      quoteText,
      noteMd: '',
    });
    openInSidebar(annotation);
  };

  const onSelect = (payload: TextSelectionPayload | DocxSelectionPayload) => {
    setPending({
      text: payload.text,
      anchorJson: payload.anchorJson,
      page: payload.page,
      at: payload.at,
      blockId: 'blockId' in payload ? payload.blockId : null,
      parts: 'parts' in payload ? payload.parts : 1,
      fromOcr: 'fromOcr' in payload ? payload.fromOcr : false,
      pages: 'pages' in payload ? payload.pages : 1,
    });
    if (!isDocx) void ensureOutline();
  };

  /** 由页码找所在节（目录项里的最后一个起始页 ≤ 当前页） */
  const sectionForPage = async (page: number): Promise<OutlineItem | null> => {
    const items = tocEntries.length > 0 ? tocEntries : await ensureOutline();
    let hit: OutlineItem | null = null;
    for (const item of items) if (item.page <= page) hit = item;
    return hit;
  };

  /** 浮动菜单提交：类别 + 范围都明确点了才落一条批注 */
  const commitSelection = async (category: Category, scope: AnnotationScope, quote?: string) => {
    if (!pending) return;
    let anchorJson = pending.anchorJson;
    // 引文可以是手改过的：位置仍按选区几何与原文字定位（D-065）
    let quoteText = (quote ?? pending.text).trim() || pending.text;
    if (scope === 'page') {
      if (isDocx) return;
      anchorJson = serializeAnchor({ kind: 'page', page: pending.page });
      quoteText = `第 ${pending.page} 页`;
    } else if (scope === 'book') {
      anchorJson = serializeAnchor({ kind: 'book' });
      quoteText = doc.title;
    } else if (scope === 'section') {
      if (isDocx) {
        const entry = docxProgress.tocIndex === null ? null : tocEntryAt(docxToc, docxProgress.tocIndex);
        if (!entry) return;
        anchorJson = serializeAnchor({ kind: 'section', tocIndex: entry.index });
        quoteText = entry.title;
      } else {
        const item = await sectionForPage(pending.page);
        if (!item) return;
        anchorJson = serializeAnchor({ kind: 'section', tocIndex: item.index });
        quoteText = item.title;
      }
    }
    setPending(null);
    await createScoped(scope, anchorJson, quoteText, category);
  };

  const copySelection = (quote: string) => {
    if (!pending) return;
    void copyText(quote.trim() || pending.text);
    setPending(null);
  };

  const annotatePage = (page: number) => {
    if (isDocx) return;
    const existing = annotations.find((a) => {
      const anchor = parseAnchor(a.anchorJson);
      return anchor?.kind === 'page' && anchor.page === page;
    });
    if (existing) {
      openInSidebar(existing);
      return;
    }
    void createScoped('page', serializeAnchor({ kind: 'page', page }), `第 ${page} 页`);
  };

  const annotateBook = () => {
    const existing = annotations.find((a) => a.scope === 'book');
    if (existing) {
      openInSidebar(existing);
      return;
    }
    void createScoped('book', serializeAnchor({ kind: 'book' }), doc.title);
  };

  const annotateSection = (item: TocItem) => {
    void createScoped('section', serializeAnchor({ kind: 'section', tocIndex: item.index }), item.title);
  };

  /**
   * 链接跳转：文档目标在新标签打开并闪烁定位；词典目标开词典标签并聚焦词条。
   * 目标已删除时链接在侧栏即灰显，不会走到这里。
   *
   * 目标是「页」「节」「正文一处（CFI）」三种之一（B-018）：页能立刻跳，
   * 节与 CFI 要等目标文档的目录 / 渲染就绪，统一交给 pendingJump 排队。
   */
  const navigateLink = (link: AnnotationLink) => {
    if (link.targetKind === 'dict') {
      const entryId = dictEntryIdOf(link);
      if (!entryId) return;
      if (!useDictionary.getState().entries.some((e) => e.id === entryId)) return;
      openDict();
      useDictionary.getState().focus(entryId);
      return;
    }
    const targetDoc = documents.find((d) => d.id === link.targetDocId);
    if (!targetDoc) return;
    const anchor = parseAnchor(link.targetAnchorJson);
    if (!anchor) return;

    const jump: LinkJump =
      anchor.kind === 'section'
        ? { section: anchor.tocIndex }
        : anchor.kind === 'cfi'
          ? { cfi: anchor.cfi }
          : anchor.kind === 'book'
            ? { page: 1 }
            : { page: anchor.page };

    // 页 / 文本目标能当场算出页码，用来闪烁提示；节与 CFI 定位后由渲染器自己高亮
    const knownPage = anchor.kind === 'pdf' || anchor.kind === 'page' ? anchor.page : null;
    if (knownPage !== null) {
      pulseToken.current += 1;
      setPulse({ page: knownPage, token: pulseToken.current });
      if (pulseTimer.current !== null) clearTimeout(pulseTimer.current);
      pulseTimer.current = setTimeout(() => setPulse(null), 1800);
    }

    if (link.targetDocId !== doc.id) {
      pendingJump.current = { docId: link.targetDocId, jump };
      openTab(link.targetDocId, knownPage ?? 1);
      return;
    }
    pendingJump.current = { docId: link.targetDocId, jump };
    if (applyJump(jump)) pendingJump.current = null;
  };

  /** 贴图：落在当前页，尺寸按页宽 40% 与图片比例算，居中（仅 PDF） */
  const pickImage = async (file: File) => {
    if (isDocx) {
      setNotice('DOCX 暂不支持贴图批注。');
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const ext = (file.name.split('.').pop() ?? 'png').toLowerCase();
      let ratio = 1;
      try {
        const bitmap = await createImageBitmap(file);
        ratio = bitmap.width / Math.max(1, bitmap.height);
        bitmap.close();
      } catch {
        /* 解码失败按方图处理 */
      }
      const pdf = pdfRef.current?.getPdf();
      if (!pdf) return;
      const viewport = (await pdf.getPage(tab.page)).getViewport({ scale: 1 });
      const rect = defaultImageRect(viewport.width, viewport.height, ratio);
      await addImage(doc.id, tab.page, bytes, ext, rect);
    } catch (err) {
      setNotice(`贴图失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const jumpToAnnotation = (annotation: Annotation) => {
    const anchor = parseAnchor(annotation.anchorJson);
    if (!anchor) return;
    setActiveAnnId(annotation.id);
    if (isDocx) {
      if (anchor.kind === 'cfi') void docxRef.current?.jumpToAnchor(anchor as CfiTextAnchor);
      else if (anchor.kind === 'section') {
        const entry = tocEntryAt(docxToc, anchor.tocIndex);
        if (entry) void docxRef.current?.jumpToToc(entry);
      }
      return;
    }
    if (anchor.kind === 'pdf') {
      if (settings.mode === 'paged') update(tab.id, { page: anchor.page });
      else pdfRef.current?.jumpTo(anchor.page);
    } else if (anchor.kind === 'page') {
      if (settings.mode === 'paged') update(tab.id, { page: anchor.page });
      else pdfRef.current?.jumpTo(anchor.page);
    } else if (anchor.kind === 'section') {
      const item = tocEntries.find((o) => o.index === anchor.tocIndex);
      if (item) {
        if (settings.mode === 'paged') update(tab.id, { page: item.page });
        else pdfRef.current?.jumpTo(item.page);
      }
    }
  };

  /** 失效锚点：按引文重新定位，成功后把新几何写回批注（文字不动） */
  const relocateAnnotation = async (annotation: Annotation) => {
    setAnchorHealth((prev) => {
      const next = { ...prev };
      delete next[annotation.id];
      return next;
    });
    const result = await pdfRef.current?.relocateAnchor(annotation.anchorJson);
    if (!result || !result.page || !result.rects) {
      setNotice('按引文也没找到这段文字，可能已不在本书里。');
      return;
    }
    const anchor = parseAnchor(annotation.anchorJson);
    if (!anchor || anchor.kind !== 'pdf') return;
    const nextAnchor = {
      ...anchor,
      page: result.page,
      rects: result.rects.map((r) => [r.x0, r.y0, r.x1, r.y1] as [number, number, number, number]),
      // 跨页段与重定位结果对不上：位置变了就退回单页锚点，宁可少一段也不猜
      pages: undefined,
    };
    await updateAnnotation(doc.id, annotation.id, { anchorJson: serializeAnchor(nextAnchor) });
    if (settings.mode === 'paged') update(tab.id, { page: result.page });
    else pdfRef.current?.jumpTo(result.page);
  };

  /** 目录面板条目：PDF 用 outline，DOCX 用 toc_json */
  const tocItems: TocItem[] = isDocx
    ? docxToc.map((entry) => ({ index: entry.index, title: entry.title, depth: Math.max(0, entry.level - 1) }))
    : tocEntries.map((item) => ({ index: item.index, title: item.title, depth: item.depth, page: item.page }));

  const tocCurrentIndex = isDocx
    ? docxProgress.tocIndex
    : (() => {
        let hit: number | null = null;
        for (const item of tocEntries) if (item.page <= tab.page) hit = item.index;
        return hit;
      })();

  /** 书耳上的题名：当前页所属的最后一节（没有目录就只显示页码） */
  const earTitle = (() => {
    if (isDocx) return '';
    let title = '';
    for (const item of tocEntries) if (item.page <= tab.page) title = item.title;
    return title;
  })();

  const jumpToTocItem = (item: TocItem) => {
    if (isDocx) {
      const entry = tocEntryAt(docxToc, item.index);
      if (entry) void docxRef.current?.jumpToToc(entry);
      return;
    }
    if (item.page === undefined) return;
    if (settings.mode === 'paged') update(tab.id, { page: item.page });
    else pdfRef.current?.jumpTo(item.page);
  };

  const saveToc = (entries: TocEntry[]) => {
    setDocxToc(entries);
    setTocEditing(false);
    void updateToc(doc.id, serializeToc(entries));
  };

  /** 橡皮范围：界面不再暴露「只擦某一类」（D-087 荧光已并入笔），一律全擦 */
  const eraseAccept = undefined;
  /** 本页的撤销栈：切页/换书后自然为空 */
  const pageHistory = doc ? inkHistory[`${doc.id}:${tab.page}`] : undefined;
  const canUndo = Boolean(pageHistory && pageHistory.past.length > 0);
  const canRedo = Boolean(pageHistory && pageHistory.future.length > 0);

  /** 书口进度：左侧竹帘边缘那道朱线，兼作进度指示 */
  const readPercent = isDocx
    ? docxProgress.percent
    : doc.pageCount > 0
      ? Math.min(100, Math.max(0, Math.round((tab.page / doc.pageCount) * 100)))
      : 0;

  return (
    <div
      className={`reader${night ? ' reader--night' : ''}${settings.direction === 'rtl' ? ' reader--rtl' : ''}`}
      style={{ '--read': `${readPercent}%` } as CSSProperties}
    >
      <header className="reader__bar">
        <button type="button" className="btn btn--ghost" onClick={onBack} title="返回书架">‹ 书架</button>
        <div className="reader__title" title={doc.title}>{doc.title}</div>
        {isDocx ? (
          <div className="reader__pager reader__pager--docx" aria-label="阅读进度">
            {/* 0% 不是「没加载」，是「还在篇首」——写 0% 像出错（B-102） */}
            <span className={`reader__total${docxProgress.percent === 0 ? ' reader__total--head' : ''}`}>
              {docxProgress.percent === 0 ? '篇首' : `${docxProgress.percent}%`}
            </span>
          </div>
        ) : (
          <div className="reader__pager">
            <input
              className="input input--page"
              type="number"
              min={1}
              max={doc.pageCount || 1}
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitPage();
              }}
              onBlur={submitPage}
              aria-label="页码"
            />
            <span className="reader__total">/ {doc.pageCount}</span>
            {sheetPages.length > 1 && (
              <span className="reader__range" title="对开时这一折的页码范围">
                {Math.min(...sheetPages)}–{Math.max(...sheetPages)}
              </span>
            )}
          </div>
        )}
        <button
          type="button"
          className={`btn btn--ghost${tocOpen ? ' btn--on' : ''}`}
          onClick={() => showPanel(tocOpen ? null : 'toc')}
          title="目录：点条目跳转，可手工编辑"
          aria-expanded={tocOpen}
        >
          目录
        </button>
        <button
          type="button"
          className={`btn btn--ghost${sidebarOpen ? ' btn--on' : ''}`}
          onClick={() => showPanel(sidebarOpen ? null : 'sidebar')}
          title="批注：三类四范围，可在侧栏写笔记"
          aria-expanded={sidebarOpen}
        >
          批注
        </button>
        {!isDocx && (
          <button
            type="button"
            className={`btn btn--ghost${toolsOpen ? ' btn--on' : ''}`}
            onClick={() => {
              const next = !toolsOpen;
              showPanel(next ? 'tools' : null);
              // 开面板就先把笔选上（B-096）：没选工具时拖页面毫无反应，
              // 用户会以为「手绘坏了」——面板一开就是「我要写」，笔该是现成的。
              if (next && tool === null) setTool('pen');
            }}
            title="手绘与贴图：笔、橡皮，可调粗细与透明度"
            aria-expanded={toolsOpen}
          >
            手绘
          </button>
        )}
        {!isDocx && (
          <button
            type="button"
            className={`btn btn--ghost${textEdit ? ' btn--on' : ''}`}
            onClick={() => {
              // 补字与绘制、面板互斥：虚化整页时不该还有别的东西抢指针
              showPanel(null);
              setTool(null);
              const next = !textEdit;
              setTextEdit(next);
              if (!next) {
                setPendingBox(null);
                if (settings.inputTool === 'box') void updateSettings(doc.id, { inputTool: 'hand' });
              }
            }}
            title="补字：整页虚化后框选一块地方输入文字，或点掉认错的字"
            aria-expanded={textEdit}
          >
            补字
          </button>
        )}
        {!isDocx && (
          <span className="reader__hintwrap">
            <button
              type="button"
              className={`btn btn--ghost reader__btn--secondary${settings.inputTool !== 'select' ? ' btn--on' : ''}`}
              onClick={() => {
                const order: InputTool[] = ['hand', 'box', 'select'];
                const next = order[(order.indexOf(settings.inputTool) + 1) % order.length]!;
                void updateSettings(doc.id, { inputTool: next });
                if (next === 'box') {
                  // 框选就是补字入口，先把绘制与面板让开
                  showPanel(null);
                  setTool(null);
                }
                dismissToolHint();
              }}
              title={`输入工具：${TOOLS[settings.inputTool].label}——${TOOLS[settings.inputTool].hint}（点按切换）`}
            >
              {TOOLS[settings.inputTool].label}
            </button>
            {toolHint && (
              <span className="reader__hint" role="note">
                拖空白＝平移，拖文字＝选字
                <button
                  type="button"
                  className="reader__hint-close"
                  aria-label="知道了"
                  onClick={dismissToolHint}
                >
                  ×
                </button>
              </span>
            )}
          </span>
        )}
        <span className="reader__sep" aria-hidden="true" />
        <button
          type="button"
          className="btn btn--ghost reader__dict reader__btn--secondary"
          onClick={() => openDict()}
          title="自输词典：另开一标签查阅字词与句式"
        >
          词典
        </button>
        <span className="reader__sep reader__btn--secondary" aria-hidden="true" />
        <button
          type="button"
          className="btn btn--ghost reader__btn--secondary"
          onClick={() => setMetaOpen(true)}
          title="书籍信息：书名、作者、分类与目录"
          aria-label="书籍信息"
        >
          <span className="btn__wide">书籍信息</span>
          <span className="btn__narrow" aria-hidden="true">信息</span>
        </button>
        <button
          type="button"
          className={`btn btn--ghost reader__btn--secondary${settingsOpen ? ' btn--on' : ''}`}
          onClick={() => setSettingsOpen((v) => !v)}
          title="阅读设置：翻页方式、排布、纸色与竖排"
          aria-expanded={settingsOpen}
          aria-label="阅读设置"
        >
          <span className="btn__wide">阅读设置</span>
          <span className="btn__narrow" aria-hidden="true">设置</span>
        </button>
        {/* 窄屏：词典 / 书籍信息 / 阅读设置收进这里，顶栏不再横向滚动（B-048） */}
        <button
          type="button"
          className={`btn btn--ghost reader__more${moreOpen ? ' btn--on' : ''}`}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          title="更多"
          onClick={(e) => {
            e.stopPropagation();
            setMoreOpen((v) => !v);
          }}
        >
          更多
        </button>
        {moreOpen && (
          <div className="menu reader__more-menu" role="menu">
            <button type="button" className="menu__item" role="menuitem" onClick={() => { setMoreOpen(false); openDict(); }}>
              词典
            </button>
            <button type="button" className="menu__item" role="menuitem" onClick={() => { setMoreOpen(false); setMetaOpen(true); }}>
              书籍信息
            </button>
            <button type="button" className="menu__item" role="menuitem" onClick={() => { setMoreOpen(false); setSettingsOpen(true); }}>
              阅读设置
            </button>
            <button type="button" className="menu__item" role="menuitem" onClick={() => { setMoreOpen(false); void exportAnnotations(); }}>
              导出批注（Markdown）
            </button>
            {!isDocx && (
              <button type="button" className="menu__item" role="menuitem" onClick={() => { setMoreOpen(false); void exportTranscript(); }}>
                导出录文（TXT）
              </button>
            )}
          </div>
        )}
      </header>

      {!isDocx && (ocrStatus?.scanned || ocrStatus?.noText) && !ocrDismissed && (
        <div className="ocr-bar" role="status">
          <span className={`ocr-bar__mark${ocrStatus.done ? ' ocr-bar__mark--ok' : ''}`} aria-hidden="true">
            {ocrStatus.done ? '字' : '影'}
          </span>
          <span className="ocr-bar__text">
            {ocrStatus.task ? (
              <>
                识别中{ocrStatus.task.total > 1 ? ` 第 ${ocrStatus.task.done + 1}/${ocrStatus.task.total} 页` : ''} {ocrPagePercent}%
                <span className="ocr-bar__stage">
                  {' '}· {ocrStatus.task.stage}
                  {ocrBookPercent !== null && ` · 全书 ${ocrBookPercent}%`}
                </span>
              </>
            ) : ocrStatus.done ? (
              <>
                本页已识别（置信度 {Math.round(ocrStatus.confidence)}%），可以选字批注
                {ocrStatus.low > 0 && `；${ocrStatus.low} 处把握不大`}
                {ocrStatus.confidence < 60 && '；这一页认得不太好，可在「方向」里手动指认后重认。繁体影印本请改选「横排（繁）」或「竖排（繁）」再认'}
                {ocrStatus.patchLost > 0 && `；${ocrStatus.patchLost} 处删字对不上原位置（重认后框变了），进「补字」重新点一下`}
              </>
            ) : ocrStatus.scanned ? (
              '扫描件没有文字层：识别本页后即可选字、批注、设链接。'
            ) : (
              '此页没有文字层：识别后即可选字、批注、设链接。'
            )}
          </span>
          {ocrStatus.task && (
            <>
              <button
                type="button"
                className="btn btn--mini"
                onClick={() => (ocrStatus.paused ? pdfRef.current?.resumeOcr() : pdfRef.current?.pauseOcr())}
              >
                {ocrStatus.paused ? '继续' : '暂停'}
              </button>
              <button type="button" className="btn btn--mini btn--ghost" onClick={() => pdfRef.current?.cancelOcr()}>
                取消
              </button>
            </>
          )}
          {ocrStatus.task && (
            <span className="ocr-bar__bar" aria-hidden="true">
              <i style={{ width: `${ocrPagePercent}%` }} />
            </span>
          )}
          {!ocrStatus.task && !ocrStatus.done && (
            <button type="button" className="btn btn--mini btn--primary" onClick={() => pdfRef.current?.recognizeCurrent()}>
              识别本页
            </button>
          )}
          {!ocrStatus.task && !textEdit && (
            <button
              type="button"
              className="btn btn--mini btn--ghost"
              title="整页虚化后框选一块地方手工补字；点一下认错的字即删除"
              onClick={() => {
                showPanel(null);
                setTool(null);
                setTextEdit(true);
              }}
            >
              补字
            </button>
          )}
          {!ocrStatus.task && (
            <button
              type="button"
              className="btn btn--mini btn--ghost"
              title="只识别还没有结果的页，可随时暂停或取消，已识别的页会保留"
              onClick={() => {
                // 一页都没有时先问一句：整本识别很费电，不该一点就开
                const total = doc?.pageCount ?? 0;
                if (total > 0 && ocrStatus.queued === 0) {
                  setNotice('整本识别会逐页跑，743 页大约一小时；可以随时暂停、取消，已识别的页会保留。');
                }
                pdfRef.current?.recognizeRemaining();
              }}
            >
              整本识别
            </button>
          )}
          {!ocrStatus.task && (
            <select
              className="input ocr-bar__orient"
              aria-label="版面方向"
              title="竖排书直接指认竖排，可省掉一次整页尝试；繁体影印本请选带「繁」的两档（自动只按简体择优）"
              value={ocrStatus.orientation}
              onChange={(e) => pdfRef.current?.setOrientation(e.target.value as OcrOrientation)}
            >
              <option value="auto">方向自动</option>
              <option value="horizontal">横排</option>
              <option value="vertical">竖排</option>
              <option value="horizontal-tra">横排（繁）</option>
              <option value="vertical-tra">竖排（繁）</option>
            </select>
          )}
          {!ocrStatus.task && ocrStatus.done && ocrStatus.low > 0 && (
            <button
              type="button"
              className={`btn btn--mini${ocrStatus.lowShown ? ' btn--on' : ''}`}
              title="在页面上框出识别把握不大的字，便于对照原图改正"
              onClick={() => pdfRef.current?.toggleLowConf()}
            >
              存疑 {ocrStatus.low}
            </button>
          )}
          {!ocrStatus.task && ocrStatus.done && (
            <>
              <button type="button" className="btn btn--mini btn--ghost" onClick={() => pdfRef.current?.recognizeCurrent()}>
                重做
              </button>
              <button
                type="button"
                className="btn btn--mini btn--ghost"
                title="整页文字逐行校对，改完回写识别结果"
                onClick={() => {
                  const text = pdfRef.current?.pageText();
                  if (text === null || text === undefined) {
                    setNotice('这一页还没有识别结果。');
                    return;
                  }
                  setPageTextEdit({ page: tab.page, text });
                }}
              >
                校对
              </button>
              <button type="button" className="btn btn--mini btn--ghost" onClick={() => pdfRef.current?.clearCurrentOcr()}>
                清除
              </button>
            </>
          )}
          <button type="button" className="btn btn--mini btn--ghost" onClick={() => setOcrDismissed(true)}>
            收起
          </button>
        </div>
      )}
      {!isDocx && ocrStatus?.error && (
        <div className="notice notice--error reader__notice">
          识别失败：{ocrStatus.error}
        </div>
      )}

      <div className="reader__main">
        {/* 汗青竹帘（D-080）：纯装饰层，压在 .reader 底纹之上、任何面板之下 */}
        <div className="reader__curtain" aria-hidden="true" />
        {!isDocx && (
          <div className="reader__ear" aria-hidden="true" title={earTitle || undefined}>
            <span className="reader__ear-page">{pageLabel(tab.page)}</span>
            {earTitle && <span className="reader__ear-title">{earTitle}</span>}
          </div>
        )}
        {notice && (
          <div className="notice notice--error reader__notice">
            {notice}
            <button type="button" className="btn btn--mini btn--ghost" onClick={() => setNotice(null)}>知道了</button>
          </div>
        )}
        {isDocx ? (
          <DocxView
            key={tab.id}
            ref={docxRef}
            doc={doc}
            settings={settings}
            toc={docxToc}
            annotations={annotations}
            onSelect={onSelect}
            onOpenAnnotation={(annotation) => {
              showPanel('sidebar');
              setActiveAnnId(annotation.id);
            }}
            onProgress={setDocxProgress}
            onBlocks={setDocxBlocks}
            onFontSize={(fontSize) => void updateSettings(doc.id, { fontSize })}
          />
        ) : (
          <PdfView
            key={tab.id}
            ref={pdfRef}
            doc={doc}
            settings={settings}
            page={tab.page}
            scrollTop={tab.scrollTop}
            annotations={annotations}
            activeId={activeAnnId}
            onPageChange={(page) => update(tab.id, { page })}
            onScrollTopChange={(scrollTop) => update(tab.id, { scrollTop })}
            onZoom={(zoom) => void updateSettings(doc.id, { zoom })}
            onEffectiveVertical={handleEffectiveVertical}
            inputTool={settings.inputTool}
            pendingBox={pendingBox}
            onBoxRect={(page, rect) => {
              // 框选工具拖完框：进补字模式并直接打开输入框（D-111）
              setPendingBox({ page, rect });
              setTextEdit(true);
            }}
            onSelect={onSelect}
            selectionPending={pending !== null}
            onClearSelection={() => setPending(null)}
            onOpenAnnotation={(annotation) => {
              showPanel('sidebar');
              setActiveAnnId(annotation.id);
            }}
            onAnnotatePage={annotatePage}
            overlays={overlays}
            tool={tool}
            brush={brush}
            pressure={pressure}
            onStroke={(page, stroke) => void appendStroke(doc.id, page, stroke)}
            onEraseInk={(page, trace, radius) => void eraseInk(doc.id, page, trace, radius)}
            inkStrength={strength}
            onPressureSource={setPressureSource}
            eraseAccept={eraseAccept}
            textEdit={textEdit}
            onExitTextEdit={() => setTextEdit(false)}
            onReady={(numPages) => {
              setPdfReady((n) => n + 1);
              // 导入时若把多页文件读成 1 页，顶栏页码会永远停在 /1；以 pdf.js 的真实页数为准
              if (numPages > 0 && numPages !== doc.pageCount) void updateMeta(doc.id, { pageCount: numPages });
            }}
            onMoveImage={(id, rect) => void moveImage(doc.id, id, rect)}
            onRemoveImage={(id) => void removeOverlay(doc.id, id)}
            onReplaceImage={(id, file) => {
              void (async () => {
                try {
                  const bytes = new Uint8Array(await file.arrayBuffer());
                  const ext = (file.name.split('.').pop() ?? 'png').toLowerCase();
                  await replaceImage(doc.id, id, bytes, ext);
                } catch (err) {
                  setNotice(`重选贴图失败：${err instanceof Error ? err.message : String(err)}`);
                }
              })();
            }}
            pulse={pulse}
            onOcrStatus={setOcrStatus}
            onSheetPages={setSheetPages}
          />
        )}

        {/* 缩放条（D-091）：缩放是阅读中最高频的动作，不该藏在设置弹层里 */}
        <ZoomBar
          value={isDocx ? settings.fontSize : settings.zoom}
          min={isDocx ? FONT_SIZE_MIN : ZOOM_MIN}
          max={isDocx ? FONT_SIZE_MAX : ZOOM_MAX}
          step={isDocx ? 1 : 5}
          label={isDocx ? `${settings.fontSize} 磅` : `${settings.zoom}%`}
          resetLabel={isDocx ? '回到 18 磅' : '回到适宽 100%'}
          onChange={(value) => void updateSettings(doc.id, isDocx ? { fontSize: value } : { zoom: value })}
          onStep={(dir) =>
            void updateSettings(
              doc.id,
              isDocx
                ? { fontSize: stepZoom(settings.fontSize, dir, FONT_SIZE_MIN, FONT_SIZE_MAX) }
                : { zoom: stepZoom(settings.zoom, dir, ZOOM_MIN, ZOOM_MAX) },
            )
          }
          onReset={() => void updateSettings(doc.id, isDocx ? { fontSize: 18 } : { zoom: 100 })}
        />

        {toolsOpen && !isDocx && (
          <InkPanel
            tool={tool}
            brush={brush}
            pressure={pressure}
            onToolChange={setTool}
            onBrushChange={(next) => {
              // 只记「自己调出来的色」：预设六色本来就在色盘上，塞进最近色是噪音（B-044）
              const preset = new Set([...inkColorsFor(false), ...inkColorsFor(true)].map((c) => c.value));
              if (next.color !== brush.color && !preset.has(next.color)) setRecentColors(rememberColor(next.color));
              setBrush(next);
            }}
            onPressureChange={(on) => {
              setPressure(on);
              savePressurePref(on);
            }}
            onPickImage={(file) => void pickImage(file)}
            night={night}
            strength={strength}
            pressureSource={pressureSource}
            recent={recentColors}
            canUndo={canUndo}
            canRedo={canRedo}
            onStrengthChange={(value) => {
              setStrength(value);
              saveStrengthPref(value);
            }}
            onPickRecent={(color) => setRecentColors(rememberColor(color))}
            onUndo={() => void undoInk(doc.id, tab.page)}
            onRedo={() => void redoInk(doc.id, tab.page)}
            onClear={() => void clearInk(doc.id, tab.page)}
            onClose={() => setToolsOpen(false)}
          />
        )}

        {pending && (
          <SelectionMenu
            at={pending.at}
            text={pending.text}
            page={pending.page}
            parts={pending.parts}
            pages={pending.pages}
            fromOcr={pending.fromOcr}
            canSection={isDocx ? docxToc.length > 0 : tocEntries.length > 0}
            canPage={!isDocx}
            onCommit={(category, scope, quote) => void commitSelection(category, scope, quote)}
            onCopy={copySelection}
            onClose={() => setPending(null)}
          />
        )}

        {tocOpen && (
          <TocPanel
            items={tocItems}
            currentIndex={tocCurrentIndex}
            loading={outlineLoading}
            emptyHint={
              isDocx
                ? undefined
                : '这份 PDF 没有书签目录。点「编辑目录」可按页码补，或从内嵌书签导入。'
            }
            onEdit={
              isDocx
                ? () => setTocEditing(true)
                : () => {
                    setPdfTocEditing(true);
                    // 编辑器的「从内嵌书签导入」需要 outline，这里顺手取一次
                    void ensureOutline();
                  }
            }
            onJump={jumpToTocItem}
            onAnnotateSection={annotateSection}
            onClose={() => setTocOpen(false)}
          />
        )}

        {tocEditing && isDocx && (
          <TocEditor
            entries={docxToc}
            blocks={docxBlocks}
            onPickSelection={() => ({
              text: docxRef.current?.selectionText() ?? '',
              blockId: docxRef.current?.selectionBlockId() ?? null,
            })}
            onSave={saveToc}
            onClose={() => setTocEditing(false)}
          />
        )}

        {pdfTocEditing && !isDocx && (
          <PdfTocEditor
            items={pdfToc}
            outline={outline}
            pageCount={doc.pageCount}
            currentPage={tab.page}
            onSave={(items) => {
              setPdfTocEditing(false);
              void updateToc(doc.id, serializePdfToc(items));
            }}
            onClose={() => setPdfTocEditing(false)}
          />
        )}

        {pageTextEdit && (
        <PageTextDialog
          page={pageTextEdit.page}
          text={pageTextEdit.text}
          onClose={() => setPageTextEdit(null)}
          onSave={(text) => pdfRef.current?.applyPageText(text) ?? Promise.resolve(false)}
        />
      )}

      {metaOpen && (
          <MetaDialog
            doc={doc}
            categories={[...new Set(documents.map((d) => d.category).filter(Boolean))].sort((a, b) =>
              a.localeCompare(b, 'zh-Hans-CN'),
            )}
            onSave={(patch) => void useLibrary.getState().updateMeta(doc.id, patch)}
            onClose={() => setMetaOpen(false)}
          />
        )}

        {sidebarOpen && (
          <AnnotationSidebar
            docId={doc.id}
            activeId={activeAnnId}
            width={sidebarWidth}
            onWidthChange={resizeSidebar}
            focus={focus}
            documents={documents}
            onClose={() => setSidebarOpen(false)}
            onJump={jumpToAnnotation}
            onActiveChange={(id) => setActiveAnnId(id)}
            onOpenLink={navigateLink}
            onAnnotateBook={annotateBook}
            health={anchorHealth}
            onRelocate={(annotation) => void relocateAnnotation(annotation)}
          />
        )}
      </div>

      <TabBar />

      {settingsOpen && <SettingsPanel doc={doc} settings={settings} onClose={closeSettings} />}
    </div>
  );
}
