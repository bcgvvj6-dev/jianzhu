/**
 * 自输词典（字 / 词 / 句式）的纯逻辑：校验、拼音首字母归组、排序、检索。
 *
 * 排序规则（产品规格）：
 * - 字、词：按拼音首字母 A–Z 分组，组内按拼音（无拼音则按字词本身）比较；
 * - 句式：按类型分组，顺序为 判断句 → 疑问句 → 特殊固定句式 → 其他，组内按文本比较。
 *
 * 拼音首字母的来源：优先用用户填的拼音；没填就用首字与「26 个首字母边界字」做
 * 拼音排序比较推出。中文拼音排序依赖 ICU 的 zh collation（Chromium 与 Node 都带），
 * 拿不到时退回 `#` 组，不抛错。
 */

export type DictKind = 'char' | 'word' | 'pattern';

export const DICT_KINDS: readonly { value: DictKind; label: string }[] = [
  { value: 'char', label: '字' },
  { value: 'word', label: '词' },
  { value: 'pattern', label: '句式' },
];

export type PatternType = 'judge' | 'question' | 'fixed' | 'other';

/** 句式分组顺序即数组顺序 */
export const PATTERN_TYPES: readonly { value: PatternType; label: string }[] = [
  { value: 'judge', label: '判断句' },
  { value: 'question', label: '疑问句' },
  { value: 'fixed', label: '特殊固定句式' },
  { value: 'other', label: '其他' },
];

export interface DictEntry {
  id: string;
  kind: DictKind;
  /** 字 / 词 / 句式文本 */
  term: string;
  /** 拼音（可空；句式忽略） */
  pinyin: string;
  /** 释义或说明 */
  noteMd: string;
  /** 例句 / 出处 */
  example: string;
  /** 仅句式使用 */
  patternType: PatternType | null;
  createdAt: number;
  updatedAt: number;
}

export interface DictDraft {
  kind: DictKind;
  term: string;
  pinyin: string;
  noteMd: string;
  example: string;
  patternType: PatternType | null;
}

export function emptyDraft(kind: DictKind = 'char'): DictDraft {
  return { kind, term: '', pinyin: '', noteMd: '', example: '', patternType: kind === 'pattern' ? 'judge' : null };
}

export function isDictKind(value: unknown): value is DictKind {
  return value === 'char' || value === 'word' || value === 'pattern';
}

export function isPatternType(value: unknown): value is PatternType {
  return value === 'judge' || value === 'question' || value === 'fixed' || value === 'other';
}

/** 文本规整：去首尾空白，内部连续空白压成一个空格（句式里常有省略号，保留原字符） */
export function normalizeTerm(text: string): string {
  return text.replace(/[\s\u3000]+/g, ' ').trim();
}

/** 释义保留换行，只去首尾空白 */
export function normalizeNote(text: string): string {
  return text.replace(/[ \t\u3000]+$/gm, '').trim();
}

/** 去声调与空格，只留字母（拼音排序用）；非字母返回空串 */
export function normalizePinyin(text: string): string {
  const stripped = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  return stripped;
}

/** 校验草稿；返回错误文案，通过返回 null */
export function validateDraft(draft: DictDraft): string | null {
  const term = normalizeTerm(draft.term);
  if (term === '') return '请填写内容';
  if (draft.kind === 'char' && Array.from(term).length !== 1) return '「字」只能填一个字';
  if (draft.kind === 'word' && Array.from(term).length < 2) return '「词」至少两个字';
  if (draft.kind === 'pattern' && !isPatternType(draft.patternType)) return '请选择句式类型';
  if (draft.pinyin !== '' && normalizePinyin(draft.pinyin) === '') return '拼音只能填字母';
  return null;
}

/** 26 个首字母的代表字（该字母拼音段的最小字），用于反推首字母 */
const INITIAL_BOUNDARIES: readonly (readonly [string, string])[] = [
  ['a', '阿'], ['b', '八'], ['c', '擦'], ['d', '搭'], ['e', '蛾'], ['f', '发'], ['g', '旮'],
  ['h', '哈'], ['j', '击'], ['k', '喀'], ['l', '垃'], ['m', '妈'], ['n', '拿'], ['o', '哦'],
  ['p', '趴'], ['q', '七'], ['r', '然'], ['s', '撒'], ['t', '塌'], ['w', '挖'], ['x', '夕'],
  ['y', '压'], ['z', '匝'],
];

let collator: Intl.Collator | null = null;
function pinyinCollator(): Intl.Collator {
  if (!collator) {
    try {
      collator = new Intl.Collator('zh-Hans-u-co-pinyin');
    } catch {
      collator = new Intl.Collator();
    }
  }
  return collator;
}

/** 取首字的拼音首字母；推不出来返回 '#' */
export function initialOfChar(ch: string): string {
  if (ch === '') return '#';
  if (/^[a-z]$/i.test(ch)) return ch.toUpperCase();
  if (!/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) return '#';
  const compare = pinyinCollator().compare;
  for (let i = INITIAL_BOUNDARIES.length - 1; i >= 0; i -= 1) {
    const [letter, boundary] = INITIAL_BOUNDARIES[i]!;
    if (compare(ch, boundary) >= 0) return letter.toUpperCase();
  }
  return '#';
}

/** 条目归属的首字母：优先用户填的拼音，否则按首字推 */
export function initialOf(entry: Pick<DictEntry, 'term' | 'pinyin'>): string {
  const pinyin = normalizePinyin(entry.pinyin);
  if (pinyin !== '') return pinyin[0]!.toUpperCase();
  return initialOfChar(Array.from(normalizeTerm(entry.term))[0] ?? '');
}

/** 组内比较用的键：拼音优先，其次文本 */
function sortKeyOf(entry: DictEntry): string {
  const pinyin = normalizePinyin(entry.pinyin);
  return pinyin !== '' ? pinyin : normalizeTerm(entry.term);
}

function compareEntries(a: DictEntry, b: DictEntry): number {
  const compare = pinyinCollator().compare;
  return compare(sortKeyOf(a), sortKeyOf(b)) || compare(a.term, b.term);
}

export interface DictGroup {
  /** 分组键：字/词为首字母，句式为类型 */
  key: string;
  label: string;
  entries: DictEntry[];
}

const LETTER_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/** 首字母解析器：默认用内置启发式，UI 层可换成 pinyin-pro 的准确结果 */
export type InitialResolver = (entry: Pick<DictEntry, 'term' | 'pinyin'>) => string;

/** 分组并排序：字/词按 A–Z 再 `#`，句式按类型顺序 */
export function groupEntries(
  entries: readonly DictEntry[],
  kind: DictKind,
  resolveInitial: InitialResolver = initialOf,
): DictGroup[] {
  const scoped = entries.filter((e) => e.kind === kind);
  if (kind === 'pattern') {
    return PATTERN_TYPES.map(({ value, label }) => ({
      key: value,
      label,
      entries: scoped.filter((e) => e.patternType === value).sort(compareEntries),
    })).filter((group) => group.entries.length > 0);
  }
  const buckets = new Map<string, DictEntry[]>();
  for (const entry of scoped) {
    const initial = resolveInitial(entry);
    const list = buckets.get(initial);
    if (list) list.push(entry);
    else buckets.set(initial, [entry]);
  }
  const order = [...LETTER_ORDER, '#'];
  return order
    .filter((letter) => buckets.has(letter))
    .map((letter) => ({ key: letter, label: letter, entries: buckets.get(letter)!.sort(compareEntries) }));
}

/** 检索：命中内容 / 拼音 / 释义 / 例句（忽略大小写与空白） */
export function filterEntries(entries: readonly DictEntry[], query: string): DictEntry[] {
  const keyword = normalizeTerm(query).toLowerCase();
  if (keyword === '') return [...entries];
  return entries.filter((entry) => {
    const haystack = [entry.term, entry.pinyin, entry.noteMd, entry.example].join('\n').toLowerCase();
    return haystack.includes(keyword);
  });
}

/** 从存储行还原条目（容错：非法类型退回默认值，绝不抛错） */
export function parseEntry(raw: unknown): DictEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== 'string' || row.id === '') return null;
  if (!isDictKind(row.kind)) return null;
  const term = normalizeTerm(typeof row.term === 'string' ? row.term : '');
  if (term === '') return null;
  const createdAt = typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) ? row.createdAt : 0;
  const updatedAt = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : createdAt;
  return {
    id: row.id,
    kind: row.kind,
    term,
    pinyin: normalizePinyin(typeof row.pinyin === 'string' ? row.pinyin : ''),
    noteMd: normalizeNote(typeof row.noteMd === 'string' ? row.noteMd : ''),
    example: normalizeNote(typeof row.example === 'string' ? row.example : ''),
    patternType: row.kind === 'pattern' && isPatternType(row.patternType) ? row.patternType : null,
    createdAt,
    updatedAt,
  };
}

/** 由草稿生成条目（保留 id 与创建时间用于编辑） */
export function entryFromDraft(
  draft: DictDraft,
  options: { id: string; createdAt?: number; now: number },
): DictEntry {
  return {
    id: options.id,
    kind: draft.kind,
    term: normalizeTerm(draft.term),
    pinyin: draft.kind === 'pattern' ? '' : normalizePinyin(draft.pinyin),
    noteMd: normalizeNote(draft.noteMd),
    example: normalizeNote(draft.example),
    patternType: draft.kind === 'pattern' ? draft.patternType : null,
    createdAt: options.createdAt ?? options.now,
    updatedAt: options.now,
  };
}

/** 草稿 → 条目，供编辑器回填 */
export function draftOf(entry: DictEntry): DictDraft {
  return {
    kind: entry.kind,
    term: entry.term,
    pinyin: entry.pinyin,
    noteMd: entry.noteMd,
    example: entry.example,
    patternType: entry.patternType,
  };
}
