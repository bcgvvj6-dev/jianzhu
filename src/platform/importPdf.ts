import { DEFAULT_SETTINGS } from '../core/settings';
import { autoLevels, coverScore, pickCoverPage, COVER_SCORE_MIN, type CoverCandidate } from '../core/cover';
import { stripGlyphs } from '../core/text';
import { pdfjs } from '../renderers/pdf/pdfjs';
import type { PDFDocumentProxy } from '../renderers/pdf/pdfjs';
import type { DocumentRecord, DocumentStore, PickedFile } from './types';
import { newId } from './types';

const COVER_WIDTH = 160;
/** 第 1 页糊成一片时，往后看几页找一张更像封面的（B-098） */
const COVER_SCAN_PAGES = 4;

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function titleFromFileName(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim() || name;
}

/** 读页数、挑封面、顺手取元数据（都不需要第二次解析） */
async function inspectPdf(bytes: Uint8Array): Promise<{ pageCount: number; coverPng: Uint8Array; meta: { title: string; author: string } }> {
  // pdf.js 会接管传入的 buffer，传副本避免影响后续落盘
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const pdf = await task.promise;
  try {
    let meta = { title: '', author: '' };
    try {
      meta = metaCandidates((await pdf.getMetadata()).info as { Title?: unknown; Author?: unknown });
    } catch {
      /* 元数据读不到就按文件名走，导入不该因此失败 */
    }
    return { pageCount: pdf.numPages, coverPng: await pickCover(pdf), meta };
  } finally {
    await pdf.destroy();
  }
}

/**
 * 把某一页渲染成封面 PNG（宽 160）。
 * 导入时用第 1 页，之后可由「换封面」指定任意页（B-005）——同一套渲染参数，
 * 书架上新旧封面尺寸一致。扫描件顺带补一次光（见 renderCover）。
 */
export async function renderCoverPng(pdf: PDFDocumentProxy, pageNumber: number): Promise<Uint8Array> {
  return (await renderCover(pdf, pageNumber)).png;
}

/**
 * 渲染一页封面并顺手量它的「笔画密度」，必要时补一次光（B-098）。
 * 只在这张 160px 缩略图上动，源文件与阅读器里的页都不受影响。
 */
async function renderCover(
  pdf: PDFDocumentProxy,
  pageNumber: number,
): Promise<{ png: Uint8Array; score: number }> {
  const page = await pdf.getPage(Math.max(1, Math.min(pageNumber, pdf.numPages)));
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: COVER_WIDTH / Math.max(1, base.width) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建封面画布');
  await page.render({ canvasContext: ctx, viewport }).promise;
  const { width, height } = canvas;
  let score = 0;
  try {
    const image = ctx.getImageData(0, 0, width, height);
    score = coverScore(image.data, width, height);
    // 扫描件的墨只落在很窄的一段灰里，缩到 160px 就是一层雾；拉一次色阶才立得住
    if (autoLevels(image.data, width, height)) ctx.putImageData(image, 0, 0);
  } catch {
    /* 画布被污染（跨域）时读不到像素：封面照旧，只是不补光 */
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('封面生成失败'))), 'image/png');
  });
  return { png: new Uint8Array(await blob.arrayBuffer()), score };
}

/** 挑封面页：第 1 页够清楚就用它，否则往后找一张（最多看 COVER_SCAN_PAGES 页） */
async function pickCover(pdf: PDFDocumentProxy): Promise<Uint8Array> {
  const first = await renderCover(pdf, 1);
  if (first.score >= COVER_SCORE_MIN) return first.png;
  const candidates: CoverCandidate[] = [{ page: 1, score: first.score }];
  const renders = new Map<number, Uint8Array>([[1, first.png]]);
  const limit = Math.min(pdf.numPages, COVER_SCAN_PAGES);
  for (let n = 2; n <= limit; n++) {
    const next = await renderCover(pdf, n);
    candidates.push({ page: n, score: next.score });
    renders.set(n, next.png);
  }
  return renders.get(pickCoverPage(candidates)) ?? first.png;
}

/**
 * PDF 元数据里的书名/作者（B-002）。
 * 古籍扫描件的 Title 常是空、乱码或「Microsoft Word - xxx.doc」，所以只在「像人写的」时候才用：
 * 去控制字符后仍需有汉字或字母，长度 2–80，且不能是文件名本身重复。
 */
export function metaCandidates(info: { Title?: unknown; Author?: unknown } | null | undefined): { title: string; author: string } {
  const clean = (raw: unknown): string => {
    if (typeof raw !== 'string') return '';
    // 私用区与控制符统一走 stripGlyphs（与 XML 清洗同一套规则），再折叠空白
    const text = stripGlyphs(raw).replace(/\s+/g, ' ').trim();
    return text;
  };
  const title = clean(info?.Title);
  const author = clean(info?.Author);
  const plausible = (text: string, max: number): boolean =>
    text.length >= 2 && text.length <= max && /[\u4e00-\u9fffA-Za-z]/.test(text) && !/^(untitled|无标题|Microsoft Word|文档\d*)$/i.test(text);
  return {
    title: plausible(title, 80) ? title : '',
    author: plausible(author, 40) ? author : '',
  };
}

export interface ImportResult {
  doc: DocumentRecord;
  /** false 表示书架已有同哈希文档，未重复导入 */
  created: boolean;
  /** 成功但有代价（如 DOCX 图片超限被丢），给用户一句明示（B-022） */
  warning?: string;
}

/** 导入 PDF：哈希去重 → 取页数与封面 → 落盘原件与封面 → 插入 documents 行 */
export async function importPdf(
  file: PickedFile,
  readBytes: (file: PickedFile) => Promise<Uint8Array>,
  store: DocumentStore,
  onStage?: (stage: string, percent: number) => void,
): Promise<ImportResult> {
  onStage?.('读取文件', 5);
  const bytes = await readBytes(file);
  onStage?.('校验是否重复', 15);
  const hash = await sha256(bytes);
  const existing = await store.findByHash(hash);
  if (existing) {
    onStage?.('已在书架', 100);
    return { doc: existing, created: false };
  }

  const id = newId();
  onStage?.('读取页数与封面', 35);
  const { pageCount, coverPng, meta } = await inspectPdf(bytes);
  onStage?.('写入书架', 75);
  const paths = await store.save(id, 'pdf', bytes, coverPng);
  const doc: DocumentRecord = {
    id,
    title: meta.title || titleFromFileName(file.name),
    author: meta.author,
    publisher: '',
    isbn: '',
    category: '',
    categories: [],
    format: 'pdf',
    filePath: paths.filePath,
    fileHash: hash,
    pageCount,
    coverPath: paths.coverPath,
    tocJson: '[]',
    settingsJson: JSON.stringify(DEFAULT_SETTINGS),
    createdAt: Date.now(),
    lastReadAt: null,
  };
  await store.insert(doc);
  onStage?.('完成', 100);
  return { doc, created: true };
}
