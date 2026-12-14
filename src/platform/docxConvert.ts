/**
 * DOCX → HTML（mammoth）与目录抽取。
 * 只做「文件字节 → 结构」的转换，不落盘、不读写数据库；导入流程与阅读器共用同一份结果。
 */
import {
  annotateDocxHtml,
  composeToc,
  detectHeadingsByPattern,
  headingSources,
  type DocxBlock,
  type TocEntry,
} from '../core/docx';
import { stripGlyphs } from '../core/text';

/** 内联图片总字节上限：超过后丢弃后续图片，避免超大 DOCX 把内存撑爆 */
const IMAGE_TOTAL_LIMIT = 24 * 1024 * 1024;
/** 1×1 透明 PNG：图片超限时的占位，避免 <img src=""> 触发多余请求 */
const PLACEHOLDER =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** 无标题样式时的默认批量识别正则（与产品规格一致） */
export const DEFAULT_HEADING_PATTERN = '^第[一二三四五六七八九十百]+[卷篇章节回]';

export interface DocxContent {
  /** 已补 id 的正文 HTML（可直接塞进 EPUB 的 XHTML body） */
  html: string;
  blocks: DocxBlock[];
  toc: TocEntry[];
  /** 图片统计：超总字节上限后被替换成占位图的张数（B-022） */
  images?: { total: number; dropped: number };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * 转换结果按 docId 缓存：导入时算过一次，首次打开不必再跑 mammoth。
 * 只缓存内存，进程退出即失效（原件始终是 DOCX，可随时重算）。
 */
const contentCache = new Map<string, DocxContent>();

export function cacheDocxContent(docId: string, content: DocxContent): void {
  contentCache.set(docId, content);
}

export function dropDocxContent(docId: string): void {
  contentCache.delete(docId);
}

export async function loadDocxContent(
  docId: string,
  load: () => Promise<DocxContent>,
): Promise<DocxContent> {
  const hit = contentCache.get(docId);
  if (hit) return hit;
  const content = await load();
  contentCache.set(docId, content);
  return content;
}

/** 转换阶段：mammoth 内部不报进度，只能这样给个粗粒度（B-023） */
export type DocxStage = (stage: string, percent: number) => void;

/** mammoth 转换 DOCX：图片内联为 data URI，并限制总量 */
export async function convertDocx(bytes: Uint8Array, onStage?: DocxStage): Promise<DocxContent> {
  onStage?.('加载解析器', 10);
  // mammoth 体积较大（含 unzip），按需加载：不用 DOCX 时不必进主包
  const mammoth = await import('mammoth');
  let imageBytes = 0;
  let imageTotal = 0;
  let imageDropped = 0;
  onStage?.('解析 DOCX', 30);
  const result = await mammoth.convertToHtml(
    { arrayBuffer: toArrayBuffer(bytes) },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        imageTotal += 1;
        if (imageBytes >= IMAGE_TOTAL_LIMIT) {
          imageDropped += 1;
          return { src: PLACEHOLDER };
        }
        const base64 = await image.read('base64');
        imageBytes += Math.floor((base64.length * 3) / 4);
        return { src: `data:${image.contentType};base64,${base64}` };
      }),
    },
  );
  onStage?.('排版与目录', 75);
  const { html, blocks } = annotateDocxHtml(stripGlyphs(result.value));
  const headings = headingSources(blocks);
  const sources = headings.length > 0 ? headings : detectHeadingsByPattern(blocks, DEFAULT_HEADING_PATTERN);
  onStage?.('提取目录', 90);
  return { html, blocks, toc: composeToc(sources), images: { total: imageTotal, dropped: imageDropped } };
}
