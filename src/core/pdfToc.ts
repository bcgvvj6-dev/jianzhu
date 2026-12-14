/**
 * PDF 自定义目录：PDF 内嵌书签不一定有（扫描书几乎都没有），
 * 也不一定对（标题乱码、层级错乱），所以允许手动维护一份目录，存 documents.toc_json。
 *
 * 注意与 DOCX 的目录格式不同：DOCX 用 TocEntry（带 anchorId，按 CFI 定位），
 * PDF 只能按页码定位，因此单独一套类型与解析器，互不误读。
 */

export interface PdfTocItem {
  title: string;
  /** 1 起算的页码 */
  page: number;
  /** 1–3，与目录面板的缩进对应 */
  level: number;
}

/** 目录面板共用的扁平形态（与 renderers/pdf/outline 的 OutlineItem 结构兼容） */
export interface FlatTocItem {
  index: number;
  title: string;
  page: number;
  depth: number;
}

export const MAX_TOC_LEVEL = 3;

function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return 1;
  return Math.min(MAX_TOC_LEVEL, Math.max(1, Math.round(level)));
}

function clampPage(page: number, pageCount: number): number {
  const max = Math.max(1, Math.round(pageCount) || 1);
  if (!Number.isFinite(page)) return 1;
  return Math.min(max, Math.max(1, Math.round(page)));
}

/**
 * 容错解析：坏项逐条丢弃，永不抛错。
 * 带 anchorId 的条目属于 DOCX 目录，这里直接跳过——否则同一字段会被错误地当成页码。
 */
export function parsePdfToc(json: string | null | undefined): PdfTocItem[] {
  if (!json) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: PdfTocItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.anchorId === 'string') continue;
    if (typeof obj.title !== 'string') continue;
    const page = Number(obj.page);
    if (!Number.isFinite(page) || page < 1) continue;
    out.push({ title: obj.title, page: Math.floor(page), level: clampLevel(Number(obj.level)) });
  }
  return out;
}

export function serializePdfToc(items: readonly PdfTocItem[]): string {
  return JSON.stringify(items.map((i) => ({ title: i.title, page: i.page, level: i.level })));
}

/** 落库前规范化：页码夹到合法范围，空标题用页码代称，层级夹到 1–3 */
export function normalizePdfToc(items: readonly PdfTocItem[], pageCount: number): PdfTocItem[] {
  return items.map((item) => {
    const page = clampPage(item.page, pageCount);
    const title = item.title.trim() || `第 ${page} 页`;
    return { title, page, level: clampLevel(item.level) };
  });
}

/** 转成目录面板 / 节批注用的扁平形态 */
export function pdfTocToFlat(items: readonly PdfTocItem[]): FlatTocItem[] {
  return items.map((item, i) => ({
    index: i,
    title: item.title,
    page: item.page,
    depth: Math.max(0, item.level - 1),
  }));
}

/** 反向：把内嵌书签当成自定义目录的起点（“从内嵌书签导入”） */
export function flatTocToPdfToc(items: readonly FlatTocItem[]): PdfTocItem[] {
  return items.map((item) => ({ title: item.title, page: item.page, level: clampLevel(item.depth + 1) }));
}

/**
 * 页码 → 当前所在小节：取最后一个 page ≤ 当前页的条目。
 * 目录通常按页递增，但不强制排序（用户可能乱填），因此逐条比较而不是二分。
 */
export function sectionAtPage(items: readonly PdfTocItem[], page: number): PdfTocItem | null {
  let hit: PdfTocItem | null = null;
  let best = -1;
  for (const item of items) {
    if (item.page <= page && item.page >= best) {
      hit = item;
      best = item.page;
    }
  }
  return hit;
}
