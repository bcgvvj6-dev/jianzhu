/**
 * PDF 页面分组：单页 / 对开双页（D-057）。
 * 纯函数，尺寸来自 PdfView 测得的页面盒（pt），不含任何缩放。
 *
 * 对开按书的装帧来：第 1 页（封面）单独居右，之后每两页一折，
 * 偶数页在左、奇数页在右；右起（rtl）时组内顺序反转，先读右页。
 */

export interface PageBox {
  width: number;
  height: number;
}

export interface Sheet {
  /** 组内页码，从 1 起；右起时已反转 */
  pages: number[];
  /** 组宽 = 组内各页宽之和（调用方再算页间缝） */
  width: number;
  height: number;
}

export function buildSheets(
  sizes: readonly PageBox[],
  spread: boolean,
  direction: 'ltr' | 'rtl' = 'ltr',
): Sheet[] {
  if (sizes.length === 0) return [];
  const groups: number[][] = [];
  if (!spread) {
    for (let i = 0; i < sizes.length; i++) groups.push([i + 1]);
  } else {
    // 封面单独一折，正文从第 2 页起两两成对（左偶右奇）
    groups.push([1]);
    for (let i = 1; i < sizes.length; i += 2) {
      const pair = [i + 1];
      if (i + 1 < sizes.length) pair.push(i + 2);
      groups.push(direction === 'rtl' ? pair.reverse() : pair);
    }
  }
  return groups.map((pages) => ({
    pages,
    width: pages.reduce((sum, page) => sum + sizes[page - 1]!.width, 0),
    height: Math.max(...pages.map((page) => sizes[page - 1]!.height)),
  }));
}

/** 页码落在第几折（0 起）；越界给 -1 */
export function sheetIndexOf(sheets: readonly Sheet[], page: number): number {
  return sheets.findIndex((sheet) => sheet.pages.includes(page));
}

/** 该折的起读页（右起时是右边的页） */
export function sheetFirstPage(sheets: readonly Sheet[], page: number): number {
  const index = sheetIndexOf(sheets, page);
  return index >= 0 ? sheets[index]!.pages[0]! : page;
}

/** 该折的结束页，用于页码显示（2–3） */
export function sheetLastPage(sheets: readonly Sheet[], page: number): number {
  const index = sheetIndexOf(sheets, page);
  if (index < 0) return page;
  const pages = sheets[index]!.pages;
  return pages[pages.length - 1]!;
}
