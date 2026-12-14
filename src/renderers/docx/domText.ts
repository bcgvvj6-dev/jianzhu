/**
 * 渲染层 DOM 文本工具：把「归一化文本偏移」与 DOM Range 互相映射。
 * 只用于 DOCX（foliate 的 iframe 文档），PDF 有自己的文本项几何，不走这里。
 *
 * 归一化规则与 core/anchor.ts 的 normalizeText 一致：去掉所有空白与全角空格，
 * 因此 core 里算出的偏移可以直接落到 DOM 上。
 */

export interface TextPosition {
  node: Text;
  offset: number;
}

export interface NormalizedTextMap {
  /** 去掉空白后的全文 */
  text: string;
  /** 每个字符在 DOM 中的位置，与 text 一一对应 */
  positions: TextPosition[];
  /** 每个文本节点首个有效字符在 text 中的下标（用于快速定位 DOM 点） */
  starts: Map<Text, number>;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT']);

/**
 * 注意：本文件的节点来自 foliate 的 iframe，属于**另一个 realm**，
 * 用主窗口的 `instanceof Text/Element` 判断会恒为 false，必须按 nodeType 判。
 */
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** 遍历文档正文，建立「归一化字符 → DOM 位置」映射 */
export function buildNormalizedTextMap(doc: Document): NormalizedTextMap {
  const root = doc.body;
  const positions: TextPosition[] = [];
  const chars: string[] = [];
  const starts = new Map<Text, number>();
  if (!root) return { text: '', positions, starts };
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    const parent = textNode.parentElement;
    if (parent && SKIP_TAGS.has(parent.tagName)) continue;
    const value = textNode.data;
    for (let i = 0; i < value.length; i++) {
      const ch = value[i]!;
      if (/[\s\u3000]/.test(ch)) continue;
      if (!starts.has(textNode)) starts.set(textNode, positions.length);
      chars.push(ch);
      positions.push({ node: textNode, offset: i });
    }
  }
  return { text: chars.join(''), positions, starts };
}

/** DOM 点 → 归一化文本下标；节点不在映射内时返回 null */
export function offsetOfPoint(map: NormalizedTextMap, node: Node, offset: number): number | null {
  if (!node || node.nodeType !== TEXT_NODE) return null;
  const text = node as Text;
  const start = map.starts.get(text);
  if (start === undefined) return null;
  const data = text.data;
  let count = 0;
  for (let i = 0; i < Math.min(offset, data.length); i++) {
    if (!/[\s\u3000]/.test(data[i]!)) count += 1;
  }
  return start + count;
}

/** 由归一化偏移还原 Range；越界或空区间返回 null */
export function rangeFromOffsets(doc: Document, map: NormalizedTextMap, start: number, end: number): Range | null {
  const s = Math.max(0, Math.min(start, map.positions.length - 1));
  const e = Math.max(s + 1, Math.min(end, map.positions.length));
  if (map.positions.length === 0) return null;
  const head = map.positions[s];
  const tail = map.positions[e - 1];
  if (!head || !tail) return null;
  const range = doc.createRange();
  try {
    range.setStart(head.node, head.offset);
    range.setEnd(tail.node, tail.offset + 1);
  } catch {
    return null;
  }
  return range;
}

const BLOCK_SELECTOR = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,td,th,div';

/** 取节点所在的块级元素（用于定位段落 id 与上下文截取） */
export function blockOf(node: Node | null): HTMLElement | null {
  let el: Element | null = node && node.nodeType === ELEMENT_NODE
    ? (node as Element)
    : (node?.parentElement ?? null);
  while (el) {
    if (el.matches(BLOCK_SELECTOR)) return el as HTMLElement;
    el = el.parentElement;
  }
  return null;
}

/** 选区在块内的前缀/后缀（按归一化前的原文截取，供 CFI 回退匹配） */
export function contextAroundRange(range: Range, limit: number): { prefix: string; suffix: string } {
  const doc = range.startContainer.ownerDocument;
  if (!doc) return { prefix: '', suffix: '' };
  const block = blockOf(range.startContainer);
  if (!block) return { prefix: '', suffix: '' };
  const before = doc.createRange();
  before.selectNodeContents(block);
  try {
    before.setEnd(range.startContainer, range.startOffset);
  } catch {
    return { prefix: '', suffix: '' };
  }
  const after = doc.createRange();
  after.selectNodeContents(block);
  try {
    after.setStart(range.endContainer, range.endOffset);
  } catch {
    return { prefix: '', suffix: '' };
  }
  return {
    prefix: before.toString().replace(/[\s\u3000]+/g, ' ').trim().slice(-limit),
    suffix: after.toString().replace(/[\s\u3000]+/g, ' ').trim().slice(0, limit),
  };
}

/** 元素级偏移（三击/整段选中）会让 CFI 退化成点，这里收敛到文本节点 */
export function textRangeOf(range: Range): Range {
  const doc = range.startContainer.ownerDocument;
  if (!doc) return range;
  const start = textPoint(range.startContainer, range.startOffset, false);
  const end = textPoint(range.endContainer, range.endOffset, true);
  if (!start || !end) return range;
  const next = doc.createRange();
  try {
    next.setStart(start.node, start.offset);
    next.setEnd(end.node, end.offset);
  } catch {
    return range;
  }
  return next;
}

function textPoint(node: Node, offset: number, toEnd: boolean): { node: Text; offset: number } | null {
  if (node.nodeType === TEXT_NODE) {
    const text = node as Text;
    return { node: text, offset: Math.max(0, Math.min(offset, text.data.length)) };
  }
  if (node.nodeType !== ELEMENT_NODE) return null;
  const children = node.childNodes;
  if (children.length === 0) return null;
  // 元素偏移是「第几个子节点之前」：起点取其后的子节点，终点取其前面的子节点
  const index = toEnd ? offset - 1 : offset;
  const child = children[Math.max(0, Math.min(index, children.length - 1))];
  if (!child) return null;
  return descendToText(child, toEnd);
}

function descendToText(node: Node, toEnd: boolean): { node: Text; offset: number } | null {
  if (node.nodeType === TEXT_NODE) {
    const text = node as Text;
    return { node: text, offset: toEnd ? text.data.length : 0 };
  }
  const children = node.childNodes;
  if (children.length === 0) return null;
  const order = toEnd ? Array.from(children).reverse() : Array.from(children);
  for (const child of order) {
    const found = descendToText(child, toEnd);
    if (found) return found;
  }
  return null;
}
