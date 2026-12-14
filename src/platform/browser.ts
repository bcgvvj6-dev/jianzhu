// 浏览器回退实现：仅用于没有 Tauri 时的开发验证（npm run dev）。
// 文档元数据存 localStorage，原件与封面存 IndexedDB；不依赖任何原生能力。
import { importAll, cacheCoverUrl, cacheImageUrl, dropCoverCache, dropImageCache, imageMimeOf } from './shared';
import type { Annotation } from '../core/annotations';
import type { AnnotationLink } from '../core/links';
import type { Overlay } from '../core/overlays';
import { parseEntry, type DictEntry } from '../core/dictionary';
import { bumpGlyphRevs, parseGlyph, type Glyph } from '../core/glyph';
import { annotationChange, glyphChange, newDeviceId, type ChangeRecord, type ChangeRow } from '../core/syncPack';
import type {
  DocumentRecord,
  DocumentStore,
  DragDropEvent,
  PickedFile,
  Platform,
  WebdavRequest,
  WebdavResponse,
} from './types';
import { newId } from './types';

const DOCS_KEY = 'jianzhu.documents';
const ANNOTATIONS_KEY = 'jianzhu.annotations';
const LINKS_KEY = 'jianzhu.links';
const OVERLAYS_KEY = 'jianzhu.overlays';
/** 人工补字的字形（B-079）：浏览器回退没有 SQL，按文档存 localStorage */
const GLYPHS_KEY = 'jianzhu.glyphs';
/** 同步（P4）：变更日志 / 设备号 / 键值 / 凭证，全在 localStorage（仅开发验证） */
const CHANGES_KEY = 'jianzhu.sync.changes';
const SEQ_KEY = 'jianzhu.sync.seq';
const SYNC_VALUES_KEY = 'jianzhu.sync.values';
const SECRETS_KEY = 'jianzhu.sync.secrets';
const DB_NAME = 'jianzhu';
const STORE_NAME = 'files';

function loadDocs(): DocumentRecord[] {
  try {
    const raw = localStorage.getItem(DOCS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    // 旧数据没有 category（迁移 v3 之前），补空串，避免筛选时出现 undefined
    return (parsed as DocumentRecord[]).map((d) => ({
      ...d,
      category: d.category ?? '',
      categories: Array.isArray(d.categories) ? d.categories : d.category ? [d.category] : [],
    }));
  } catch {
    return [];
  }
}

function saveDocs(docs: DocumentRecord[]): void {
  localStorage.setItem(DOCS_KEY, JSON.stringify(docs));
}

function updateDoc(id: string, patch: Partial<DocumentRecord>): void {
  saveDocs(loadDocs().map((d) => (d.id === id ? { ...d, ...patch } : d)));
}

function loadAnnotations(): Annotation[] {
  try {
    const raw = localStorage.getItem(ANNOTATIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Annotation[]) : [];
  } catch {
    return [];
  }
}

function saveAnnotations(list: Annotation[]): void {
  localStorage.setItem(ANNOTATIONS_KEY, JSON.stringify(list));
}

/* ---------------- 同步（P4）：变更日志（开发回退版） ------------------ */

function loadChanges(): ChangeRow[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CHANGES_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return (parsed as ChangeRow[]).filter((r) => r && typeof r.seq === 'number');
  } catch {
    return [];
  }
}

function saveChanges(list: ChangeRow[]): void {
  localStorage.setItem(CHANGES_KEY, JSON.stringify(list));
}

/** 返回是否真的写进去了：兜底补记（B-092）要据此报数 */
function appendChange(record: ChangeRecord): boolean {
  try {
    const seq = Number(localStorage.getItem(SEQ_KEY) ?? '0') + 1;
    localStorage.setItem(SEQ_KEY, String(seq));
    const row: ChangeRow = {
      ...record,
      docId: record.docId,
      deviceId: record.deviceId || deviceId(),
      seq,
      synced: false,
    };
    saveChanges([...loadChanges(), row]);
    return true;
  } catch {
    /* 配额满 / 隐私模式：日志是加速器，同步时的全量比对会补回来（B-092） */
    return false;
  }
}

function loadSyncValues(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SYNC_VALUES_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** 开发回退的设备号：与 Tauri 侧同形，便于同一套远端目录混用 */
function deviceId(): string {
  const values = loadSyncValues();
  if (values.device_id) return values.device_id;
  const fresh = newDeviceId();
  localStorage.setItem(SYNC_VALUES_KEY, JSON.stringify({ ...values, device_id: fresh }));
  return fresh;
}

function loadSecrets(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SECRETS_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Basic 认证要 base64，用户名 / 密码可能是中文，先按 UTF-8 编码 */
function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

const DICT_KEY = 'jianzhu.dictionary';

function loadDict(): DictEntry[] {
  try {
    const raw = localStorage.getItem(DICT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.map(parseEntry).filter((entry): entry is DictEntry => entry !== null);
  } catch {
    return [];
  }
}

function saveDict(list: DictEntry[]): void {
  localStorage.setItem(DICT_KEY, JSON.stringify(list));
}

function loadLinks(): AnnotationLink[] {
  try {
    const raw = localStorage.getItem(LINKS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as AnnotationLink[]) : [];
  } catch {
    return [];
  }
}

function saveLinks(list: AnnotationLink[]): void {
  localStorage.setItem(LINKS_KEY, JSON.stringify(list));
}

function loadOverlays(): Overlay[] {
  try {
    const raw = localStorage.getItem(OVERLAYS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Overlay[]) : [];
  } catch {
    return [];
  }
}

function saveOverlays(list: Overlay[]): void {
  localStorage.setItem(OVERLAYS_KEY, JSON.stringify(list));
}

type GlyphStore = Record<string, Glyph[]>;

function loadGlyphStore(): GlyphStore {
  try {
    const raw = localStorage.getItem(GLYPHS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const store: GlyphStore = {};
    for (const [docId, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const clean = list.map(parseGlyph).filter((g): g is Glyph => g !== null && g.docId === docId);
      if (clean.length > 0) store[docId] = clean;
    }
    return store;
  } catch {
    return {};
  }
}

function saveGlyphStore(store: GlyphStore): void {
  localStorage.setItem(GLYPHS_KEY, JSON.stringify(store));
}

let dbPromise: Promise<IDBDatabase> | null = null;
function idb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

async function idbGet(key: string): Promise<Uint8Array | null> {
  const database = await idb();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve((request.result as Uint8Array | undefined) ?? null);
    request.onerror = () => reject(request.error);
  });
}

async function idbSet(key: string, bytes: Uint8Array): Promise<void> {
  const database = await idb();
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(bytes, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDel(key: string): Promise<void> {
  const database = await idb();
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const store: DocumentStore = {
  async findByHash(hash) {
    return loadDocs().find((d) => d.fileHash === hash) ?? null;
  },
  async save(id, ext, original, coverPng) {
    await idbSet(`${id}:original`, original);
    if (coverPng) {
      await idbSet(`${id}:cover`, coverPng);
      return { filePath: `idb:${id}:original.${ext}`, coverPath: `idb:${id}:cover` };
    }
    return { filePath: `idb:${id}:original.${ext}`, coverPath: '' };
  },
  async insert(doc) {
    saveDocs([...loadDocs(), doc]);
  },
};

async function readPickedFile(file: PickedFile): Promise<Uint8Array> {
  if (file.bytes) return file.bytes;
  throw new Error('浏览器回退实现只接受带内容的文件');
}

function idbKey(path: string): string {
  return path.startsWith('idb:') ? path.slice(4).replace(/\.[^.]+$/, '') : path;
}

function pickWithInput(): Promise<PickedFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    input.style.display = 'none';
    const done = (files: PickedFile[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => {
      void (async () => {
        const picked = await Promise.all(
          Array.from(input.files ?? []).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
        );
        done(picked);
      })();
    });
    input.addEventListener('cancel', () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

export function createPlatform(): Platform {
  return {
    async init() {
      /* 无需初始化 */
    },

    async listDocuments() {
      return [...loadDocs()].sort((a, b) => (b.lastReadAt ?? b.createdAt) - (a.lastReadAt ?? a.createdAt));
    },

    async importFiles(files, onProgress) {
      return importAll(files, readPickedFile, store, onProgress);
    },

    async takeSharedFiles() {
      // 浏览器回退没有系统分享入口
      return [];
    },

    async readDocumentBytes(doc) {
      const bytes = await idbGet(idbKey(doc.filePath));
      if (!bytes) throw new Error('文档原件不存在');
      return bytes;
    },

    coverUrl(doc) {
      if (!doc.coverPath) return Promise.resolve(null);
      return cacheCoverUrl(`${doc.id}:${doc.coverPath}`, () => idbGet(idbKey(doc.coverPath)));
    },

    async updateDocumentSettings(id, settingsJson) {
      updateDoc(id, { settingsJson });
    },

    async updateDocumentMeta(id, patch) {
      const clean: Partial<DocumentRecord> = {};
      if (patch.title !== undefined) clean.title = patch.title;
      if (patch.author !== undefined) clean.author = patch.author;
      if (patch.publisher !== undefined) clean.publisher = patch.publisher;
      if (patch.isbn !== undefined) clean.isbn = patch.isbn;
      if (patch.category !== undefined) clean.category = patch.category;
      if (patch.categories !== undefined) {
        clean.categories = patch.categories;
        clean.category = patch.categories[0] ?? '';
      }
      if (patch.pageCount !== undefined) clean.pageCount = patch.pageCount;
      updateDoc(id, clean);
    },

    async setDocumentCategories(id, names) {
      const clean = [...new Set(names.map((n) => n.trim()).filter((n) => n !== ''))];
      updateDoc(id, { categories: clean, category: clean[0] ?? '' });
    },

    async updateDocumentToc(id, tocJson) {
      updateDoc(id, { tocJson });
    },

    async deleteDocument(id) {
      const doc = loadDocs().find((d) => d.id === id);
      // 浏览器回退没有外键级联：批注、链接、覆盖层与原件都要手动清
      const annotations = loadAnnotations();
      const gone = new Set(annotations.filter((a) => a.docId === id).map((a) => a.id));
      saveAnnotations(annotations.filter((a) => a.docId !== id));
      saveLinks(loadLinks().filter((l) => !gone.has(l.annotationId)));
      const overlays = loadOverlays();
      const mine = overlays.filter((o) => o.docId === id);
      saveOverlays(overlays.filter((o) => o.docId !== id));
      const glyphStore = loadGlyphStore();
      delete glyphStore[id];
      saveGlyphStore(glyphStore);
      saveDocs(loadDocs().filter((d) => d.id !== id));
      dropCoverCache(doc ? `${doc.id}:` : id);
      for (const overlay of mine) {
        if (overlay.filePath) dropImageCache(overlay.filePath);
        await idbDel(idbKey(overlay.filePath || overlay.id)).catch(() => undefined);
      }
      if (doc) {
        await idbDel(idbKey(doc.filePath)).catch(() => undefined);
        if (doc.coverPath) await idbDel(idbKey(doc.coverPath)).catch(() => undefined);
      }
    },

    async setDocumentCover(id, png) {
      await idbSet(`${id}:cover`, png);
      const coverPath = `idb:${id}:cover`;
      updateDoc(id, { coverPath });
      dropCoverCache(`${id}:`);
      return coverPath;
    },

    async touchDocument(id) {
      updateDoc(id, { lastReadAt: Date.now() });
    },

    pickFiles: pickWithInput,

    onDragDrop(handler: (event: DragDropEvent) => void) {
      let depth = 0;
      const onEnter = (e: DragEvent) => {
        e.preventDefault();
        depth += 1;
        handler({ type: 'over' });
      };
      const onOver = (e: DragEvent) => e.preventDefault();
      const onLeave = (e: DragEvent) => {
        e.preventDefault();
        depth = Math.max(0, depth - 1);
        if (depth === 0) handler({ type: 'leave' });
      };
      const onDrop = async (e: DragEvent) => {
        e.preventDefault();
        depth = 0;
        const files = await Promise.all(
          Array.from(e.dataTransfer?.files ?? []).map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
        );
        handler({ type: 'drop', files });
      };
      window.addEventListener('dragenter', onEnter);
      window.addEventListener('dragover', onOver);
      window.addEventListener('dragleave', onLeave);
      window.addEventListener('drop', onDrop);
      return () => {
        window.removeEventListener('dragenter', onEnter);
        window.removeEventListener('dragover', onOver);
        window.removeEventListener('dragleave', onLeave);
        window.removeEventListener('drop', onDrop);
      };
    },

    onBackButton() {
      // 浏览器回退没有系统返回键
      return () => undefined;
    },

    async listAnnotations(docId) {
      return loadAnnotations()
        .filter((a) => a.docId === docId)
        .sort((a, b) => b.createdAt - a.createdAt);
    },

    async createAnnotation(input) {
      const now = Date.now();
      const annotation: Annotation = {
        id: newId(),
        docId: input.docId,
        category: input.category,
        scope: input.scope,
        anchorJson: input.anchorJson,
        quoteText: input.quoteText,
        noteMd: input.noteMd,
        createdAt: now,
        updatedAt: now,
      };
      saveAnnotations([...loadAnnotations(), annotation]);
      appendChange(annotationChange(annotation));
      return annotation;
    },

    async updateAnnotation(id, patch) {
      const list = loadAnnotations();
      const at = list.findIndex((a) => a.id === id);
      if (at < 0) return null;
      const updated: Annotation = { ...list[at]!, ...patch, updatedAt: Date.now() };
      list[at] = updated;
      saveAnnotations(list);
      appendChange(annotationChange(updated));
      return updated;
    },

    /** 同步落地：按原 id 覆盖写 + 按 id 删除；**不写变更日志**，否则两端来回打乒乓 */
    async importAnnotations(upserts, removals) {
      const gone = new Set(removals);
      let list = loadAnnotations().filter((a) => !gone.has(a.id));
      if (removals.length > 0) {
        saveLinks(loadLinks().filter((l) => !gone.has(l.annotationId)));
      }
      const byId = new Map(list.map((a) => [a.id, a]));
      for (const a of upserts) byId.set(a.id, a);
      list = [...byId.values()];
      saveAnnotations(list);
    },

    async listDictEntries() {
      return loadDict().sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveDictEntry(entry) {
      const list = loadDict();
      const index = list.findIndex((item) => item.id === entry.id);
      if (index >= 0) list[index] = entry;
      else list.push(entry);
      saveDict(list);
    },

    async deleteDictEntry(id) {
      saveDict(loadDict().filter((item) => item.id !== id));
    },

    async deleteAnnotation(id) {
      const target = loadAnnotations().find((a) => a.id === id);
      saveAnnotations(loadAnnotations().filter((a) => a.id !== id));
      // 浏览器回退没有外键级联，手动清理指向该批注的链接
      saveLinks(loadLinks().filter((l) => l.annotationId !== id));
      if (target) {
        const now = Date.now();
        appendChange({
          entity: 'annotation',
          entityId: id,
          docId: target.docId,
          rev: now,
          op: 'delete',
          payload: null,
          createdAt: now,
          deviceId: '',
        });
      }
    },

    /** 浏览器回退：Blob + 下载链接。仅用于开发验证，产品形态走 Tauri 的系统保存框。 */
    async saveTextFile(suggestedName, content) {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // 立刻 revoke 会让部分浏览器取消下载，交给下一轮事件循环
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return true;
    },

    async listLinks(docId) {
      const ids = new Set(loadAnnotations().filter((a) => a.docId === docId).map((a) => a.id));
      // 旧数据没有 targetKind（阶段 2 起只支持文档目标），按 doc 归一
      return loadLinks()
        .filter((l) => ids.has(l.annotationId))
        .map((l) => ({ ...l, targetKind: l.targetKind === 'dict' ? ('dict' as const) : ('doc' as const) }));
    },

    async createLink(input) {
      const link: AnnotationLink = { id: newId(), ...input };
      saveLinks([...loadLinks(), link]);
      return link;
    },

    async deleteLink(id) {
      saveLinks(loadLinks().filter((l) => l.id !== id));
    },

    async listGlyphs(docId) {
      return loadGlyphStore()[docId] ?? [];
    },

    async saveGlyphs(docId, glyphs) {
      const store = loadGlyphStore();
      const old = store[docId] ?? [];
      const merged = bumpGlyphRevs(old, glyphs, Date.now());
      if (merged.length > 0) store[docId] = merged;
      else delete store[docId];
      saveGlyphStore(store);
      const before = new Map(old.map((g) => [g.id, g]));
      for (const g of merged) {
        const prev = before.get(g.id);
        if (prev && prev.rev === g.rev && prev.updatedAt === g.updatedAt) continue;
        appendChange(glyphChange(g));
      }
    },

    /** 同步落地：按原 rev 写回，不抬 rev、不记日志 */
    async importGlyphs(glyphs) {
      const store = loadGlyphStore();
      for (const g of glyphs) {
        const list = store[g.docId] ?? [];
        const at = list.findIndex((item) => item.id === g.id);
        if (at >= 0) list[at] = g;
        else list.push(g);
        store[g.docId] = list;
      }
      saveGlyphStore(store);
    },

    async listOverlays(docId) {
      return loadOverlays()
        .filter((o) => o.docId === docId)
        .sort((a, b) => a.createdAt - b.createdAt);
    },

    async createOverlay(input) {
      const overlay: Overlay = { ...input, id: input.id ?? newId(), createdAt: Date.now() };
      saveOverlays([...loadOverlays(), overlay]);
      return overlay;
    },

    async updateOverlayData(id, dataJson) {
      saveOverlays(loadOverlays().map((o) => (o.id === id ? { ...o, dataJson } : o)));
    },

    async deleteOverlay(id) {
      const list = loadOverlays();
      const target = list.find((o) => o.id === id);
      saveOverlays(list.filter((o) => o.id !== id));
      if (target?.filePath) {
        dropImageCache(target.filePath);
        await idbDel(idbKey(target.filePath)).catch(() => undefined);
      }
    },

    async saveOverlayImage(_docId, overlayId, bytes, ext) {
      const key = `overlay:${overlayId}`;
      await idbSet(key, bytes);
      return `idb:${key}.${ext}`;
    },

    overlayImageUrl(overlay) {
      if (!overlay.filePath) return Promise.resolve(null);
      return cacheImageUrl(overlay.filePath, () => idbGet(idbKey(overlay.filePath)), imageMimeOf(overlay.filePath));
    },

    async updateOverlayFile(id, filePath) {
      saveOverlays(loadOverlays().map((o) => (o.id === id ? { ...o, filePath } : o)));
    },

    async listLinksToDict(entryId) {
      const annotations = new Map(loadAnnotations().map((a) => [a.id, a]));
      return loadLinks()
        .filter((l) => l.targetKind === 'dict' && l.targetAnchorJson.includes(`"entryId":"${entryId}"`))
        .flatMap((l) => {
          const annotation = annotations.get(l.annotationId);
          return annotation ? [{ docId: annotation.docId, annotationId: l.annotationId, label: l.label }] : [];
        });
    },

    async listPendingChanges(limit) {
      return loadChanges()
        .filter((r) => !r.synced)
        .sort((a, b) => a.seq - b.seq)
        .slice(0, Math.max(1, Math.floor(limit)));
    },

    async markChangesSynced(seqs) {
      if (seqs.length === 0) return;
      const done = new Set(seqs);
      saveChanges(loadChanges().map((r) => (done.has(r.seq) ? { ...r, synced: true } : r)));
    },

    async backfillChanges(records) {
      let written = 0;
      for (const rec of records) {
        if (appendChange(rec)) written += 1;
      }
      return written;
    },

    async getSyncValue(key) {
      return loadSyncValues()[key] ?? null;
    },

    async setSyncValue(key, value) {
      localStorage.setItem(SYNC_VALUES_KEY, JSON.stringify({ ...loadSyncValues(), [key]: value }));
    },

    /**
     * 开发回退的 WebDAV：直接 fetch。**只有本地测试服务器可用** ——
     * 真实 WebDAV 服务器不会给开发页发 CORS 头，产品形态一律走 Tauri 的 Rust 请求。
     */
    async webdav(request: WebdavRequest): Promise<WebdavResponse> {
      const headers: Record<string, string> = { ...(request.headers ?? {}) };
      if (request.username) {
        headers.Authorization = `Basic ${base64Utf8(`${request.username}:${request.password ?? ''}`)}`;
      }
      const init: RequestInit = { method: request.method, headers };
      if (request.body !== undefined && request.method === 'PUT') {
        init.body = request.body;
        headers['Content-Type'] = headers['Content-Type'] ?? 'application/json; charset=utf-8';
      }
      const res = await fetch(request.url, init);
      return { status: res.status, body: await res.text() };
    },

    async secretGet(key) {
      return loadSecrets()[key] ?? null;
    },

    async secretSet(key, value) {
      localStorage.setItem(SECRETS_KEY, JSON.stringify({ ...loadSecrets(), [key]: value }));
    },

    async secretDelete(key) {
      const all = loadSecrets();
      delete all[key];
      localStorage.setItem(SECRETS_KEY, JSON.stringify(all));
    },
  };
}
