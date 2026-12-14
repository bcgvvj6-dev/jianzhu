/**
 * DOCX 相关纯函数：mammoth 输出的 HTML 块处理、目录构建、CFI 文本回退。
 * 只做字符串与数据运算，不碰 DOM / React / platform（core 层铁律）。
 *
 * 设计要点：
 * - mammoth 的 HTML 没有 id，这里按文档顺序补上稳定 id（`h-1` / `p-1`），
 *   目录项与「按选中文字设标题」都靠它定位，重新生成 HTML 时 id 不变。
 * - 目录存 `documents.toc_json`，与 PDF outline 的 `OutlineItem` 语义对齐（index 为节批注的 tocIndex）。
 */
import type { CfiTextAnchor } from './anchor';
import { findInText, normalizeText } from './anchor';

export interface TocEntry {
  /** 扁平序号；节批注的 anchor.tocIndex 即此值 */
  index: number;
  title: string;
  /** 1–6，来自 h1–h6 或正则识别的默认层级 */
  level: number;
  /** 正文中的 HTML 锚点 id（h-3 / p-12） */
  anchorId: string;
}

/** 目录候选：带文档顺序，合成目录时按 order 排序 */
export interface TocSource {
  title: string;
  level: number;
  anchorId: string;
  order: number;
}

export interface DocxBlock {
  anchorId: string;
  /** 去标签后的纯文本 */
  text: string;
  /** 标题块为 1–6，普通段落为 null */
  headingLevel: number | null;
  /** 文档顺序（0 起） */
  order: number;
}

const BLOCK_RE = /<(h[1-6]|p)\b([^>]*)>([\s\S]*?)<\/\1>/gi;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

/** 去标签、解常见实体、折叠空白 */
export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (full, code: string) => {
      const key = code.toLowerCase();
      if (key.startsWith('#x')) {
        const n = Number.parseInt(key.slice(2), 16);
        return Number.isFinite(n) ? String.fromCodePoint(n) : full;
      }
      if (key.startsWith('#')) {
        const n = Number.parseInt(key.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : full;
      }
      return ENTITIES[key] ?? full;
    })
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
}

function idFromAttrs(attrs: string): string | null {
  const m = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function stripIdAttr(attrs: string): string {
  return attrs.replace(/\s*\bid\s*=\s*(?:"[^"]*"|'[^']*')/i, '');
}

export interface AnnotateResult {
  html: string;
  blocks: DocxBlock[];
}

/**
 * 给 h1–h6 与 p 补稳定 id，并按文档顺序收集块。
 * 已有 id 的块保留原 id（mammoth 一般不带 id，但重复调用必须幂等）。
 */
export function annotateDocxHtml(html: string): AnnotateResult {
  const blocks: DocxBlock[] = [];
  let headingNo = 0;
  let paraNo = 0;
  let order = 0;
  const out = html.replace(BLOCK_RE, (_full, tag: string, attrs: string, inner: string) => {
    const level = tag[0]?.toLowerCase() === 'h' ? Number(tag[1]) : null;
    const isHeading = level !== null && Number.isFinite(level);
    const anchorId = idFromAttrs(attrs) ?? (isHeading ? `h-${++headingNo}` : `p-${++paraNo}`);
    const cleanAttrs = stripIdAttr(attrs);
    blocks.push({
      anchorId,
      text: stripHtml(inner),
      headingLevel: isHeading ? level : null,
      order: order++,
    });
    return `<${tag}${cleanAttrs} id="${anchorId}">${inner}</${tag}>`;
  });
  return { html: out, blocks };
}

/** 由块列表抽出标题候选（h1–h6） */
export function headingSources(blocks: readonly DocxBlock[]): TocSource[] {
  return blocks
    .filter((b): b is DocxBlock & { headingLevel: number } => b.headingLevel !== null)
    .map((b) => ({ title: b.text, level: b.headingLevel, anchorId: b.anchorId, order: b.order }));
}

export interface PatternOptions {
  /** 超过此长度的段落不当作标题（默认 30 字） */
  maxLength?: number;
}

const SENTENCE_END = /[。！？；，、]$/;

/**
 * 正则批量识别标题：对普通段落（非 h1–h6）按 pattern 匹配，命中即为 1 级标题。
 * 明显是句子的段落（以句读结尾、过长）直接排除，避免把正文首句误认成标题。
 */
/**
 * 内置标题识别规则（B-025）：默认只覆盖「第X卷/篇/章/节/回」，
 * 方言类标题（「释诂第一」）与数字小标题要靠这几条。
 * 用户改过的正则会记住，下次打开编辑器仍是上次那条。
 */
export const HEADING_PATTERN_PRESETS: readonly { label: string; pattern: string }[] = [
  { label: '第X卷 / 篇 / 章 / 节 / 回', pattern: '^第[一二三四五六七八九十百]+[卷篇章节回]' },
  { label: '释诂第一（末尾序数）', pattern: '^[\\u4e00-\\u9fff]{2,6}第[一二三四五六七八九十]+$' },
  { label: '一、二、三（顿号小标题）', pattern: '^[一二三四五六七八九十]+[、.．]' },
  { label: '（一）（二）', pattern: '^[（(][一二三四五六七八九十]+[）)]' },
  { label: '卷一（无「第」字）', pattern: '^[卷篇][一二三四五六七八九十百]+' },
];

/** 正则是否可编译；空串视为无效（识别时它是「什么都不做」） */
export function isValidPattern(pattern: string): boolean {
  const source = pattern.trim();
  if (source === '') return false;
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

export function detectHeadingsByPattern(
  blocks: readonly DocxBlock[],
  pattern: string,
  options: PatternOptions = {},
): TocSource[] {
  const source = pattern.trim();
  if (source === '') return [];
  let re: RegExp;
  try {
    re = new RegExp(source);
  } catch {
    return [];
  }
  const maxLength = options.maxLength ?? 30;
  const out: TocSource[] = [];
  for (const block of blocks) {
    if (block.headingLevel !== null) continue;
    const text = block.text.trim();
    if (text === '' || text.length > maxLength || SENTENCE_END.test(text)) continue;
    if (!re.test(text)) continue;
    out.push({ title: text, level: 1, anchorId: block.anchorId, order: block.order });
  }
  return out;
}

/** 按文档顺序合成目录：去空标题、去重锚点、序号重排 */
export function composeToc(sources: readonly TocSource[]): TocEntry[] {
  const sorted = [...sources].sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  const out: TocEntry[] = [];
  for (const source of sorted) {
    const title = source.title.trim();
    if (title === '' || seen.has(source.anchorId)) continue;
    seen.add(source.anchorId);
    const level = Math.min(6, Math.max(1, Math.round(source.level) || 1));
    out.push({ index: out.length, title, level, anchorId: source.anchorId });
  }
  return out;
}

export function serializeToc(entries: readonly TocEntry[]): string {
  return JSON.stringify(entries);
}

/** 容错解析目录：非法项逐条丢弃，永不抛错 */
export function parseToc(json: string | null | undefined): TocEntry[] {
  if (!json) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: TocEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const anchorId = typeof obj.anchorId === 'string' ? obj.anchorId : '';
    if (title === '' || anchorId === '') continue;
    const level = typeof obj.level === 'number' && Number.isFinite(obj.level)
      ? Math.min(6, Math.max(1, Math.round(obj.level)))
      : 1;
    out.push({ index: out.length, title, level, anchorId });
  }
  return out;
}

/** 按 tocIndex 取目录项；越界返回 null */
export function tocEntryAt(entries: readonly TocEntry[], index: number): TocEntry | null {
  if (!Number.isFinite(index) || index < 0) return null;
  return entries[Math.floor(index)] ?? null;
}

/** 从目录项反查所在节：最后一个 order ≤ 当前 order 的项（无顺序信息时按 index） */
export function tocIndexAt(entries: readonly TocEntry[], anchorId: string | null): number | null {
  if (!anchorId) return null;
  const at = entries.findIndex((e) => e.anchorId === anchorId);
  return at >= 0 ? entries[at]!.index : null;
}

export interface CfiTextSection {
  index: number;
  /** 该节的纯文本（可含空白，内部会归一化） */
  text: string;
}

export type CfiRelocateResult =
  | { status: 'exact' | 'fuzzy'; index: number; start: number; end: number }
  | { status: 'lost' };

/**
 * CFI 重定位的文本回退：CFI 解析失败（文档重新生成、结构变化）时，
 * 用 prefix + text + suffix 在节文本里模糊匹配，返回**归一化文本**中的字符区间。
 * 调用方负责把归一化偏移映射回 DOM 节点。
 */
export function relocateCfiAnchor(
  anchor: Pick<CfiTextAnchor, 'text' | 'prefix' | 'suffix'>,
  sections: readonly CfiTextSection[],
): CfiRelocateResult {
  const needle = normalizeText(anchor.text);
  if (needle === '' || sections.length === 0) return { status: 'lost' };
  let best: { index: number; start: number; end: number; score: number } | null = null;
  for (const section of sections) {
    const index = { text: normalizeText(section.text), rects: [], breaks: [] };
    const match = findInText(index, anchor);
    if (!match) continue;
    if (!best || match.score > best.score) {
      best = { index: section.index, start: match.start, end: match.end, score: match.score };
    }
    if (best.score >= 2) break;
  }
  if (!best) return { status: 'lost' };
  return { status: best.score >= 2 ? 'exact' : 'fuzzy', index: best.index, start: best.start, end: best.end };
}
