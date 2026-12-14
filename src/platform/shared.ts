import type {
  DocumentRecord,
  DocumentStore,
  ImportProgressFn,
  ImportOutcome as TypesImportOutcome,
  PickedFile,
} from './types';
import { importPdf } from './importPdf';
import { importDocx } from './importDocx';
import { convertHint, detectFormat } from '../core/formats';

export function fileNameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1) || path;
}

export function bytesToObjectUrl(bytes: Uint8Array, type: string): string {
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
}

/** 封面 objectURL 缓存：同一文档反复渲染书架时不重复读盘 */
const coverCache = new Map<string, Promise<string | null>>();

export function cacheCoverUrl(key: string, load: () => Promise<Uint8Array | null>): Promise<string | null> {
  let entry = coverCache.get(key);
  if (!entry) {
    entry = load()
      .then((bytes) => (bytes ? bytesToObjectUrl(bytes, 'image/png') : null))
      .catch(() => null);
    coverCache.set(key, entry);
  }
  return entry;
}

export function dropCoverCache(prefix: string): void {
  for (const key of coverCache.keys()) {
    if (key.startsWith(prefix)) coverCache.delete(key);
  }
}

/** 通用图片 objectURL 缓存（覆盖层贴图用）；同一张贴图反复渲染只读一次盘 */
const imageCache = new Map<string, Promise<string | null>>();

export function cacheImageUrl(key: string, load: () => Promise<Uint8Array | null>, type: string): Promise<string | null> {
  let entry = imageCache.get(key);
  if (!entry) {
    entry = load()
      .then((bytes) => (bytes ? bytesToObjectUrl(bytes, type) : null))
      .catch(() => null);
    imageCache.set(key, entry);
  }
  return entry;
}

export function dropImageCache(key: string): void {
  imageCache.delete(key);
}

/** 由扩展名猜 MIME，贴图只支持 png/jpeg/webp */
export function imageMimeOf(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'image/png';
}

/** 复用 platform/types 的定义，避免两处各写一份（曾因此漏掉 warnings 字段） */
export type ImportOutcome = TypesImportOutcome;

/** 批量导入；按扩展名分派（PDF / DOCX），单文件失败不中断，错误按文件名收集 */
export async function importAll(
  files: PickedFile[],
  readBytes: (file: PickedFile) => Promise<Uint8Array>,
  store: DocumentStore,
  onProgress?: ImportProgressFn,
): Promise<ImportOutcome> {
  const docs: DocumentRecord[] = [];
  const errors: ImportOutcome['errors'] = [];
  const warnings: string[] = [];
  let index = 0;
  for (const file of files) {
    index += 1;
    const format = detectFormat(file.name);
    const isPdf = format === 'pdf';
    const isDocx = format === 'docx';
    if (!isPdf && !isDocx) {
      // 报错要能照着做：EPUB 说「用 Calibre 转 PDF」，而不是一句「格式不对」
      const hint = convertHint(file.name);
      errors.push({ name: file.name, message: hint ? hint.reason : '仅支持 PDF 与 DOCX' });
      continue;
    }
    // 阶段进度统一折算成「第几个文件的百分之几」，UI 只需一个进度条（B-023）
    const onStage = (stage: string, percent: number) =>
      onProgress?.({ fileName: file.name, index, total: files.length, percent, stage });
    try {
      const result = isPdf
        ? await importPdf(file, readBytes, store, onStage)
        : await importDocx(file, readBytes, store, onStage);
      docs.push(result.doc);
      if (result.warning) warnings.push(`${file.name}：${result.warning}`);
    } catch (err) {
      errors.push({ name: file.name, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { docs, errors, warnings };
}
