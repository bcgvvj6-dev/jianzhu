/** PDF 目录（outline）：解析目标页，供目录面板与节批注使用 */
import type { PDFDocumentProxy } from './pdfjs';

export interface OutlineItem {
  /** 在扁平化列表中的序号，节批注的 tocIndex 即此值 */
  index: number;
  title: string;
  page: number;
  depth: number;
}

interface RawOutlineItem {
  title: string;
  dest: string | unknown[] | null;
  items?: RawOutlineItem[];
}

/** 解析 dest（命名目标或显式数组）为页码；失败返回 null */
async function resolvePage(pdf: PDFDocumentProxy, dest: RawOutlineItem['dest']): Promise<number | null> {
  try {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const ref = explicit[0];
    if (ref === null || ref === undefined) return null;
    const pageIndex = await pdf.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
    return pageIndex + 1;
  } catch {
    return null;
  }
}

/** 读取目录并扁平化（保留深度）；无目录返回空数组，不抛错 */
export async function loadOutline(pdf: PDFDocumentProxy): Promise<OutlineItem[]> {
  let raw: RawOutlineItem[] | null;
  try {
    raw = (await pdf.getOutline()) as RawOutlineItem[] | null;
  } catch {
    return [];
  }
  if (!raw) return [];
  const out: OutlineItem[] = [];
  const walk = async (items: RawOutlineItem[], depth: number): Promise<void> => {
    for (const item of items) {
      const page = await resolvePage(pdf, item.dest);
      if (page !== null) {
        out.push({ index: out.length, title: item.title.trim() || `第 ${page} 页`, page, depth });
      }
      if (item.items && item.items.length > 0) await walk(item.items, depth + 1);
    }
  };
  await walk(raw, 0);
  return out;
}
