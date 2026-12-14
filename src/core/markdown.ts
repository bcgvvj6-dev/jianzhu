/**
 * 批注卡片使用的 Markdown 子集：粗体、斜体、引用、链接。
 * 只做解析（纯函数），渲染由 React 完成；不引入 markdown 库，避免 XSS 面扩大。
 */

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** 链接地址；仅允许 http/https/mailto 与站内锚点，其余按纯文本处理 */
  href?: string;
}

export type Block =
  | { type: 'paragraph'; spans: Span[] }
  | { type: 'quote'; spans: Span[] };

const SAFE_HREF = /^(https?:\/\/|mailto:|\/)/i;

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|\[[^\]]+\]\([^)\s]+\))/g;

function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) spans.push({ text: text.slice(last, at) });
    if (token.startsWith('**') || token.startsWith('__')) {
      spans.push({ text: token.slice(2, -2), bold: true });
    } else if (token.startsWith('[')) {
      const close = token.indexOf('](');
      const label = token.slice(1, close);
      const href = token.slice(close + 2, -1);
      spans.push(SAFE_HREF.test(href) ? { text: label, href } : { text: label });
    } else {
      spans.push({ text: token.slice(1, -1), italic: true });
    }
    last = at + token.length;
  }
  if (last < text.length) spans.push({ text: text.slice(last) });
  return spans.filter((s) => s.text !== '');
}

/** 逐行解析：以 > 开头为引用块，其余按段落；空行只分隔块 */
export function parseNoteMarkdown(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  let buffer: { type: 'paragraph' | 'quote'; lines: string[] } | null = null;

  const flush = () => {
    if (!buffer) return;
    const joined = buffer.lines.join('\n').trim();
    if (joined !== '') {
      const spans = parseInline(joined);
      if (spans.length > 0) blocks.push({ type: buffer.type, spans });
    }
    buffer = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') {
      flush();
      continue;
    }
    const isQuote = trimmed.startsWith('>');
    const content = isQuote ? trimmed.replace(/^>\s?/, '') : line;
    const type = isQuote ? 'quote' : 'paragraph';
    if (!buffer || buffer.type !== type) {
      flush();
      buffer = { type, lines: [] };
    }
    buffer.lines.push(content);
  }
  flush();
  return blocks;
}

/** 纯文本摘要，用于侧栏折叠态与搜索 */
export function plainText(md: string, limit = 80): string {
  const text = parseNoteMarkdown(md)
    .map((b) => b.spans.map((s) => s.text).join(''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
