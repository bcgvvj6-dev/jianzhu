/**
 * 数据库迁移：数组下标即版本号（从 1 开始）。
 * 铁律：已发布的迁移永不修改，新需求只追加新的迁移。
 * tauri-plugin-sql 的 execute 按单条语句执行，所以每个迁移拆成语句数组。
 */
export const MIGRATIONS: readonly (readonly string[])[] = [
  [
    `CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      publisher TEXT NOT NULL DEFAULT '',
      isbn TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL CHECK (format IN ('pdf', 'docx')),
      file_path TEXT NOT NULL,
      file_hash TEXT NOT NULL,
      page_count INTEGER NOT NULL DEFAULT 0,
      cover_path TEXT NOT NULL DEFAULT '',
      toc_json TEXT NOT NULL DEFAULT '[]',
      settings_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      last_read_at INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(file_hash)`,
    `CREATE TABLE IF NOT EXISTS annotations (
      id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN ('explain', 'doubt', 'derive')),
      scope TEXT NOT NULL CHECK (scope IN ('text', 'page', 'section', 'book')),
      anchor_json TEXT NOT NULL,
      quote_text TEXT NOT NULL DEFAULT '',
      note_md TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_annotations_doc ON annotations(doc_id, category, scope)`,
    `CREATE TABLE IF NOT EXISTS annotation_links (
      id TEXT PRIMARY KEY,
      annotation_id TEXT NOT NULL REFERENCES annotations(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      target_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      target_anchor_json TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_links_annotation ON annotation_links(annotation_id)`,
    `CREATE TABLE IF NOT EXISTS overlays (
      id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('ink', 'image')),
      page_index INTEGER NOT NULL,
      data_json TEXT NOT NULL,
      file_path TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_overlays_doc ON overlays(doc_id, page_index)`,
  ],
  [
    // 阶段 4：自输词典（字 / 词 / 句式），与文档无关，删书不影响
    `CREATE TABLE IF NOT EXISTS dict_entries (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('char', 'word', 'pattern')),
      term TEXT NOT NULL,
      pinyin TEXT NOT NULL DEFAULT '',
      note_md TEXT NOT NULL DEFAULT '',
      example TEXT NOT NULL DEFAULT '',
      pattern_type TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_dict_kind ON dict_entries(kind)`,
  ],
  [
    // 阶段 4 之后：书架分类。自由文本（空串 = 未分类），不新建表——
    // 分类是「给书贴的标签」，一本书只能属于一个分类，用列比关联表简单得多。
    `ALTER TABLE documents ADD COLUMN category TEXT NOT NULL DEFAULT ''`,
    `CREATE INDEX IF NOT EXISTS idx_documents_category ON documents(category)`,
  ],
  [
    // 链接目标扩到词典（D-051）：加 target_kind，并去掉 target_doc_id 的外键。
    // 词典目标没有对应文档行，外键会让插入直接失败；且「目标消失」本来就由
    // linkIsOrphan 渲染灰态处理，不需要级联删除。SQLite 无法删约束，只能重建表。
    `CREATE TABLE annotation_links_v4 (
      id TEXT PRIMARY KEY,
      annotation_id TEXT NOT NULL REFERENCES annotations(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      target_kind TEXT NOT NULL DEFAULT 'doc' CHECK (target_kind IN ('doc', 'dict')),
      target_doc_id TEXT NOT NULL DEFAULT '',
      target_anchor_json TEXT NOT NULL
    )`,
    `INSERT INTO annotation_links_v4 (id, annotation_id, label, target_kind, target_doc_id, target_anchor_json)
      SELECT id, annotation_id, label, 'doc', target_doc_id, target_anchor_json FROM annotation_links`,
    `DROP TABLE annotation_links`,
    `ALTER TABLE annotation_links_v4 RENAME TO annotation_links`,
    `CREATE INDEX IF NOT EXISTS idx_links_annotation ON annotation_links(annotation_id)`,
  ],
  [
    // 多分类（B-037）：一本书可以既属「经部」又属「待读」。
    // 不换掉 documents.category —— 它是主分类，角标、旧查询、排序都还在用；
    // 关联表只负责「还属于哪些」，写入时把第一个同步回主分类。
    `CREATE TABLE IF NOT EXISTS document_categories (
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      PRIMARY KEY (doc_id, name)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_document_categories_name ON document_categories(name)`,
    // 存量数据回填：迁移 v3 起的单分类搬进关联表，升级后多分类读写即可用
    `INSERT OR IGNORE INTO document_categories (doc_id, name)
      SELECT id, category FROM documents WHERE category <> ''`,
  ],
  [
    // 迁移 v6（P1 数据骨架）：为「人工补字 + 同步」预置表，不动任何旧表。
    //
    // 为什么现在建：补字（P3）要把识别结果落到「字形」而不是「行」，同步（P4）要
    // 按 rev + device_id 做字段级合并。两张表的形状一旦定下来，前端与 Rust 两侧
    // 就都按它写；先建空表不产生行为变化，却能把后面的迁移锁死在这一版形状上。
    //
    // 坐标一律归一化到 0~1（相对页面宽高），与缩放 / 旋转 / 分辨率无关——
    // 这是跨设备同步不烂的前提（方案 §5 设计要点 1）。
    `CREATE TABLE IF NOT EXISTS glyph (
      id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      page_no INTEGER NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      w REAL NOT NULL,
      h REAL NOT NULL,
      column_idx INTEGER,
      row_idx INTEGER,
      is_inline_note INTEGER NOT NULL DEFAULT 0,
      ocr_text TEXT,
      ocr_conf REAL,
      text TEXT,
      state TEXT NOT NULL DEFAULT 'draft'
        CHECK (state IN ('draft', 'confirmed', 'missing', 'uncertain', 'rejected')),
      rev INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      device_id TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE INDEX IF NOT EXISTS idx_glyph_page ON glyph(doc_id, page_no, column_idx, row_idx)`,
    // 页面元信息：页数 / 尺寸 / 旋转 / 缩略图 / 识别状态。
    // 不替换 documents.page_count —— 那个是「总页数」的快照，这里是逐页明细。
    `CREATE TABLE IF NOT EXISTS page_meta (
      doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      page_no INTEGER NOT NULL,
      width REAL NOT NULL DEFAULT 0,
      height REAL NOT NULL DEFAULT 0,
      rotation INTEGER NOT NULL DEFAULT 0,
      thumb_path TEXT NOT NULL DEFAULT '',
      ocr_state TEXT NOT NULL DEFAULT 'none'
        CHECK (ocr_state IN ('none', 'draft', 'reviewed')),
      PRIMARY KEY (doc_id, page_no)
    )`,
    // 增量变更日志：同步只推这里，不扫业务表（P4）
    `CREATE TABLE IF NOT EXISTS change_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      entity TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      rev INTEGER NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      synced INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_change_log_pending ON change_log(synced, seq)`,
    // 同步游标与配置（key-value）
    `CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
  ],
  [
    // 迁移 v7（P4 同步）：change_log 补 doc_id。
    //
    // 为什么非加不可：拉回一条变更要知道它属于哪本书，书不在本机就跳过。
    // 删除记录（op = 'delete'）没有 payload，doc_id 无从推导 —— 早期靠 payload
    // 反推的做法对删除天然失效，所以把归属显式存成一列。旧表只 ALTER、不重建。
    `ALTER TABLE change_log ADD COLUMN doc_id TEXT NOT NULL DEFAULT ''`,
    `CREATE INDEX IF NOT EXISTS idx_change_log_doc ON change_log(doc_id, seq)`,
  ],
];

/** 逐条执行尚未应用的迁移；executor 由平台实现提供（sql 插件或内存模拟） */
export async function applyMigrations(
  currentVersion: number,
  executor: (sql: string) => Promise<void>,
): Promise<number[]> {
  const applied: number[] = [];
  for (let v = currentVersion; v < MIGRATIONS.length; v++) {
    for (const statement of MIGRATIONS[v]!) {
      await executor(statement);
    }
    applied.push(v + 1);
  }
  return applied;
}
