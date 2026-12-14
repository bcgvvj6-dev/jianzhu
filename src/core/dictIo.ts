/**
 * 词典导入 / 导出（B-027）。纯编解码，不做 IO：读盘、写盘与落库都在 UI / platform 层。
 *
 * 两种格式：
 * - JSON：完整保真（含 id 与时间戳），用于备份与迁移；
 * - CSV：人能读、能用表格软件改，用于手工维护。列固定为
 *   `kind,term,pinyin,noteMd,example,patternType`。
 *
 * 导入一律按「种类 + 内容」判重：词典里已有同一个字/词/句式就不再覆盖——
 * 用户自己的释义比文件里的更可信（本地优先）。
 */
import {
  entryFromDraft,
  isDictKind,
  isPatternType,
  parseEntry,
  type DictEntry,
  type DictKind,
  type DictDraft,
} from './dictionary';

export interface ImportOutcome {
  /** 新增的条目 */
  added: DictEntry[];
  /** 因为已存在而跳过的条数 */
  duplicates: number;
  /** 文件里本身就坏掉的行数 */
  invalid: number;
  /** 给人看的错误摘要（最多 5 条） */
  errors: string[];
}

/** 判重键：种类 + 规整后的内容 */
export function entryKey(entry: Pick<DictEntry, 'kind' | 'term'>): string {
  return `${entry.kind}\u0000${entry.term}`;
}

/** 导出 JSON：包一层带版本号的壳，方便以后换格式 */
export function entriesToJson(entries: readonly DictEntry[]): string {
  return JSON.stringify({ format: 'jianzhu-dict', version: 1, entries }, null, 2);
}

const CSV_HEADER = ['kind', 'term', 'pinyin', 'noteMd', 'example', 'patternType'] as const;

/** RFC 4180：含逗号、引号、换行的字段整体加引号，内部引号翻倍 */
function csvField(value: string): string {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

export function entriesToCsv(entries: readonly DictEntry[]): string {
  const lines = [CSV_HEADER.join(',')];
  for (const entry of entries) {
    lines.push(
      [entry.kind, entry.term, entry.pinyin, entry.noteMd, entry.example, entry.patternType ?? '']
        .map(csvField)
        .join(','),
    );
  }
  // 带 BOM，Excel / WPS 打开中文不乱码
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

/** CSV → 二维数组（手写状态机，才顶得住字段内的引号与换行） */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\ufeff/, '');

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // 交给 \n 收尾，单独出现的 \r 也当换行
      if (src[i + 1] !== '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      }
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((c) => c.trim() !== ''));
}

/** 行 → 草稿；种类不合法返回 null（整行丢弃） */
function draftOfRow(cells: readonly string[]): DictDraft | null {
  const [kindRaw = '', term = '', pinyin = '', noteMd = '', example = '', patternRaw = ''] = cells;
  const kind = kindRaw.trim().toLowerCase();
  if (!isDictKind(kind)) return null;
  const patternType = patternRaw.trim();
  return {
    kind,
    term,
    pinyin,
    noteMd: noteMd.replace(/\\n/g, '\n'),
    example: example.replace(/\\n/g, '\n'),
    patternType: kind === 'pattern' ? (isPatternType(patternType) ? patternType : 'other') : null,
  };
}

interface ParseOptions {
  now: number;
  makeId: () => string;
}

/** 把一组草稿转成条目，并顺便校验（`entryFromDraft` 不做校验，这里借 validateDraft 的口径） */
function toEntries(drafts: readonly DictDraft[], options: ParseOptions): {
  entries: DictEntry[];
  invalid: number;
} {
  const entries: DictEntry[] = [];
  let invalid = 0;
  for (const draft of drafts) {
    const entry = entryFromDraft(draft, { id: options.makeId(), now: options.now });
    // 与 validateDraft 同口径：内容空、字字数不对都算坏行
    const count = Array.from(entry.term).length;
    if (
      entry.term === '' ||
      (entry.kind === 'char' && count !== 1) ||
      (entry.kind === 'word' && count < 2) ||
      (entry.kind === 'pattern' && entry.patternType === null)
    ) {
      invalid += 1;
      continue;
    }
    entries.push(entry);
  }
  return { entries, invalid };
}

export function parseEntriesCsv(text: string, options: ParseOptions): { entries: DictEntry[]; invalid: number } {
  const rows = parseCsvRows(text);
  if (rows.length === 0) return { entries: [], invalid: 0 };
  // 有表头就跳过（第一列不是合法种类即视为表头）
  const first = (rows[0]![0] ?? '').trim().toLowerCase();
  const body = isDictKind(first) ? rows : rows.slice(1);
  const drafts: DictDraft[] = [];
  let invalid = 0;
  for (const row of body) {
    const draft = draftOfRow(row);
    if (draft) drafts.push(draft);
    else invalid += 1;
  }
  const result = toEntries(drafts, options);
  return { entries: result.entries, invalid: invalid + result.invalid };
}

export function parseEntriesJson(text: string, options: ParseOptions): { entries: DictEntry[]; invalid: number } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { entries: [], invalid: 1 };
  }
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { entries?: unknown }).entries)
      ? ((raw as { entries: unknown[] }).entries)
      : null;
  if (!list) return { entries: [], invalid: 1 };

  const entries: DictEntry[] = [];
  let invalid = 0;
  for (const item of list) {
    const parsed = parseEntry(item);
    if (!parsed) {
      invalid += 1;
      continue;
    }
    // 换新 id：导入不该跟已有条目抢主键
    entries.push({ ...parsed, id: options.makeId() });
  }
  return { entries, invalid };
}

export type DictFileFormat = 'json' | 'csv';

/** 按扩展名判断格式；认不出就按 JSON 试 */
export function formatOfFileName(name: string): DictFileFormat {
  return /\.csv$/i.test(name) ? 'csv' : 'json';
}

/**
 * 合并到现有条目：按 `entryKey` 判重，已存在的一律跳过。
 * 同一批里重复的行也只保留第一条。
 */
export function mergeEntries(
  existing: readonly DictEntry[],
  incoming: readonly DictEntry[],
  errors: readonly string[] = [],
  invalid = 0,
): ImportOutcome {
  const seen = new Set(existing.map(entryKey));
  const added: DictEntry[] = [];
  let duplicates = 0;
  for (const entry of incoming) {
    const key = entryKey(entry);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    added.push(entry);
  }
  return { added, duplicates, invalid, errors: [...errors].slice(0, 5) };
}

/** 导出文件名：带日期，避免多次导出互相覆盖 */
export function exportFileName(format: DictFileFormat, now: Date): string {
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('');
  return `词典-${stamp}.${format}`;
}

/** 词条种类的中文名，CSV 里给空值兜底用 */
export const KIND_TEXT: Record<DictKind, string> = { char: '字', word: '词', pattern: '句式' };
