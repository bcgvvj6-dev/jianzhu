/**
 * 批注内链接：把笔记里的一段文字指向另一处位置——另一本文档的一页/一节，
 * 或自输词典里的一个词条（D-051）。纯函数，不做 IO；落库在 src/platform/。
 *
 * 铁律：链接目标必须能定位到一处（page / section / pdf / cfi / book / dict）；
 * 目标文档被删、词条不存在时链接变灰失效，但记录本身保留。
 */
import { parseAnchor, parseDictAnchor, parseLinkAnchor, type DictAnchor } from './anchor';

export type LinkTargetKind = 'doc' | 'dict';

export interface AnnotationLink {
  id: string;
  annotationId: string;
  /** 笔记里被设为链接的文字，必须能在 noteMd 中原样找到 */
  label: string;
  /** 目标种类：文档（缺省，兼容旧数据）或词典词条 */
  targetKind: LinkTargetKind;
  /** 目标文档 id；词典目标为空串 */
  targetDocId: string;
  /** 目标位置锚点，序列化后的 JSON */
  targetAnchorJson: string;
}

export interface LinkDraftInput {
  annotationId: string;
  label: string;
  targetKind: LinkTargetKind;
  targetDocId: string;
  targetAnchorJson: string;
}

/** 过长的「链接文字」不实用，也会让笔记排版失控 */
export const MAX_LABEL_LENGTH = 60;

/** 文档目标的允许锚点类型；dict 目标单独走词典分支 */
const TARGET_KINDS: readonly string[] = ['pdf', 'cfi', 'page', 'section', 'book'];

/**
 * 规整链接文字：只去首尾空白与零宽字符，**不折叠中间空白**——
 * 折叠后就无法在笔记原文里原样找到了。
 */
export function normalizeLabel(text: string): string {
  return text.replace(/[\u200b-\u200f\ufeff]/g, '').trim().slice(0, MAX_LABEL_LENGTH);
}

/** 行内标记，与 core/markdown.ts 的 INLINE 保持一致 */
const INLINE_MARKS = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|\[[^\]]+\]\([^)\s]+\))/g;

/**
 * 把笔记 Markdown 还原成「屏幕上看到的样子」：去掉粗体/斜体/链接标记与引用符。
 * 用户在渲染态（非编辑态）框选的文字就是这么来的，与原文必然不等。
 */
function displayText(md: string): string {
  let out = '';
  let last = 0;
  for (const match of md.matchAll(INLINE_MARKS)) {
    const at = match.index ?? 0;
    const token = match[0];
    if (at > last) out += md.slice(last, at);
    if (token.startsWith('**') || token.startsWith('__')) out += token.slice(2, -2);
    else if (token.startsWith('[')) out += token.slice(1, token.indexOf(']('));
    else out += token.slice(1, -1);
    last = at + token.length;
  }
  out += md.slice(last);
  return out
    .split('\n')
    .map((line) => line.replace(/^\s*>\s?/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 把「选中的文字」对齐回笔记内容（D-055）。
 *
 * 两个真实失配来源：编辑中还没保存的草稿（旧 noteMd 里根本没有），
 * 以及渲染态选区（粗体/斜体/引用/分段在 DOM 里已经不含标记、段落之间只隔一个换行）。
 * 先原样找；找不到就按「显示态」折叠空白后再找，返回显示态的那段文字——
 * 这样存进库的 label 至少能在卡片渲染时被 splitTextByLabels 命中。
 * 都不中返回 null（说明选的根本不是这段笔记）。
 */
export function resolveNoteLabel(noteMd: string, raw: string): string | null {
  const label = normalizeLabel(raw);
  if (label === '') return null;
  if (noteMd.includes(label)) return label;
  const needle = label.replace(/\s+/g, ' ');
  const haystack = displayText(noteMd);
  const at = haystack.indexOf(needle);
  if (at >= 0) return haystack.slice(at, at + needle.length);
  // 中文里空白可有可无（「训 诂」vs「训诂」）：去掉空白再比一次
  const squeeze = (s: string) => s.replace(/\s+/g, '');
  const flat = squeeze(haystack);
  if (!flat.includes(squeeze(needle))) return null;
  const sq = squeeze(needle);
  return haystack.includes(sq) ? sq : needle;
}

export interface NotePart {
  text: string;
  /** 命中链接时给出链接 id */
  linkId: string | null;
}

/**
 * 把一段文本按链接文字切段，供笔记渲染时给链接段加下划线。
 * 重叠命中取「先出现者、长者优先」，已消费的字符不再匹配。
 */
export function splitTextByLabels(
  text: string,
  links: readonly { id: string; label: string }[],
): NotePart[] {
  const candidates = links
    .map((l) => ({ id: l.id, label: normalizeLabel(l.label) }))
    .filter((l) => l.label !== '');
  if (text === '') return [];
  if (candidates.length === 0) return [{ text, linkId: null }];

  const hits: { at: number; end: number; id: string }[] = [];
  for (const candidate of candidates) {
    for (let from = text.indexOf(candidate.label); from >= 0; from = text.indexOf(candidate.label, from + 1)) {
      hits.push({ at: from, end: from + candidate.label.length, id: candidate.id });
    }
  }
  hits.sort((a, b) => a.at - b.at || b.end - b.at - (a.end - a.at));

  const parts: NotePart[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.at < cursor) continue;
    if (hit.at > cursor) parts.push({ text: text.slice(cursor, hit.at), linkId: null });
    parts.push({ text: text.slice(hit.at, hit.end), linkId: hit.id });
    cursor = hit.end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), linkId: null });
  return parts;
}

/** 块级切分后的片段：`span` 指回原来的加粗/斜体段，好把样式一起带上 */
export interface BlockSegment {
  span: number;
  text: string;
  linkId: string | null;
}

/**
 * 块级（乃至跨块）切分（B-045）。
 *
 * `splitTextByLabels` 只在单个 span 上匹配，而「链接文字」可能横跨粗体边界
 * （`**训**诂` 里选「训诂」）甚至跨段落（渲染态里段落之间只有一个空格）。
 * 这里把整段笔记摊平成一行（块间补一个空格，与 `displayText` 的折叠规则一致）
 * 后再匹配，然后把命中区间按字符回填到原来的 (块, span)；块间那个空格不属于
 * 任何 span，直接吞掉——它本来就是换行，不该在正文里显出一个空格。
 */
export function splitBlocksByLabels(
  blocks: readonly (readonly { text: string }[])[],
  links: readonly { id: string; label: string }[],
): BlockSegment[][] {
  const owner: ({ block: number; span: number } | null)[] = [];
  let flat = '';
  blocks.forEach((spans, bi) => {
    if (bi > 0) {
      flat += ' ';
      owner.push(null);
    }
    spans.forEach((span, si) => {
      flat += span.text;
      for (let i = 0; i < span.text.length; i += 1) owner.push({ block: bi, span: si });
    });
  });

  const lines: BlockSegment[][] = blocks.map(() => []);
  let cursor = 0;
  for (const part of splitTextByLabels(flat, links)) {
    const start = cursor;
    cursor += part.text.length;
    for (let i = start; i < cursor; i += 1) {
      const at = owner[i];
      if (!at) continue;
      const line = lines[at.block]!;
      const prev = line[line.length - 1];
      const ch = part.text[i - start]!;
      if (prev && prev.span === at.span && prev.linkId === part.linkId) prev.text += ch;
      else line.push({ span: at.span, text: ch, linkId: part.linkId });
    }
  }
  return lines;
}

export interface LinkValidation {
  ok: boolean;
  /** 不通过时给用户看的原因 */
  reason: string | null;
}

export interface LinkContext {
  /** 该批注的笔记原文 */
  noteMd: string;
  /** 书架上现存文档 id */
  existingDocIds: ReadonlySet<string>;
  /** 词典现存条目 id（词典目标才用） */
  existingDictIds: ReadonlySet<string>;
}

/** 保存前校验：文字必须来自笔记，目标还在，目标锚点可解析 */
export function validateLinkDraft(draft: LinkDraftInput, context: LinkContext): LinkValidation {
  const label = normalizeLabel(draft.label);
  if (label === '') return { ok: false, reason: '请先选中要设为链接的文字' };
  if (resolveNoteLabel(context.noteMd, label) === null) return { ok: false, reason: '笔记里找不到这段文字' };

  if (draft.targetKind === 'dict') {
    const anchor: DictAnchor | null = parseDictAnchor(draft.targetAnchorJson);
    if (!anchor) return { ok: false, reason: '目标词条无效' };
    if (!context.existingDictIds.has(anchor.entryId)) return { ok: false, reason: '目标词条已不存在' };
    return { ok: true, reason: null };
  }

  if (!context.existingDocIds.has(draft.targetDocId)) return { ok: false, reason: '目标文档不存在' };
  const anchor = parseAnchor(draft.targetAnchorJson);
  if (!anchor || !TARGET_KINDS.includes(anchor.kind)) return { ok: false, reason: '目标位置无效' };
  return { ok: true, reason: null };
}

/** 失效判定需要的现存目标集合 */
export interface LinkTargets {
  docIds: ReadonlySet<string>;
  dictIds: ReadonlySet<string>;
}

/** 词典链接指向的词条 id；不是词典链接或锚点损坏返回 null */
export function dictEntryIdOf(link: AnnotationLink): string | null {
  if (link.targetKind !== 'dict') return null;
  const anchor = parseLinkAnchor(link.targetAnchorJson);
  return anchor?.kind === 'dict' ? anchor.entryId : null;
}

/** 目标不存在时链接失效：渲染为灰色不可点，记录保留 */
export function linkIsOrphan(link: AnnotationLink, targets: LinkTargets): boolean {
  if (link.targetKind === 'dict') {
    const entryId = dictEntryIdOf(link);
    return entryId === null || !targets.dictIds.has(entryId);
  }
  return !targets.docIds.has(link.targetDocId);
}

/** 按批注分组，供侧栏一次取出 */
export function groupLinksByAnnotation(links: readonly AnnotationLink[]): Map<string, AnnotationLink[]> {
  const map = new Map<string, AnnotationLink[]>();
  for (const link of links) {
    const list = map.get(link.annotationId);
    if (list) list.push(link);
    else map.set(link.annotationId, [link]);
  }
  return map;
}

/** 从目标锚点推断跳转页码；section / book / cfi 需要目录或渲染器，交给调用方解析 */
export function anchorPage(json: string): number | null {
  const anchor = parseAnchor(json);
  if (!anchor) return null;
  if (anchor.kind === 'pdf' || anchor.kind === 'page') return anchor.page;
  return null;
}

/** 目标锚点是不是「文本级」（能定位到一段文字，而不只是第几页） */
export function isTextTarget(json: string): boolean {
  const anchor = parseAnchor(json);
  return anchor?.kind === 'pdf' || anchor?.kind === 'cfi';
}

/** 节级目标的目录序号；不是节级返回 null（B-018） */
export function sectionIndexOf(json: string): number | null {
  const anchor = parseAnchor(json);
  return anchor?.kind === 'section' ? anchor.tocIndex : null;
}

/** 文本级目标的 CFI；不是 CFI 返回 null（DOCX 目标跳转用） */
export function cfiOf(json: string): string | null {
  const anchor = parseAnchor(json);
  return anchor?.kind === 'cfi' ? anchor.cfi : null;
}

/**
 * 目标种类的中文短标签，供侧栏与时序提示复用。
 * 与 `anchorPage` 一样只做解析，不做跳转。
 */
export function describeLinkTarget(json: string, dictTerm?: string): string {
  const anchor = parseAnchor(json);
  if (!anchor) return '未知位置';
  switch (anchor.kind) {
    case 'pdf':
    case 'page':
      return `第 ${anchor.page} 页`;
    case 'section':
      return '某节';
    case 'cfi':
      return '正文一处';
    case 'book':
      return '全书';
    default:
      return dictTerm ? `词条「${dictTerm}」` : '词条';
  }
}

