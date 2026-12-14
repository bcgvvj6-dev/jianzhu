import { pdfjs, type PDFDocumentProxy } from './pdfjs';

/**
 * cMap 与标准字体必须自带（D-060）：没有 cMapUrl，用预定义 CMap 编码的中文 PDF
 * 会「能翻页、取不到字」；没有 standardFontDataUrl，未内嵌字体的页会渲染成空白方块。
 * 资源由 scripts/sync-pdfjs-assets.mjs 复制到 public/pdfjs，用文档基址拼相对地址，
 * 这样 dev（http://localhost:5173/）与 Tauri（自定义协议下的 index.html）都能取到。
 */
function assetBase(name: string): string {
  try {
    return new URL(`pdfjs/${name}/`, document.baseURI).href;
  } catch {
    return `pdfjs/${name}/`;
  }
}

const CMAP_URL = assetBase('cmaps');
const STANDARD_FONT_URL = assetBase('standard_fonts');

/** 每个文档只解析一次 PDF 文档对象，切换标签时不重复解析 */
const cache = new Map<string, Promise<PDFDocumentProxy>>();

export function loadPdf(docId: string, getBytes: () => Promise<Uint8Array>): Promise<PDFDocumentProxy> {
  let entry = cache.get(docId);
  if (!entry) {
    entry = getBytes()
      // pdf.js 会接管 buffer，传副本
      .then((bytes) =>
        pdfjs.getDocument({
          data: bytes.slice(),
          cMapUrl: CMAP_URL,
          cMapPacked: true,
          standardFontDataUrl: STANDARD_FONT_URL,
          // 缺字时不要静默替换成空字形，宁可让页面渲染出 .notdef（我们另有遮盖层处理噪声）
          useSystemFonts: false,
        }).promise,
      );
    cache.set(docId, entry);
    void entry.catch(() => cache.delete(docId));
  }
  return entry;
}

/** 关闭标签时释放文档对象；若该文档仍被其他标签使用（目前不会出现），调用方自行判断 */
export async function releasePdf(docId: string): Promise<void> {
  const entry = cache.get(docId);
  cache.delete(docId);
  if (entry) {
    try {
      await (await entry).destroy();
    } catch {
      /* 加载失败或已销毁，忽略 */
    }
  }
}
