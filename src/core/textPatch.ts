/**
 * 文本层补录（D-090）：给「识别不出来」的页手工补字，或把「认错了」的图案文字删掉。
 *
 * 为什么是「补丁」而不是「另存一层」：选字、锚点、检索、重定位全都吃
 * `TextItemLike[]`（归一化页坐标）。补丁只做两件事——往这份数组里插几项、
 * 从中删几项——于是补上去的字与原生文字层、OCR 结果走完全相同的路径，
 * 不需要第二套选区、第二套锚点。
 *
 * 铁律不变：只改派生的文字层，不动 PDF 源文件一个字节。
 */
import type { TextItemLike } from './selection';

/** 手工补上去的一块字（PDF 点空间，原点左上） */
export interface TextPatchBox {
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  text: string;
}

/** 一页的补丁：加了哪些、删了哪些 */
export interface PageTextPatch {
  added: TextPatchBox[];
  /** 被删掉的原有文本项的键，见 itemKey */
  removed: string[];
}

export const EMPTY_PATCH: PageTextPatch = { added: [], removed: [] };

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * 文本项的稳定键：用几何 + 原文定位。
 *
 * 不用下标：删掉一项之后下标全变，第二次打开就会删错行。
 * 也不只用量化几何：同一处叠着两行（如注音与正文）时几何会撞在一起。
 *
 * **键只对「同一份文字层」稳定**（P2-5）：几何是 PDF 点空间的绝对值，
 * 重做识别之后同一处的框会漂几个 pt，精确比对就再也对不上——
 * 用户删掉的误认字会静默复活，而且没有任何提示。所以匹配走 `matchItemKey`。
 */
export function itemKey(item: Pick<TextItemLike, 'str' | 'x0' | 'y0' | 'x1'>): string {
  return `${round1(item.x0)}|${round1(item.y0)}|${round1(item.x1)}|${item.str}`;
}

/**
 * `itemKey` 的逆：形如 `12.3|45.6|78.9|原文`。只切前三个 `|`——
 * 前三段是 round1 过的几何，剩下的**全部**是原文，原文里含 `|` 也不会被切错。
 */
export function parseItemKey(key: string): { x0: number; y0: number; x1: number; y1: number; str: string } | null {
  const a = key.indexOf('|');
  if (a <= 0) return null;
  const b = key.indexOf('|', a + 1);
  if (b <= a + 1) return null;
  const c = key.indexOf('|', b + 1);
  if (c <= b + 1) return null;
  const nums = [key.slice(0, a), key.slice(a + 1, b), key.slice(b + 1, c)].map(Number);
  if (!nums.every(Number.isFinite)) return null;
  return { x0: nums[0]!, y0: nums[1]!, x1: nums[2]!, y1: nums[1]!, str: key.slice(c + 1) };
}

/** 重做识别后允许的几何漂移下限（pt）；实际容差取「键自身宽度的一半」与它的较大者 */
const MIN_KEY_TOLERANCE = 3;

/**
 * 在一页文本项里认回一个删除键：先精确比对，再按「原文相同 + 几何最接近」模糊认回。
 *
 * 模糊这一档是给重做识别用的（P2-5）：同一个字还在原处，只是框漂了几个 pt。
 * **两个候选都在容差内就整个放弃**——宁可报「补字失效」让用户重新确认，
 * 也不猜着删掉一个可能没认错的字。返回 null 表示认不回来（失效）。
 */
export function matchItemKey(items: readonly TextItemLike[], key: string): TextItemLike | null {
  for (const item of items) if (itemKey(item) === key) return item;
  const parsed = parseItemKey(key);
  if (!parsed) return null;
  const tolerance = Math.max(MIN_KEY_TOLERANCE, (parsed.x1 - parsed.x0) * 0.5);
  let best: TextItemLike | null = null;
  for (const item of items) {
    if (item.str !== parsed.str) continue;
    const drift = Math.max(
      Math.abs(item.x0 - parsed.x0),
      Math.abs(item.y0 - parsed.y0),
      Math.abs(item.x1 - parsed.x1),
    );
    if (drift > tolerance) continue;
    if (best) return null; // 容差内有两个同文的候选：位置说不清是谁，宁可不删
    best = item;
  }
  return best;
}

/** 这一页认不回来的删除键（重做识别 / 校对回写之后几何变了）：供界面给可执行提示 */
export function orphanRemoved(patch: PageTextPatch | null | undefined, items: readonly TextItemLike[]): string[] {
  if (!patch || patch.removed.length === 0) return [];
  return patch.removed.filter((key) => matchItemKey(items, key) === null);
}

export function isEmptyPatch(patch: PageTextPatch | null | undefined): boolean {
  return !patch || (patch.added.length === 0 && patch.removed.length === 0);
}

/** 补丁里是否真的补出了字（决定「此页没有文字层」的判断；与 patchItems 用同一套判据） */
export function patchHasText(patch: PageTextPatch | null | undefined): boolean {
  return Boolean(
    patch && patch.added.some((box) => box.text.trim() !== '' && box.x1 > box.x0 && box.y1 > box.y0),
  );
}

/** 补字块 → 文本项；字号不单独存，框高即行高 */
export function boxToItem(box: TextPatchBox): TextItemLike {
  return { str: box.text, x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 };
}

/**
 * 把补丁套到原始文本项上：先删、再按阅读顺序插入补的字。
 *
 * 删除走 `matchItemKey`（精确优先、模糊兜底）：重做识别后几何漂了几个 pt 的那一项
 * 仍能认回来，不会静默复活；真认不回来的由 `orphanRemoved` 报给界面（P2-5）。
 *
 * 插入位置按 y（再按 x）找：补的字通常写在一行空白处或一个被误认的图形上，
 * 落在那一行附近才拿得到正确的前后文（prefix/suffix 直接决定锚点能不能重定位）。
 */
export function patchItems(base: readonly TextItemLike[], patch: PageTextPatch | null | undefined): TextItemLike[] {
  if (isEmptyPatch(patch)) return [...base];
  const doomed = new Set<TextItemLike>();
  for (const key of patch!.removed) {
    const hit = matchItemKey(base, key);
    if (hit) doomed.add(hit);
  }
  const out = base.filter((item) => !doomed.has(item));
  const added = patch!.added
    .filter((box) => box.text.trim() !== '' && box.x1 > box.x0 && box.y1 > box.y0)
    .slice()
    .sort((a, b) => (Math.abs(a.y0 - b.y0) < 2 ? a.x0 - b.x0 : a.y0 - b.y0));
  for (const box of added) {
    const item = boxToItem(box);
    // 第一项「明显在这块字下方」的位置就是插入点
    let at = out.length;
    for (let i = 0; i < out.length; i++) {
      if (out[i]!.y0 > item.y0 + 2) {
        at = i;
        break;
      }
    }
    out.splice(at, 0, item);
  }
  return out;
}

/** 删掉 / 恢复一项：同一个键再点一次即恢复（界面上「误删」不必再找撤销） */
export function toggleRemoved(patch: PageTextPatch, key: string): PageTextPatch {
  const has = patch.removed.includes(key);
  return {
    ...patch,
    removed: has ? patch.removed.filter((k) => k !== key) : [...patch.removed, key],
  };
}

export function addBox(patch: PageTextPatch, box: TextPatchBox): PageTextPatch {
  return { ...patch, added: [...patch.added.filter((b) => b.id !== box.id), box] };
}

export function updateBox(patch: PageTextPatch, id: string, text: string): PageTextPatch {
  return { ...patch, added: patch.added.map((b) => (b.id === id ? { ...b, text } : b)) };
}

export function removeBox(patch: PageTextPatch, id: string): PageTextPatch {
  return { ...patch, added: patch.added.filter((b) => b.id !== id) };
}

/** 把矩形规整成页内、非退化的框（拖动可能反向、可能出页） */
export function normalizeBox(
  rect: { x0: number; y0: number; x1: number; y1: number },
  pageWidth: number,
  pageHeight: number,
  minSize = 6,
): { x0: number; y0: number; x1: number; y1: number } {
  const clampX = (v: number) => Math.min(Math.max(0, v), pageWidth);
  const clampY = (v: number) => Math.min(Math.max(0, v), pageHeight);
  const x0 = clampX(Math.min(rect.x0, rect.x1));
  const y0 = clampY(Math.min(rect.y0, rect.y1));
  let x1 = clampX(Math.max(rect.x0, rect.x1));
  let y1 = clampY(Math.max(rect.y0, rect.y1));
  if (x1 - x0 < minSize) x1 = Math.min(pageWidth, x0 + minSize);
  if (y1 - y0 < minSize) y1 = Math.min(pageHeight, y0 + minSize);
  return { x0: round1(x0), y0: round1(y0), x1: round1(x1), y1: round1(y1) };
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 从缓存里读回补丁：任何一块坏掉只丢那一块，不让整页打不开 */
export function parsePatch(raw: unknown): PageTextPatch {
  if (!raw || typeof raw !== 'object') return { added: [], removed: [] };
  const obj = raw as { added?: unknown; removed?: unknown };
  const added: TextPatchBox[] = [];
  if (Array.isArray(obj.added)) {
    for (const item of obj.added) {
      if (!item || typeof item !== 'object') continue;
      const box = item as Record<string, unknown>;
      if (typeof box.id !== 'string' || box.id === '') continue;
      if (typeof box.text !== 'string' || box.text.trim() === '') continue;
      if (!isNum(box.x0) || !isNum(box.y0) || !isNum(box.x1) || !isNum(box.y1)) continue;
      if (box.x1 <= box.x0 || box.y1 <= box.y0) continue;
      added.push({ id: box.id, x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1, text: box.text });
    }
  }
  const removed: string[] = [];
  if (Array.isArray(obj.removed)) {
    for (const key of obj.removed) if (typeof key === 'string' && key !== '') removed.push(key);
  }
  return { added, removed };
}
