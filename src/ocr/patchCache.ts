/**
 * 文本层补丁的本地缓存（IndexedDB）。
 *
 * 与 OCR 结果同性质：可再生的派生数据，不进 SQLite、不参与备份导出。
 * 单独一个库（`jianzhu-text`）而不是塞进 `jianzhu-ocr`：OCR 的库有自己的版本号与
 * 升级路径，混进去会让「补丁」这种纯本地修正去承担识别缓存的迁移风险。
 *
 * 键是 [docId, page]：翻到哪页读哪页；打开书时一次读全（每页只有几百字节）。
 */
import { parsePatch, type PageTextPatch } from '../core/textPatch';

const DB_NAME = 'jianzhu-text';
const STORE = 'pages';
const VERSION = 1;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: ['docId', 'page'] });
        store.createIndex('docId', 'docId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    // 隐私模式禁写时不要抛：补字仍然能用，只是关掉应用就没了
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

interface Row {
  docId: string;
  page: number;
  patch: PageTextPatch;
}

function tx(db: IDBDatabase, mode: IDBTransactionMode): IDBObjectStore {
  return db.transaction(STORE, mode).objectStore(STORE);
}

/** 一本书的全部补丁：打开书时一次取回 */
export async function readPatchDoc(docId: string): Promise<Map<number, PageTextPatch>> {
  const map = new Map<number, PageTextPatch>();
  const db = await openDb();
  if (!db) return map;
  return new Promise((resolve) => {
    const req = tx(db, 'readonly').index('docId').getAll(docId);
    req.onsuccess = () => {
      for (const row of (req.result as Row[]) ?? []) {
        const patch = parsePatch(row.patch);
        if (patch.added.length > 0 || patch.removed.length > 0) map.set(row.page, patch);
      }
      resolve(map);
    };
    req.onerror = () => resolve(map);
  });
}

export async function writePatchPage(docId: string, page: number, patch: PageTextPatch): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const empty = patch.added.length === 0 && patch.removed.length === 0;
  await new Promise<void>((resolve) => {
    const store = tx(db, 'readwrite');
    const req = empty ? store.delete([docId, page]) : store.put({ docId, page, patch } satisfies Row);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
}

export async function clearPatchDoc(docId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const keys = await new Promise<IDBValidKey[]>((resolve) => {
    const req = tx(db, 'readonly').index('docId').getAllKeys(docId);
    req.onsuccess = () => resolve(req.result ?? []);
    req.onerror = () => resolve([]);
  });
  if (keys.length === 0) return;
  await new Promise<void>((resolve) => {
    const store = tx(db, 'readwrite');
    for (const key of keys) store.delete(key);
    store.transaction.oncomplete = () => resolve();
    store.transaction.onerror = () => resolve();
  });
}
