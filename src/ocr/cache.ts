/**
 * OCR 结果的本地缓存（IndexedDB）。
 *
 * 为什么单独存、不进 SQLite：识别结果是**可再生的派生数据**——书没变，结果就不变；
 * 书换了（重新导入）docId 就是新的，旧记录自然作废。放进 documents 的 schema
 * 会迫使迁移、备份、导出都去处理一堆几 MB 的派生文本，得不偿失。
 *
 * 键是 [docId, page]：一本书一页一条，读单页不用扫全表。
 */
import type { OcrPage } from './types';

const DB_NAME = 'jianzhu-ocr';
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
    // 隐私模式或配额被禁时不要抛：识别本身仍然能用，只是不缓存
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

interface Row {
  docId: string;
  page: number;
  data: OcrPage;
}

function tx(db: IDBDatabase, mode: IDBTransactionMode): IDBObjectStore {
  return db.transaction(STORE, mode).objectStore(STORE);
}

export async function readOcrPage(docId: string, page: number): Promise<OcrPage | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const req = tx(db, 'readonly').get([docId, page]);
    req.onsuccess = () => {
      const row = req.result as Row | undefined;
      resolve(row?.data ?? null);
    };
    req.onerror = () => resolve(null);
  });
}

/** 一本书已识别的所有页：打开书时一次取回，翻页就不用等 IO */
export async function readOcrDoc(docId: string): Promise<Map<number, OcrPage>> {
  const map = new Map<number, OcrPage>();
  const db = await openDb();
  if (!db) return map;
  return new Promise((resolve) => {
    const req = tx(db, 'readonly').index('docId').getAll(docId);
    req.onsuccess = () => {
      for (const row of (req.result as Row[]) ?? []) map.set(row.page, row.data);
      resolve(map);
    };
    req.onerror = () => resolve(map);
  });
}

export async function writeOcrPage(docId: string, page: OcrPage): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const req = tx(db, 'readwrite').put({ docId, page: page.page, data: page } satisfies Row);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
}

export async function deleteOcrPage(docId: string, page: number): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const req = tx(db, 'readwrite').delete([docId, page]);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
}

export async function clearOcrDoc(docId: string): Promise<void> {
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

export async function ocrDocStats(docId: string): Promise<{ pages: number; chars: number }> {
  const map = await readOcrDoc(docId);
  let chars = 0;
  for (const p of map.values()) for (const it of p.items) chars += it.str.length;
  return { pages: map.size, chars };
}
