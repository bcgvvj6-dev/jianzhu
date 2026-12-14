// 唯一允许 import @tauri-apps/* 的文件。Rust 侧零自研，全部走官方插件。
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { exit as exitApp, onBackButtonPress } from '@tauri-apps/api/app';
import { open, save } from '@tauri-apps/plugin-dialog';
import { BaseDirectory, mkdir, readDir, readFile, remove, writeFile } from '@tauri-apps/plugin-fs';
import Database from '@tauri-apps/plugin-sql';
import { cacheCoverUrl, cacheImageUrl, dropCoverCache, dropImageCache, fileNameOf, imageMimeOf, importAll } from './shared';
import { applyMigrations } from './migrations';
import type { Annotation } from '../core/annotations';
import { parseEntry, type DictEntry } from '../core/dictionary';
import { bumpGlyphRevs, parseGlyph, type Glyph } from '../core/glyph';
import type { AnnotationLink } from '../core/links';
import type { Overlay } from '../core/overlays';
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

const DB_URL = 'sqlite:jianzhu.db';
const LIBRARY_DIR = 'library';
/** Android 分享收件箱：与 Kotlin 侧 filesDir/shared-inbox 对应 */
const SHARED_INBOX = 'shared-inbox';
const IMPORT_FILTERS = [{ name: '文档', extensions: ['pdf', 'docx'] }];

let db: Database | null = null;

async function migrate(database: Database): Promise<void> {
  await database.execute(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
  );
  const rows = await database.select<{ v: number | null }[]>('SELECT MAX(version) AS v FROM schema_migrations');
  const applied = await applyMigrations(rows[0]?.v ?? 0, async (sql) => {
    await database.execute(sql);
  });
  for (const version of applied) {
    await database.execute('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [version, Date.now()]);
  }
}

async function getDb(): Promise<Database> {
  if (!db) {
    db = await Database.load(DB_URL);
    await migrate(db);
  }
  return db;
}

/* ---------------- 同步（P4）：设备号、变更日志、WebDAV ------------------ */

const DEVICE_ID_KEY = 'device_id';
/** 钥匙串里的服务名：一本书一个库，同步只有一个账号，故用固定名 */
const SECRET_SERVICE = 'jianzhu.webdav';

let deviceIdCache: string | null = null;

async function readSyncValue(database: Database, key: string): Promise<string | null> {
  const rows = await database.select<{ value: string }[]>(
    'SELECT value FROM sync_state WHERE key = ? LIMIT 1',
    [key],
  );
  return rows[0]?.value ?? null;
}

async function writeSyncValue(database: Database, key: string, value: string): Promise<void> {
  await database.execute(
    'INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

/** 本机设备号：第一次用到时生成并落库，之后永不改（远端按它分目录） */
async function deviceId(): Promise<string> {
  if (deviceIdCache) return deviceIdCache;
  const database = await getDb();
  const stored = await readSyncValue(database, DEVICE_ID_KEY);
  if (stored) {
    deviceIdCache = stored;
    return stored;
  }
  const fresh = newDeviceId();
  await writeSyncValue(database, DEVICE_ID_KEY, fresh);
  deviceIdCache = fresh;
  return fresh;
}

/**
 * 追加一条变更。**日志写失败不阻断主写入**：批注存进库才是用户要的，
 * 日志只是「下次同步从哪开始推」的加速器，丢一条最多是那一轮没推出去。
 * 返回值告诉调用方有没有写进去 —— 兜底补记（B-092）要据此报数。
 */
async function appendChange(database: Database, record: ChangeRecord): Promise<boolean> {
  try {
    const who = record.deviceId || (await deviceId());
    await database.execute(
      `INSERT INTO change_log (entity, entity_id, doc_id, rev, op, payload_json, created_at, device_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.entity,
        record.entityId,
        record.docId,
        record.rev,
        record.op,
        record.payload === null || record.payload === undefined ? 'null' : JSON.stringify(record.payload),
        record.createdAt || Date.now(),
        who,
      ],
    );
    return true;
  } catch {
    /* 日志是加速器，不是真值：这里静默，靠同步时的全量比对兜底（B-092） */
    return false;
  }
}

interface ChangeRowRaw {
  seq: number;
  entity: string;
  entity_id: string;
  doc_id: string | null;
  rev: number;
  op: string;
  payload_json: string;
  created_at: number;
  device_id: string;
  synced: number;
}

function rowToChange(row: ChangeRowRaw): ChangeRow | null {
  if (row.entity !== 'glyph' && row.entity !== 'annotation') return null;
  if (row.op !== 'upsert' && row.op !== 'delete') return null;
  let payload: unknown = null;
  try {
    payload = row.op === 'delete' ? null : JSON.parse(row.payload_json);
  } catch {
    return null;
  }
  return {
    seq: row.seq,
    entity: row.entity,
    entityId: row.entity_id,
    docId: row.doc_id ?? '',
    rev: row.rev,
    op: row.op,
    payload,
    createdAt: row.created_at,
    deviceId: row.device_id,
    synced: row.synced !== 0,
  };
}

interface DocumentRow {
  id: string;
  title: string;
  author: string;
  publisher: string;
  isbn: string;
  category: string | null;
  format: string;
  file_path: string;
  file_hash: string;
  page_count: number;
  cover_path: string;
  toc_json: string;
  settings_json: string;
  created_at: number;
  last_read_at: number | null;
}

interface GlyphRow {
  id: string;
  doc_id: string;
  page_no: number;
  x: number;
  y: number;
  w: number;
  h: number;
  column_idx: number | null;
  row_idx: number | null;
  is_inline_note: number;
  ocr_text: string | null;
  ocr_conf: number | null;
  text: string | null;
  state: string;
  rev: number;
  updated_at: number;
  device_id: string;
}

function rowToGlyph(row: GlyphRow): Glyph | null {
  return parseGlyph({
    id: row.id,
    docId: row.doc_id,
    pageNo: row.page_no,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    columnIdx: row.column_idx,
    rowIdx: row.row_idx,
    isInlineNote: row.is_inline_note === 1,
    ocrText: row.ocr_text,
    ocrConf: row.ocr_conf,
    text: row.text,
    state: row.state,
    rev: row.rev,
    updatedAt: row.updated_at,
    deviceId: row.device_id,
  });
}

interface AnnotationRow {
  id: string;
  doc_id: string;
  category: string;
  scope: string;
  anchor_json: string;
  quote_text: string;
  note_md: string;
  created_at: number;
  updated_at: number;
}

function rowToAnnotation(row: AnnotationRow): Annotation {
  return {
    id: row.id,
    docId: row.doc_id,
    category: row.category as Annotation['category'],
    scope: row.scope as Annotation['scope'],
    anchorJson: row.anchor_json,
    quoteText: row.quote_text,
    noteMd: row.note_md,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface DictRow {
  id: string;
  kind: string;
  term: string;
  pinyin: string;
  note_md: string;
  example: string;
  pattern_type: string | null;
  created_at: number;
  updated_at: number;
}

function rowToDictEntry(row: DictRow): DictEntry | null {
  return parseEntry({
    id: row.id,
    kind: row.kind,
    term: row.term,
    pinyin: row.pinyin,
    noteMd: row.note_md,
    example: row.example,
    patternType: row.pattern_type,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

interface LinkRow {
  id: string;
  annotation_id: string;
  label: string;
  target_kind?: string;
  target_doc_id: string;
  target_anchor_json: string;
}

function rowToLink(row: LinkRow): AnnotationLink {
  return {
    id: row.id,
    annotationId: row.annotation_id,
    label: row.label,
    // 迁移 v4 之前的行没有这一列，一律按文档目标处理
    targetKind: row.target_kind === 'dict' ? 'dict' : 'doc',
    targetDocId: row.target_doc_id,
    targetAnchorJson: row.target_anchor_json,
  };
}

interface OverlayRow {
  id: string;
  doc_id: string;
  kind: string;
  page_index: number;
  data_json: string;
  file_path: string;
  created_at: number;
}

function rowToOverlay(row: OverlayRow): Overlay {
  return {
    id: row.id,
    docId: row.doc_id,
    kind: row.kind === 'image' ? 'image' : 'ink',
    pageIndex: row.page_index,
    dataJson: row.data_json,
    filePath: row.file_path,
    createdAt: row.created_at,
  };
}

function rowToDocument(row: DocumentRow): DocumentRecord {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    publisher: row.publisher,
    isbn: row.isbn,
    // 迁移 v3 之前的行没有这一列（SELECT * 会给出 undefined），统一补空串
    category: row.category ?? '',
    categories: row.category ? [row.category] : [],
    format: row.format === 'docx' ? 'docx' : 'pdf',
    filePath: row.file_path,
    fileHash: row.file_hash,
    pageCount: row.page_count,
    coverPath: row.cover_path,
    tocJson: row.toc_json,
    settingsJson: row.settings_json,
    createdAt: row.created_at,
    lastReadAt: row.last_read_at,
  };
}

interface CategoryRow {
  doc_id: string;
  name: string;
}

const store: DocumentStore = {
  async findByHash(hash) {
    const database = await getDb();
    const rows = await database.select<DocumentRow[]>('SELECT * FROM documents WHERE file_hash = ? LIMIT 1', [hash]);
    return rows[0] ? rowToDocument(rows[0]) : null;
  },
  async save(id, ext, original, coverPng) {
    const dir = `${LIBRARY_DIR}/${id}`;
    await mkdir(dir, { recursive: true, baseDir: BaseDirectory.AppData });
    const filePath = `${dir}/original.${ext}`;
    await writeFile(filePath, original, { baseDir: BaseDirectory.AppData });
    if (!coverPng) return { filePath, coverPath: '' };
    const coverPath = `${dir}/cover.png`;
    await writeFile(coverPath, coverPng, { baseDir: BaseDirectory.AppData });
    return { filePath, coverPath };
  },
  async insert(doc) {
    const database = await getDb();
    await database.execute(
      `INSERT INTO documents (id, title, author, publisher, isbn, category, format, file_path, file_hash, page_count,
        cover_path, toc_json, settings_json, created_at, last_read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        doc.id, doc.title, doc.author, doc.publisher, doc.isbn, doc.category, doc.format, doc.filePath, doc.fileHash,
        doc.pageCount, doc.coverPath, doc.tocJson, doc.settingsJson, doc.createdAt, doc.lastReadAt,
      ],
    );
  },
};

async function readPickedFile(file: PickedFile): Promise<Uint8Array> {
  if (file.bytes) return file.bytes;
  if (!file.path) throw new Error('文件既无路径也无内容');
  return readFile(file.path);
}

export function createPlatform(): Platform {
  return {
    async init() {
      await getDb();
    },

    async listDocuments() {
      const database = await getDb();
      const rows = await database.select<DocumentRow[]>(
        'SELECT * FROM documents ORDER BY COALESCE(last_read_at, created_at) DESC',
      );
      // 多分类一次取回再合并：几百本书也只有几百行，不要让书架发 N 次查询
      let byDoc = new Map<string, string[]>();
      try {
        const cats = await database.select<CategoryRow[]>('SELECT doc_id, name FROM document_categories');
        byDoc = cats.reduce((map, row) => {
          const list = map.get(row.doc_id) ?? [];
          list.push(row.name);
          map.set(row.doc_id, list);
          return map;
        }, new Map<string, string[]>());
      } catch {
        /* 迁移未到位时按单分类兜底，不影响书架 */
      }
      return rows.map((row) => {
        const doc = rowToDocument(row);
        const extra = byDoc.get(doc.id);
        return extra && extra.length > 0 ? { ...doc, categories: extra } : doc;
      });
    },

    async importFiles(files, onProgress) {
      return importAll(files, readPickedFile, store, onProgress);
    },

    /**
     * Android 分享接收：Kotlin 侧把 intent 里的文件复制到 AppData/shared-inbox/，
     * 文件名格式为「时间戳-原名」。这里读成字节后立即删除，避免下次启动重复导入。
     */
    async takeSharedFiles() {
      let entries;
      try {
        entries = await readDir(SHARED_INBOX, { baseDir: BaseDirectory.AppData });
      } catch {
        return [];
      }
      const files: PickedFile[] = [];
      for (const entry of entries) {
        if (!entry.isFile || !entry.name) continue;
        if (!/\.(pdf|docx)$/i.test(entry.name)) continue;
        const path = `${SHARED_INBOX}/${entry.name}`;
        try {
          const bytes = await readFile(path, { baseDir: BaseDirectory.AppData });
          files.push({ name: entry.name.replace(/^\d+-/, ''), bytes });
        } catch {
          /* 单文件读取失败不影响其余分享文件 */
        }
        await remove(path, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
      }
      return files;
    },

    async readDocumentBytes(doc) {
      return readFile(doc.filePath, { baseDir: BaseDirectory.AppData });
    },

    coverUrl(doc) {
      if (!doc.coverPath) return Promise.resolve(null);
      return cacheCoverUrl(`${doc.id}:${doc.coverPath}`, () =>
        readFile(doc.coverPath, { baseDir: BaseDirectory.AppData }),
      );
    },

    async updateDocumentSettings(id, settingsJson) {
      const database = await getDb();
      await database.execute('UPDATE documents SET settings_json = ? WHERE id = ?', [settingsJson, id]);
    },

    async updateDocumentMeta(id, patch) {
      const sets: string[] = [];
      const values: unknown[] = [];
      if (patch.title !== undefined) {
        sets.push('title = ?');
        values.push(patch.title);
      }
      if (patch.author !== undefined) {
        sets.push('author = ?');
        values.push(patch.author);
      }
      if (patch.publisher !== undefined) {
        sets.push('publisher = ?');
        values.push(patch.publisher);
      }
      if (patch.isbn !== undefined) {
        sets.push('isbn = ?');
        values.push(patch.isbn);
      }
      if (patch.category !== undefined) {
        sets.push('category = ?');
        values.push(patch.category);
      }
      if (patch.pageCount !== undefined) {
        sets.push('page_count = ?');
        values.push(patch.pageCount);
      }
      if (sets.length === 0) return;
      const database = await getDb();
      await database.execute(`UPDATE documents SET ${sets.join(', ')} WHERE id = ?`, [...values, id]);
    },

    async updateDocumentToc(id, tocJson) {
      const database = await getDb();
      await database.execute('UPDATE documents SET toc_json = ? WHERE id = ?', [tocJson, id]);
    },

    async deleteDocument(id) {
      const database = await getDb();
      // 批注 / 链接 / 覆盖层由外键 ON DELETE CASCADE 清掉，这里只需删文档行与文件目录
      await database.execute('DELETE FROM documents WHERE id = ?', [id]);
      dropCoverCache(`${id}:`);
      await remove(`${LIBRARY_DIR}/${id}`, { baseDir: BaseDirectory.AppData, recursive: true }).catch(() => undefined);
    },

    async setDocumentCover(id, png) {
      const database = await getDb();
      const coverPath = `${LIBRARY_DIR}/${id}/cover.png`;
      await writeFile(coverPath, png, { baseDir: BaseDirectory.AppData });
      await database.execute('UPDATE documents SET cover_path = ? WHERE id = ?', [coverPath, id]);
      // 封面有 objectURL 缓存，换封面后必须失效，否则书架还显示旧图
      dropCoverCache(`${id}:`);
      return coverPath;
    },

    async setDocumentCategories(id, names) {
      const database = await getDb();
      const clean = [...new Set(names.map((n) => n.trim()).filter((n) => n !== ''))];
      await database.execute('DELETE FROM document_categories WHERE doc_id = ?', [id]);
      for (const name of clean) {
        await database.execute('INSERT OR IGNORE INTO document_categories (doc_id, name) VALUES (?, ?)', [id, name]);
      }
      // 主分类与关联表保持一致：角标、旧查询都读这一列
      await database.execute('UPDATE documents SET category = ? WHERE id = ?', [clean[0] ?? '', id]);
    },

    async touchDocument(id) {
      const database = await getDb();
      await database.execute('UPDATE documents SET last_read_at = ? WHERE id = ?', [Date.now(), id]);
    },

    async pickFiles() {
      const selected = await open({ multiple: true, directory: false, filters: IMPORT_FILTERS });
      if (!selected) return [];
      return selected.map((path) => ({ name: fileNameOf(path), path }));
    },

    onDragDrop(handler: (event: DragDropEvent) => void) {
      const pending = getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === 'drop') {
          handler({ type: 'drop', files: event.payload.paths.map((path) => ({ name: fileNameOf(path), path })) });
        } else if (event.payload.type === 'leave') {
          handler({ type: 'leave' });
        } else {
          handler({ type: 'over' });
        }
      });
      return () => {
        void pending.then((unlisten) => unlisten());
      };
    },

    onBackButton(handler) {
      let off: (() => void) | null = null;
      let disposed = false;
      void onBackButtonPress(() => {
        if (!handler()) void exitApp(0).catch(() => undefined);
      })
        .then((listener) => {
          if (disposed) void listener.unregister();
          else off = () => void listener.unregister();
        })
        .catch(() => undefined);
      return () => {
        disposed = true;
        off?.();
      };
    },

    async listAnnotations(docId) {
      const database = await getDb();
      const rows = await database.select<AnnotationRow[]>(
        'SELECT * FROM annotations WHERE doc_id = ? ORDER BY created_at DESC',
        [docId],
      );
      return rows.map(rowToAnnotation);
    },

    async createAnnotation(input) {
      const database = await getDb();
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
      await database.execute(
        `INSERT INTO annotations (id, doc_id, category, scope, anchor_json, quote_text, note_md, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          annotation.id, annotation.docId, annotation.category, annotation.scope,
          annotation.anchorJson, annotation.quoteText, annotation.noteMd, annotation.createdAt, annotation.updatedAt,
        ],
      );
      await appendChange(database, annotationChange(annotation));
      return annotation;
    },

    async updateAnnotation(id, patch) {      const database = await getDb();
      const sets: string[] = [];
      const values: unknown[] = [];
      if (patch.category !== undefined) {
        sets.push('category = ?');
        values.push(patch.category);
      }
      if (patch.noteMd !== undefined) {
        sets.push('note_md = ?');
        values.push(patch.noteMd);
      }
      if (patch.quoteText !== undefined) {
        sets.push('quote_text = ?');
        values.push(patch.quoteText);
      }
      if (patch.anchorJson !== undefined) {
        sets.push('anchor_json = ?');
        values.push(patch.anchorJson);
      }
      if (sets.length === 0) return null;
      sets.push('updated_at = ?');
      values.push(Date.now());
      values.push(id);
      await database.execute(`UPDATE annotations SET ${sets.join(', ')} WHERE id = ?`, values);
      const rows = await database.select<AnnotationRow[]>('SELECT * FROM annotations WHERE id = ? LIMIT 1', [id]);
      const updated = rows[0] ? rowToAnnotation(rows[0]) : null;
      if (updated) await appendChange(database, annotationChange(updated));
      return updated;
    },

    async listDictEntries() {
      const database = await getDb();
      const rows = await database.select<DictRow[]>('SELECT * FROM dict_entries ORDER BY updated_at DESC');
      return rows.map(rowToDictEntry).filter((entry): entry is DictEntry => entry !== null);
    },

    async saveDictEntry(entry) {
      const database = await getDb();
      await database.execute(
        `INSERT INTO dict_entries (id, kind, term, pinyin, note_md, example, pattern_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           term = excluded.term,
           pinyin = excluded.pinyin,
           note_md = excluded.note_md,
           example = excluded.example,
           pattern_type = excluded.pattern_type,
           updated_at = excluded.updated_at`,
        [
          entry.id, entry.kind, entry.term, entry.pinyin, entry.noteMd,
          entry.example, entry.patternType, entry.createdAt, entry.updatedAt,
        ],
      );
    },

    async deleteDictEntry(id) {
      const database = await getDb();
      await database.execute('DELETE FROM dict_entries WHERE id = ?', [id]);
    },

    async deleteAnnotation(id) {      const database = await getDb();
      // 先取 docId 与更新时间：删除记录必须带上归属，否则拉回来的设备不知删哪本书
      const rows = await database.select<{ doc_id: string; updated_at: number }[]>(
        'SELECT doc_id, updated_at FROM annotations WHERE id = ? LIMIT 1',
        [id],
      );
      await database.execute('DELETE FROM annotations WHERE id = ?', [id]);
      const row = rows[0];
      if (row) {
        const now = Date.now();
        await appendChange(database, {
          entity: 'annotation',
          entityId: id,
          docId: row.doc_id,
          rev: now,
          op: 'delete',
          payload: null,
          createdAt: now,
          deviceId: '',
        });
      }
    },

    /**
     * 同步落地：按原 id 覆盖写 + 按 id 删除。
     * 这两个动作**不再写 change_log** —— 它们本身就是从 change_log 推出来的，
     * 再记一遍会让两端来回打乒乓（A 推给 B，B 又当成新变更推回 A）。
     */
    async importAnnotations(upserts, removals) {
      const database = await getDb();
      for (const id of removals) {
        await database.execute('DELETE FROM annotations WHERE id = ?', [id]);
        await database.execute('DELETE FROM annotation_links WHERE annotation_id = ?', [id]);
      }
      for (const a of upserts) {
        await database.execute(
          `INSERT INTO annotations (id, doc_id, category, scope, anchor_json, quote_text, note_md, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             category = excluded.category,
             scope = excluded.scope,
             anchor_json = excluded.anchor_json,
             quote_text = excluded.quote_text,
             note_md = excluded.note_md,
             updated_at = excluded.updated_at`,
          [a.id, a.docId, a.category, a.scope, a.anchorJson, a.quoteText, a.noteMd, a.createdAt, a.updatedAt],
        );
      }
    },

    /**
     * 导出文本：系统保存对话框选位置，再把字节写进去。
     * 对话框选中的路径会被 plugin-dialog 动态加入 fs 作用域（与导入时「选择后授权」
     * 同一机制，见 capabilities/default.json 的说明），所以不需要放开整个磁盘。
     */
    async saveTextFile(suggestedName, content) {
      const ext = suggestedName.includes('.') ? suggestedName.slice(suggestedName.lastIndexOf('.') + 1) : 'txt';
      const path = await save({
        defaultPath: suggestedName,
        filters: [{ name: ext === 'md' ? 'Markdown' : '文本文件', extensions: [ext] }],
      });
      if (path === null) return false;
      await writeFile(path, new TextEncoder().encode(content));
      return true;
    },

    async listLinks(docId) {
      const database = await getDb();
      const rows = await database.select<LinkRow[]>(
        `SELECT l.* FROM annotation_links l
         JOIN annotations a ON a.id = l.annotation_id
         WHERE a.doc_id = ?`,
        [docId],
      );
      return rows.map(rowToLink);
    },

    async createLink(input) {
      const database = await getDb();
      const link: AnnotationLink = { id: newId(), ...input };
      await database.execute(
        `INSERT INTO annotation_links (id, annotation_id, label, target_kind, target_doc_id, target_anchor_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [link.id, link.annotationId, link.label, link.targetKind, link.targetDocId, link.targetAnchorJson],
      );
      return link;
    },

    async deleteLink(id) {
      const database = await getDb();
      await database.execute('DELETE FROM annotation_links WHERE id = ?', [id]);
    },

    async listGlyphs(docId) {
      const database = await getDb();
      const rows = await database.select<GlyphRow[]>(
        'SELECT * FROM glyph WHERE doc_id = ? ORDER BY page_no ASC, row_idx ASC, column_idx ASC',
        [docId],
      );
      return rows.map(rowToGlyph).filter((g): g is Glyph => g !== null);
    },

    /** 同步落地：按原 rev 写回，不抬 rev、不记日志（理由见 Platform 接口注释） */
    async importGlyphs(glyphs) {
      const database = await getDb();
      for (const g of glyphs) {
        await database.execute(
          `INSERT INTO glyph
           (id, doc_id, page_no, x, y, w, h, column_idx, row_idx, is_inline_note,
            ocr_text, ocr_conf, text, state, rev, updated_at, device_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             page_no = excluded.page_no,
             x = excluded.x, y = excluded.y, w = excluded.w, h = excluded.h,
             column_idx = excluded.column_idx, row_idx = excluded.row_idx,
             is_inline_note = excluded.is_inline_note,
             ocr_text = excluded.ocr_text, ocr_conf = excluded.ocr_conf,
             text = excluded.text, state = excluded.state,
             rev = excluded.rev, updated_at = excluded.updated_at, device_id = excluded.device_id`,
          [
            g.id, g.docId, g.pageNo, g.x, g.y, g.w, g.h, g.columnIdx, g.rowIdx,
            g.isInlineNote ? 1 : 0, g.ocrText, g.ocrConf, g.text, g.state,
            g.rev, g.updatedAt, g.deviceId,
          ],
        );
      }
    },

    async saveGlyphs(docId, glyphs) {
      const database = await getDb();
      // 先按内容比对抬 rev，再整批替换：补字是人工真值，丢一行比多写一行严重
      const oldRows = await database.select<GlyphRow[]>('SELECT * FROM glyph WHERE doc_id = ?', [docId]);
      const old = oldRows.map(rowToGlyph).filter((g): g is Glyph => g !== null);
      const merged = bumpGlyphRevs(old, glyphs, Date.now());
      await database.execute('DELETE FROM glyph WHERE doc_id = ?', [docId]);
      for (const g of merged) {
        await database.execute(
          `INSERT INTO glyph
           (id, doc_id, page_no, x, y, w, h, column_idx, row_idx, is_inline_note,
            ocr_text, ocr_conf, text, state, rev, updated_at, device_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            g.id, g.docId, g.pageNo, g.x, g.y, g.w, g.h, g.columnIdx, g.rowIdx,
            g.isInlineNote ? 1 : 0, g.ocrText, g.ocrConf, g.text, g.state,
            g.rev, g.updatedAt, g.deviceId,
          ],
        );
      }
      // 只记真正变了的行（bumpGlyphRevs 对没变的返回原对象），
      // 否则每次翻页保存都会把整页字形重推一遍，远端包体积白涨
      const before = new Map(old.map((g) => [g.id, g]));
      for (const g of merged) {
        const prev = before.get(g.id);
        if (prev && prev.rev === g.rev && prev.updatedAt === g.updatedAt) continue;
        await appendChange(database, glyphChange(g));
      }
    },

    async listOverlays(docId) {
      const database = await getDb();
      const rows = await database.select<OverlayRow[]>(
        'SELECT * FROM overlays WHERE doc_id = ? ORDER BY created_at ASC',
        [docId],
      );
      return rows.map(rowToOverlay);
    },

    async createOverlay(input) {
      const database = await getDb();
      const overlay: Overlay = { ...input, id: input.id ?? newId(), createdAt: Date.now() };
      await database.execute(
        `INSERT INTO overlays (id, doc_id, kind, page_index, data_json, file_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [overlay.id, overlay.docId, overlay.kind, overlay.pageIndex, overlay.dataJson, overlay.filePath, overlay.createdAt],
      );
      return overlay;
    },

    async updateOverlayData(id, dataJson) {
      const database = await getDb();
      await database.execute('UPDATE overlays SET data_json = ? WHERE id = ?', [dataJson, id]);
    },

    async deleteOverlay(id) {
      const database = await getDb();
      const rows = await database.select<OverlayRow[]>('SELECT * FROM overlays WHERE id = ? LIMIT 1', [id]);
      await database.execute('DELETE FROM overlays WHERE id = ?', [id]);
      const filePath = rows[0]?.file_path ?? '';
      if (filePath) {
        dropImageCache(filePath);
        // 删记录即删文件；文件已被手工清掉时忽略
        await remove(filePath, { baseDir: BaseDirectory.AppData }).catch(() => undefined);
      }
    },

    async saveOverlayImage(docId, overlayId, bytes, ext) {
      const dir = `${LIBRARY_DIR}/${docId}/overlays`;
      await mkdir(dir, { recursive: true, baseDir: BaseDirectory.AppData });
      const filePath = `${dir}/${overlayId}.${ext}`;
      await writeFile(filePath, bytes, { baseDir: BaseDirectory.AppData });
      return filePath;
    },

    overlayImageUrl(overlay) {
      if (!overlay.filePath) return Promise.resolve(null);
      return cacheImageUrl(
        overlay.filePath,
        () => readFile(overlay.filePath, { baseDir: BaseDirectory.AppData }).catch(() => null),
        imageMimeOf(overlay.filePath),
      );
    },

    async updateOverlayFile(id, filePath) {
      const database = await getDb();
      await database.execute('UPDATE overlays SET file_path = ? WHERE id = ?', [filePath, id]);
    },

    async listLinksToDict(entryId) {
      const database = await getDb();
      const rows = await database.select<{ docId: string; annotationId: string; label: string }[]>(
        `SELECT a.doc_id AS docId, l.annotation_id AS annotationId, l.label AS label
         FROM annotation_links l
         JOIN annotations a ON a.id = l.annotation_id
         WHERE l.target_kind = 'dict' AND l.target_anchor_json LIKE ?`,
        [`%"entryId":"${entryId}"%`],
      );
      return rows;
    },

    async listPendingChanges(limit) {
      const database = await getDb();
      const rows = await database.select<ChangeRowRaw[]>(
        'SELECT * FROM change_log WHERE synced = 0 ORDER BY seq ASC LIMIT ?',
        [Math.max(1, Math.floor(limit))],
      );
      return rows.map(rowToChange).filter((r): r is ChangeRow => r !== null);
    },

    async markChangesSynced(seqs) {
      if (seqs.length === 0) return;
      const database = await getDb();
      // 逐条 UPDATE：seq 是主键，批量拼 IN 只为省几百次往返，这里量级本来就不大
      for (const seq of seqs) {
        await database.execute('UPDATE change_log SET synced = 1 WHERE seq = ? AND synced = 0', [seq]);
      }
    },

    async backfillChanges(records) {
      if (records.length === 0) return 0;
      const database = await getDb();
      let written = 0;
      for (const rec of records) {
        if (await appendChange(database, rec)) written += 1;
      }
      return written;
    },

    async getSyncValue(key) {
      const database = await getDb();
      return readSyncValue(database, key);
    },

    async setSyncValue(key, value) {
      const database = await getDb();
      await writeSyncValue(database, key, value);
    },

    /**
     * WebDAV：Rust 侧只发请求、只回状态码与响应体。
     * 不在这里解析 multistatus —— 解析放 core，可单测、也能在浏览器回退里跑同一份代码。
     */
    webdav(request: WebdavRequest): Promise<WebdavResponse> {
      return invoke<WebdavResponse>('webdav_request', { request });
    },
    secretGet(key) {
      return invoke<string | null>('secret_get', { service: SECRET_SERVICE, key });
    },

    async secretSet(key, value) {
      await invoke('secret_set', { service: SECRET_SERVICE, key, value });
    },

    async secretDelete(key) {
      await invoke('secret_delete', { service: SECRET_SERVICE, key });
    },
  };
}
