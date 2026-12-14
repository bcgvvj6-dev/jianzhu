export type DocFormat = 'pdf' | 'docx';

import type { Annotation, Category } from '../core/annotations';
import type { AnnotationScope } from '../core/anchor';
import type { AnnotationLink, LinkDraftInput } from '../core/links';
import type { Overlay, OverlayDraftInput } from '../core/overlays';
import type { DictEntry } from '../core/dictionary';
import type { Glyph } from '../core/glyph';
import type { ChangeRecord, ChangeRow } from '../core/syncPack';

/** WebDAV 请求：只做同步需要的四个动词，响应体原样带回由 core 解析 */
export interface WebdavRequest {
  method: 'GET' | 'PUT' | 'DELETE' | 'PROPFIND' | 'MKCOL';
  url: string;
  username?: string;
  /** 只在这一次调用里用；绝不落库、绝不进日志（方案 §9.4） */
  password?: string;
  body?: string;
  headers?: Record<string, string>;
}

export interface WebdavResponse {
  status: number;
  /** 响应体文本（PROPFIND 的 multistatus XML 由 core 解析，Rust 侧只搬字节） */
  body: string;
}

export interface AnnotationDraftInput {
  docId: string;
  category: Category;
  scope: AnnotationScope;
  anchorJson: string;
  quoteText: string;
  noteMd: string;
}

export interface AnnotationPatch {
  category?: Category;
  noteMd?: string;
  quoteText?: string;
  anchorJson?: string;
}

/** 书籍元数据（书架可编辑；DOCX 导入时也可从文件读取候选，留待 B-002） */
export interface DocumentMetaPatch {
  title?: string;
  author?: string;
  publisher?: string;
  isbn?: string;
  /** 书架分类；空串表示未分类 */
  category?: string;
  /** 多分类（迁移 v5）；给出时以它为准，主分类取第一个 */
  categories?: string[];
  /** 真实页数：打开时以 pdf.js 的 numPages 校正导入时测错的值 */
  pageCount?: number;
}

/** documents 表一行（列名 camelCase） */
export interface DocumentRecord {
  id: string;
  title: string;
  author: string;
  publisher: string;
  isbn: string;
  /** 书架分类，空串表示未分类（迁移 v3 新增；多分类时存主分类） */
  category: string;
  /** 全部分类（迁移 v5）：缺省时用 category 兜底，见 core/categories.ts */
  categories?: string[];
  format: DocFormat;
  /** 应用数据目录内的相对路径（library/{id}/original.{ext}），不存绝对路径 */
  filePath: string;
  fileHash: string;
  pageCount: number;
  coverPath: string;
  tocJson: string;
  settingsJson: string;
  createdAt: number;
  lastReadAt: number | null;
}

/** 选择器 / 拖拽 / 分享拿到的待导入文件：Tauri 下只有 path，浏览器下带 bytes */
export interface PickedFile {
  name: string;
  path?: string;
  bytes?: Uint8Array;
}

export type DragDropEvent =
  | { type: 'over' }
  | { type: 'leave' }
  | { type: 'drop'; files: PickedFile[] };

export interface ImportOutcome {
  /** 成功导入或命中哈希去重的文档 */
  docs: DocumentRecord[];
  errors: { name: string; message: string }[];
  /** 导入成功但有代价的情况（如图片超限被丢），给用户一条明示（B-022） */
  warnings: string[];
}

/** 导入进度（B-023）：10 MB 以上的 DOCX 转换要好几秒，不给进度像卡死 */
export interface ImportProgress {
  /** 正在处理的文件名 */
  fileName: string;
  /** 第几个 / 共几个（从 1 开始） */
  index: number;
  total: number;
  /** 本文件内的阶段进度 0–100 */
  percent: number;
  /** 阶段说明，如「解析 DOCX」 */
  stage: string;
}

export type ImportProgressFn = (progress: ImportProgress) => void;

/** 平台能力抽象：Tauri 实现走官方插件，浏览器实现仅用于无 Tauri 时的开发验证 */
export interface Platform {
  init(): Promise<void>;
  listDocuments(): Promise<DocumentRecord[]>;
  importFiles(files: PickedFile[], onProgress?: ImportProgressFn): Promise<ImportOutcome>;
  readDocumentBytes(doc: DocumentRecord): Promise<Uint8Array>;
  coverUrl(doc: DocumentRecord): Promise<string | null>;
  updateDocumentSettings(id: string, settingsJson: string): Promise<void>;
  /** 元数据编辑（书名/作者/出版/ISBN）；只改传入的字段 */
  updateDocumentMeta(id: string, patch: DocumentMetaPatch): Promise<void>;
  /** 目录编辑（DOCX 正则识别/手动设标题后回写） */
  updateDocumentToc(id: string, tocJson: string): Promise<void>;
  /**
   * 删除文档：连带批注、链接、覆盖层、原件与贴图文件一起清掉（B-003）。
   * 书架删除入口用，进回收站之前先让调用方二次确认。
   */
  deleteDocument(id: string): Promise<void>;
  /**
   * 用指定页重新生成封面（B-005）：写盘后返回新的 cover_path。
   * 只改应用数据目录里的 cover.png，不动原件。
   */
  setDocumentCover(id: string, png: Uint8Array): Promise<string>;
  /** 多分类整体覆盖写（迁移 v5）；主分类同步写进 documents.category */
  setDocumentCategories(id: string, names: string[]): Promise<void>;
  touchDocument(id: string): Promise<void>;
  pickFiles(): Promise<PickedFile[]>;
  /**
   * Android 分享接收：取走共享收件箱里的文件（取后即删，避免重复导入）。
   * 桌面与浏览器返回空数组。
   */
  takeSharedFiles(): Promise<PickedFile[]>;
  onDragDrop(handler: (event: DragDropEvent) => void): () => void;
  /**
   * Android 返回键。handler 返回 true 表示已处理（不退出应用），返回 false 由应用退出。
   * 其他平台返回 no-op 取消函数。
   */
  onBackButton(handler: () => boolean): () => void;

  /** 批注：按文档读取，按创建时间倒序 */
  listAnnotations(docId: string): Promise<Annotation[]>;
  createAnnotation(input: AnnotationDraftInput): Promise<Annotation>;
  updateAnnotation(id: string, patch: AnnotationPatch): Promise<Annotation | null>;
  deleteAnnotation(id: string): Promise<void>;
  /**
   * 同步落地（P4）：把对端传来的批注按**原 id** 写进来，并按 id 删掉已被对端删除的那些。
   * 不能复用 createAnnotation —— 它每次都生成新 id，同一段批注会在两台设备上分成两条。
   */
  importAnnotations(upserts: readonly Annotation[], removals: readonly string[]): Promise<void>;

  /** 跨文档链接：按文档读取（含该文档所有批注的链接） */
  listLinks(docId: string): Promise<AnnotationLink[]>;
  createLink(input: LinkDraftInput): Promise<AnnotationLink>;
  deleteLink(id: string): Promise<void>;

  /**
   * 人工补字的字形（B-079 / D-106）：归一化坐标 + 五态 + rev，是补字的持久化真值。
   * 按文档整批读写；写时由平台层按 id 比对内容，变了才抬 rev。
   */
  listGlyphs(docId: string): Promise<Glyph[]>;
  saveGlyphs(docId: string, glyphs: Glyph[]): Promise<void>;
  /**
   * 同步落地（P4）：把对端字形按原 rev **原样**写进来，不抬 rev、不写变更日志。
   * 必须与 `saveGlyphs` 分开 —— 抬 rev 会让本机凭空变成「更新的一方」，
   * 之后对端再改同一条时 rev 反而更低，改动会被自己压掉。
   */
  importGlyphs(glyphs: readonly Glyph[]): Promise<void>;

  /** 覆盖层：手绘与贴图，按文档读取 */
  listOverlays(docId: string): Promise<Overlay[]>;
  createOverlay(input: OverlayDraftInput): Promise<Overlay>;
  updateOverlayData(id: string, dataJson: string): Promise<void>;
  deleteOverlay(id: string): Promise<void>;
  /** 贴图落盘，返回 filePath（相对应用数据目录）；浏览器回退存 IndexedDB */
  saveOverlayImage(docId: string, overlayId: string, bytes: Uint8Array, ext: string): Promise<string>;
  /** 贴图显示用 URL（objectURL）；文件丢失返回 null */
  overlayImageUrl(overlay: Overlay): Promise<string | null>;
  /** 重新指定贴图文件（B-020）：换盘后文件丢了，可指向新选的一张图 */
  updateOverlayFile(id: string, filePath: string): Promise<void>;

  /**
   * 指向某个词典词条的链接（B-043）：删词条前告知「有 N 处批注引用它」。
   * 返回所属文档 id、批注 id 与该链接的文字，供确认框列出来。
   */
  listLinksToDict(entryId: string): Promise<{ docId: string; annotationId: string; label: string }[]>;

  /** 自输词典：全量读取（条目量小，一次读进内存）；按 updated_at 倒序 */
  listDictEntries(): Promise<DictEntry[]>;
  /** 新增或覆盖（同 id 即更新），调用方负责填 id 与时间戳 */
  saveDictEntry(entry: DictEntry): Promise<void>;
  deleteDictEntry(id: string): Promise<void>;

  /**
   * 导出文本（批注 Markdown / 录文 TXT）：让用户选位置并写盘。
   * 返回 false 表示用户取消；写盘失败抛错，由调用方提示。
   * Tauri 走系统保存对话框 + fs 写入（对话框选中的路径会动态加入 fs 作用域），
   * 浏览器回退走 Blob 下载。
   */
  saveTextFile(suggestedName: string, content: string): Promise<boolean>;

  /**
   * 同步（P4）：本机增量变更。写入路径（字形 / 批注）在平台层内部追加，
   * 调用方无须知道日志存在；读取只取 `synced = 0` 的部分，推成功后按 seq 标记。
   */
  listPendingChanges(limit: number): Promise<ChangeRow[]>;
  markChangesSynced(seqs: number[]): Promise<void>;
  /**
   * 兜底补记（B-092）：把「本机有、change_log 里没有」的变更补进日志。
   * 日志写失败是静默的（`appendChange` 吞错），丢的那一笔靠这里重新排队。
   * 返回真正写进去的条数。
   */
  backfillChanges(records: readonly ChangeRecord[]): Promise<number>;
  /** 同步用键值（device_id / 远端游标 / 上次同步时间），与设置分开存 */
  getSyncValue(key: string): Promise<string | null>;
  setSyncValue(key: string, value: string): Promise<void>;

  /** WebDAV 请求（只给同步用）；网络/证书错误抛错，HTTP 状态码原样返回 */
  webdav(request: WebdavRequest): Promise<WebdavResponse>;

  /**
   * 凭据：Tauri 走系统钥匙串（Windows 凭据管理 / macOS Keychain），
   * 浏览器回退存 localStorage —— 仅用于开发验证，UI 上必须写明这一点。
   */
  secretGet(key: string): Promise<string | null>;
  secretSet(key: string, value: string): Promise<void>;
  secretDelete(key: string): Promise<void>;
}

/** 平台实现需提供的落盘能力，导入流程（importPdf / importDocx）与之解耦 */
export interface DocumentStore {
  findByHash(hash: string): Promise<DocumentRecord | null>;
  /** coverPng 为 null 表示无封面（DOCX），实现方应返回空 coverPath */
  save(
    id: string,
    ext: string,
    original: Uint8Array,
    coverPng: Uint8Array | null,
  ): Promise<{ filePath: string; coverPath: string }>;
  insert(doc: DocumentRecord): Promise<void>;
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
