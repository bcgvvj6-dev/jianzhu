/**
 * 文本层几何：把 pdf.js 的文本项换成「归一化页坐标」（scale=1、原点左上、单位 PDF 点），
 * 供竖向列聚类选择与锚点重定位复用。按文档缓存，避免翻页时重复取文本。
 *
 * **字框顶边按 pdf.js 的 ascent 摆**（D-125，P1-1）：pdf.js 的 `TextLayer` 把 span 放在
 * 「基线之上一个 ascent」处（`top = tx[5] - fontHeight × ascent`），这里原先是
 * `y0 = y1 - fontHeight`，等于假定 ascent = 1——实测字框比 DOM 字形高 **0.178em**
 * （`fixtures/fixture-A-5pages.pdf`，字形 18.3px 时差 3.3px；纲领记的是 0.22em）。
 * 命中测试（手型判「是否落在字上」）、高亮矩形、补字虚线框、写进锚点的 rects 全跟着偏。
 *
 * ascent 取法与 `TextLayer#getAscent` 同一条路：canvas 量这个 fontFamily 的
 * `fontBoundingBoxAscent / (ascent + descent)`；量不出来（Node、无 canvas）退回
 * `textContent.styles[font].ascent`，再退 pdf.js 的默认 0.8。
 * 没照抄 `TextLayer.fontFamilyMap`：那两条只在「Windows + Firefox」下改写 sans-serif /
 * monospace 的字体栈，我们的两端都是 Chromium，映射是恒等。
 *
 * 噪声字形（Word 导出的私用区「换行符」，在页面上被画成豆腐块）在这里被剔除：
 * 选中、检索、锚点都拿不到它们。**但不会在页面上盖任何东西**——
 * 以前用一层纸色小片把它们遮掉（D-059），纸色对不上反而更像脏污；
 * 现在页面上除批注外不留覆盖物（D-084）。
 * **私用区例外（D-126，P1-2）**：刻本的生僻字常被字库映射到私用区，一律当噪声丢掉
 * 等于「这里选不中」且毫无提示。文字层保留它们（`stripGlyphs(..., { keepPua: true })`），
 * 可选中、可批注、可检索；DOCX 与标题这类「可读文本」仍照旧剔除。
 */
import type { TextItemLike } from '../../core/selection';
import { buildPageTextIndex, type PageTextIndex } from '../../core/anchor';
import { stripGlyphs } from '../../core/text';
import type { PDFDocumentProxy } from './pdfjs';
import { pdfjs } from './pdfjs';

/** 与 pdf.js `DEFAULT_FONT_ASCENT` 一致 */
const DEFAULT_ASCENT = 0.8;
/** 量字体用的字号：与 pdf.js `DEFAULT_FONT_SIZE` 一致，保证度量口径相同 */
const MEASURE_SIZE = 30;

const ascentCache = new Map<string, number>();

/**
 * 一个字体族的 ascent 比例（基线以上占行高的多少）。
 * 与 `TextLayer#getAscent` 同路：先量 canvas，量不到再退 `styles[font].ascent`，最后 0.8。
 */
function ascentRatio(fontFamily: string, styleAscent?: number): number {
  const cached = ascentCache.get(fontFamily);
  if (cached !== undefined) return cached;
  let ratio = 0;
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = MEASURE_SIZE;
      canvas.height = MEASURE_SIZE;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.font = `${MEASURE_SIZE}px ${fontFamily}`;
        const metrics = ctx.measureText('');
        const asc = metrics.fontBoundingBoxAscent ?? 0;
        const desc = Math.abs(metrics.fontBoundingBoxDescent ?? 0);
        if (asc > 0 && asc + desc > 0) ratio = asc / (asc + desc);
      }
    } catch {
      // 量不出来就走下面的兜底，不因为字体名怪就抛
    }
  }
  if (!(ratio > 0) && typeof styleAscent === 'number' && styleAscent > 0 && styleAscent <= 1.5) {
    ratio = styleAscent;
  }
  if (!(ratio > 0)) ratio = DEFAULT_ASCENT;
  ascentCache.set(fontFamily, ratio);
  return ratio;
}

export interface PageGeom {
  page: number;
  width: number;
  height: number;
  items: TextItemLike[];
}

const cache = new WeakMap<PDFDocumentProxy, Map<number, Promise<PageGeom>>>();

function cacheFor(pdf: PDFDocumentProxy): Map<number, Promise<PageGeom>> {
  let map = cache.get(pdf);
  if (!map) {
    map = new Map();
    cache.set(pdf, map);
  }
  return map;
}

export function getPageGeom(pdf: PDFDocumentProxy, pageNumber: number): Promise<PageGeom> {
  const map = cacheFor(pdf);
  const hit = map.get(pageNumber);
  if (hit) return hit;
  const task = (async (): Promise<PageGeom> => {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items: TextItemLike[] = [];
    for (const raw of content.items) {
      if (!('str' in raw) || raw.str.trim() === '') continue;
      const tx = pdfjs.Util.transform(viewport.transform, raw.transform);
      const fontHeight = Math.hypot(tx[2]!, tx[3]!);
      const style = raw.fontName ? content.styles[raw.fontName] : undefined;
      const ascent = ascentRatio(style?.fontFamily ?? 'sans-serif', style?.ascent);
      const x0 = tx[4]!;
      const y1 = tx[5]!;
      const box: TextItemLike = {
        str: raw.str,
        x0,
        // 顶边 = 基线 − ascent×字高，与 pdf.js TextLayer 摆 span 的公式一致（D-125）
        y0: y1 - fontHeight * ascent,
        x1: x0 + raw.width * viewport.scale,
        y1,
      };
      // 文字层保留私用区（刻本生僻字），只剔控制符 / 零宽 / 替换符（D-126）
      const str = stripGlyphs(raw.str, { keepPua: true });
      if (str.trim() === '') continue;
      items.push({ ...box, str });
    }
    return { page: pageNumber, width: viewport.width, height: viewport.height, items };
  })();
  map.set(pageNumber, task);
  return task;
}

/** 页文本索引（每字一矩形），用于生成 prefix/suffix 与重定位 */
export async function getPageTextIndex(pdf: PDFDocumentProxy, pageNumber: number): Promise<PageTextIndex> {
  const geom = await getPageGeom(pdf, pageNumber);
  return buildPageTextIndex(geom.items);
}

/** 页文本（去空白），用于锚点上下文 */
export async function getPageText(pdf: PDFDocumentProxy, pageNumber: number): Promise<string> {
  return (await getPageTextIndex(pdf, pageNumber)).text;
}
