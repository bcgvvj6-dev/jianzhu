/**
 * 批注的类别、范围与分组规则（纯函数）。
 * 三类（explain 解释 / doubt 疑难 / derive 衍生）× 四范围（text 字词句 / page 页 / section 节 / book 书）= 12 种组合。
 */
import type { AnnotationScope } from './anchor';

export type Category = 'explain' | 'doubt' | 'derive';

export interface CategoryMeta {
  label: string;
  /** 竖排/角标用符号 */
  mark: string;
  color: string;
  hint: string;
}

export const CATEGORIES: Record<Category, CategoryMeta> = {
  explain: { label: '解释', mark: '○', color: '#2F6F73', hint: '训释、注音、义训' },
  doubt: { label: '疑难', mark: '△', color: '#B23A2E', hint: '存疑、待考、异文' },
  derive: { label: '衍生', mark: '□', color: '#6B4E9B', hint: '引申、旁通、可互见' },
};

export interface ScopeMeta {
  label: string;
  short: string;
  /** 目录页内的分组顺序 */
  order: number;
}

export const SCOPES: Record<AnnotationScope, ScopeMeta> = {
  text: { label: '字词句', short: '字词句', order: 0 },
  page: { label: '页', short: '页', order: 1 },
  section: { label: '节', short: '节', order: 2 },
  // 「书笺」不是独立概念，就是范围 = 全书的批注
  book: { label: '全书', short: '全书', order: 3 },
};

export const CATEGORY_ORDER: readonly Category[] = ['explain', 'doubt', 'derive'];
export const SCOPE_ORDER: readonly AnnotationScope[] = ['text', 'page', 'section', 'book'];

export interface Annotation {
  id: string;
  docId: string;
  category: Category;
  scope: AnnotationScope;
  anchorJson: string;
  quoteText: string;
  noteMd: string;
  createdAt: number;
  updatedAt: number;
}

export function isCategory(v: unknown): v is Category {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(CATEGORIES, v);
}

export function isScope(v: unknown): v is AnnotationScope {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(SCOPES, v);
}

export function categoryMeta(category: Category): CategoryMeta {
  return CATEGORIES[category];
}

export function scopeMeta(scope: AnnotationScope): ScopeMeta {
  return SCOPES[scope];
}

export type ScopeGroups = Record<AnnotationScope, Annotation[]>;

/** 按四范围分组，组内保持传入顺序 */
export function groupByScope(list: readonly Annotation[]): ScopeGroups {
  const groups: ScopeGroups = { text: [], page: [], section: [], book: [] };
  for (const a of list) groups[a.scope].push(a);
  return groups;
}

export interface CategoryGroup {
  category: Category;
  total: number;
  scopes: ScopeGroups;
}

/** 批注目录页：三个分类页签，每页签内按字词句/页/节/书四组 */
export function groupByCategory(list: readonly Annotation[]): CategoryGroup[] {
  return CATEGORY_ORDER.map((category) => {
    const items = list.filter((a) => a.category === category);
    return { category, total: items.length, scopes: groupByScope(items) };
  });
}

export type SortKey = 'created' | 'updated';

export function sortAnnotations(list: readonly Annotation[], key: SortKey = 'created', desc = true): Annotation[] {
  const dir = desc ? -1 : 1;
  return list.slice().sort((a, b) => {
    const av = key === 'created' ? a.createdAt : a.updatedAt;
    const bv = key === 'created' ? b.createdAt : b.updatedAt;
    return (av - bv) * dir || a.id.localeCompare(b.id);
  });
}

/** 四范围各自的定位信息是否齐备（避免出现「页批注没有页码」这类脏数据） */
export function isValidCombination(category: unknown, scope: unknown, anchorKind: string | null): boolean {
  if (!isCategory(category) || !isScope(scope)) return false;
  if (!anchorKind) return false;
  const expected: Record<AnnotationScope, readonly string[]> = {
    text: ['pdf', 'cfi'],
    page: ['page'],
    section: ['section'],
    book: ['book'],
  };
  return expected[scope].includes(anchorKind);
}

export interface AnnotationDraft {
  category: Category;
  scope: AnnotationScope;
  anchorJson: string;
  quoteText?: string;
  noteMd?: string;
}

export interface DraftValidation {
  ok: boolean;
  /** 允许保存为空便笺的批注，但至少要有一句引文或笔记，否则侧栏无内容可显示 */
  empty: boolean;
}

export function validateDraft(draft: AnnotationDraft, anchorKind: string | null): DraftValidation {
  const ok = isValidCombination(draft.category, draft.scope, anchorKind);
  const empty = (draft.quoteText ?? '').trim() === '' && (draft.noteMd ?? '').trim() === '';
  return { ok, empty };
}

/** 批注计数摘要，用于书架与目录页角标 */
export function countByCategory(list: readonly Annotation[]): Record<Category, number> {
  const counts: Record<Category, number> = { explain: 0, doubt: 0, derive: 0 };
  for (const a of list) counts[a.category] += 1;
  return counts;
}

export function hasAny(list: readonly Annotation[]): boolean {
  return list.length > 0;
}
