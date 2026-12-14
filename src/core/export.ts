/**
 * 导出：把「读过的东西」变成能带走的文件。
 *
 * 两条出口，对应两种成果：
 * 1. **批注 Markdown**——三类批注 + 引文 + 笔记 + 链接去向，按页序排，可直接进 Obsidian / 笔记软件；
 * 2. **录文 TXT**——每页的文字层（原生文字层或识别并校对后的文本），按页分段。
 *
 * 边界（重要）：
 * - 录文取的是**文字层**：原生文字层、识别并校对后的文本，以及手工补的字
 *   （补的正是同一份 `TextItemLike[]`，D-090）。不含手绘与图片批注——
 *   那两样是画在纸上的，不是字。文件头里写明这一点，不假装是「原书全文」。
 * - 批注里的链接只导出「人话描述」（第 12 页 / 某书第 3 节），不导出内部锚点 JSON——
 *   导出物是给人读的，不是给本程序回读的。
 *
 * 本模块是纯函数：不碰 DOM、不碰文件系统，时间由调用方传入（便于测试）。
 */

import type { Annotation, Category } from './annotations';
import type { AnnotationScope } from './anchor';

export interface ExportBookMeta {
  title: string;
  author?: string;
}

export interface ExportLinkLine {
  label: string;
  /** 已经是人话：如「《说文解字》第 3 页」「词典：說」 */
  target: string;
}

export interface ExportAnnotation {
  category: Category;
  scope: AnnotationScope;
  /** 位置描述：第 12 页 / 第 2 节 / 全书 */
  where: string;
  /** 排序用：页码 / 节序号；全书为 0 */
  order: number;
  quote: string;
  note: string;
  links: ExportLinkLine[];
  createdAt: number;
}

export const CATEGORY_TITLES: Record<Category, string> = {
  explain: '解释',
  doubt: '疑难',
  derive: '衍生',
};

export const SCOPE_TITLES: Record<AnnotationScope, string> = {
  text: '字词句',
  page: '页',
  section: '节',
  book: '全书',
};

/** 类别顺序固定：解释 → 疑难 → 衍生（与侧栏一致） */
const CATEGORY_ORDER: readonly Category[] = ['explain', 'doubt', 'derive'];

function parseAnchor(anchorJson: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(anchorJson);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function intOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

/**
 * 锚点 → 位置描述 + 排序键。
 * 五种锚点（D-013 / D-048 / D-051）：pdf 有页、cfi 无页、page 有页、section 有节序号、book 全书。
 */
export function annotationWhere(anchorJson: string): { where: string; order: number } {
  const anchor = parseAnchor(anchorJson);
  if (!anchor) return { where: '位置未知', order: Number.MAX_SAFE_INTEGER };

  const kind = typeof anchor.kind === 'string' ? anchor.kind : '';
  if (kind === 'book') return { where: '全书', order: 0 };
  if (kind === 'section') {
    const index = intOf(anchor.tocIndex);
    return index === null ? { where: '某节', order: Number.MAX_SAFE_INTEGER } : { where: `第 ${index + 1} 节`, order: index + 1 };
  }
  if (kind === 'page' || kind === 'pdf') {
    const page = intOf(anchor.page);
    return page === null ? { where: '某页', order: Number.MAX_SAFE_INTEGER } : { where: `第 ${page} 页`, order: page };
  }
  if (kind === 'cfi') return { where: '正文', order: Number.MAX_SAFE_INTEGER - 1 };
  return { where: '位置未知', order: Number.MAX_SAFE_INTEGER };
}

/** 一条批注 → 导出行（links 由调用方按 id 分组后传入，target 已翻成人话） */
export function toExportAnnotation(annotation: Annotation, links: readonly ExportLinkLine[] = []): ExportAnnotation {
  const { where, order } = annotationWhere(annotation.anchorJson);
  return {
    category: annotation.category,
    scope: annotation.scope,
    where,
    order,
    quote: annotation.quoteText.trim(),
    note: annotation.noteMd.trim(),
    links: [...links],
    createdAt: annotation.createdAt,
  };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时间戳：`2026-12-07 19:40`，导出物里给人看，不用 ISO 的 Z 后缀 */
export function formatStamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 多行引文逐行加 `> `，空行保留成 `>` */
function quoteBlock(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
    .join('\n');
}

/**
 * 批注 → Markdown。
 *
 * 结构：书名 / 元信息 → 每个类别一节 → 每条批注按页序排列。
 * 空批注（既无引文也无笔记）跳过：它们在侧栏里本来也没有内容可显示。
 */
export function annotationsToMarkdown(
  book: ExportBookMeta,
  items: readonly ExportAnnotation[],
  now: Date = new Date(),
): string {
  const usable = items.filter((item) => item.quote !== '' || item.note !== '');
  const lines: string[] = [`# ${book.title || '未命名'}`, ''];

  if (book.author && book.author.trim() !== '') lines.push(`- 作者：${book.author.trim()}`);
  lines.push(`- 导出时间：${formatStamp(now)}`);
  lines.push(`- 批注：${usable.length} 条`);
  lines.push('');

  if (usable.length === 0) {
    lines.push('_这本书还没有批注。_', '');
    return lines.join('\n');
  }

  for (const category of CATEGORY_ORDER) {
    const group = usable
      .filter((item) => item.category === category)
      .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
    if (group.length === 0) continue;

    lines.push(`## ${CATEGORY_TITLES[category]}（${group.length}）`, '');
    for (const item of group) {
      lines.push(`### ${item.where} · ${SCOPE_TITLES[item.scope]}`);
      if (item.quote !== '') lines.push('', quoteBlock(item.quote));
      if (item.note !== '') lines.push('', item.note);
      if (item.links.length > 0) {
        lines.push('');
        for (const link of item.links) lines.push(`- 链接：${link.label} → ${link.target}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

export interface TranscriptPage {
  page: number;
  text: string;
}

/**
 * 录文 → TXT。空页跳过（扫描件没识别的页在导出物里是噪声），
 * 一页都没有时给一句说明而不是交一个空文件。
 */
export function transcriptToTxt(
  book: ExportBookMeta,
  pages: readonly TranscriptPage[],
  now: Date = new Date(),
): string {
  const usable = pages
    .filter((page) => page.text.trim() !== '')
    .slice()
    .sort((a, b) => a.page - b.page);

  const head = [
    book.title || '未命名',
    book.author && book.author.trim() !== '' ? `作者：${book.author.trim()}` : '',
    `录文导出于 ${formatStamp(now)}`,
    '说明：本文件取自文字层（原生文字层 / 识别并校对后的文本，含手工补字），不含手绘与图片批注。',
    '',
  ].filter((line) => line !== '');

  if (usable.length === 0) {
    return [...head, '（这本书还没有可导出的录文。）', ''].join('\n');
  }

  const body: string[] = [];
  for (const page of usable) {
    body.push(`第 ${page.page} 页`, '', page.text.trim(), '');
  }
  return [...head, '', ...body].join('\n');
}

/**
 * 文件名：去掉 Windows / Android 都不认的字符，压掉连续空白，留 80 字上限。
 * 不在这里加扩展名——调用方按格式拼，避免出现 `书.md.txt`。
 */
export function exportFileName(title: string, ext: string): string {
  // 逐字判断而不是用正则：[...] 才能正确切分代理对（书名里的生僻字、emoji），
  // 顺带避开 no-control-regex——控制字符按码位判就够了，不必写进正则
  const base = [...(title || '未命名')]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const suffix = ext.startsWith('.') ? ext : `.${ext}`;
  return `${base || '未命名'}${suffix}`;
}
