import { DEFAULT_SETTINGS } from '../core/settings';
import { serializeToc } from '../core/docx';
import { convertDocx, cacheDocxContent } from './docxConvert';
import { sha256, titleFromFileName, type ImportResult } from './importPdf';
import type { DocumentRecord, DocumentStore, PickedFile } from './types';
import { newId } from './types';

/**
 * 导入 DOCX：哈希去重 → mammoth 转 HTML 抽目录 → 落盘原件 → 插入 documents 行。
 * DOCX 没有「页」的概念：`pageCount` 记 0，阅读器改用进度百分比；
 * 封面留空，书架用书名占位（不生成假封面，避免误导）。
 */
export async function importDocx(
  file: PickedFile,
  readBytes: (file: PickedFile) => Promise<Uint8Array>,
  store: DocumentStore,
  onStage?: (stage: string, percent: number) => void,
): Promise<ImportResult> {
  onStage?.('读取文件', 5);
  const bytes = await readBytes(file);
  onStage?.('校验是否重复', 12);
  const hash = await sha256(bytes);
  const existing = await store.findByHash(hash);
  if (existing) {
    onStage?.('已在书架', 100);
    return { doc: existing, created: false };
  }

  const content = await convertDocx(bytes, onStage);
  const id = newId();
  cacheDocxContent(id, content);
  onStage?.('写入书架', 92);
  const paths = await store.save(id, 'docx', bytes, null);
  const doc: DocumentRecord = {
    id,
    title: titleFromFileName(file.name),
    author: '',
    publisher: '',
    isbn: '',
    category: '',
    categories: [],
    format: 'docx',
    filePath: paths.filePath,
    fileHash: hash,
    pageCount: 0,
    coverPath: paths.coverPath,
    tocJson: serializeToc(content.toc),
    settingsJson: JSON.stringify(DEFAULT_SETTINGS),
    createdAt: Date.now(),
    lastReadAt: null,
  };
  await store.insert(doc);
  onStage?.('完成', 100);
  const dropped = content.images?.dropped ?? 0;
  const warning =
    dropped > 0
      ? `图片总大小超过 24 MB，其中 ${dropped} 张以占位图代替（正文文字不受影响）`
      : undefined;
  return { doc, created: true, warning };
}
