/**
 * 书架分类：一本书可以有多个分类（迁移 v5 的 document_categories）。
 *
 * 为什么保留 documents.category 这一列：它是「主分类」，旧数据、旧查询与角标都靠它，
 * 多分类是叠加在它之上的一层。写多分类时同步把主分类写成第一个，二者不会打架。
 *
 * 输入仍是自由文本：用户用 、 ， ; 或空格分隔多个分类，不必先建分类实体，
 * 也不会出现「空分类」这类脏数据。
 */

export const CATEGORY_SEPARATORS = /[、,，;；/|]+/;

/** 把一行自由文本拆成分类数组：去空白、去重、保持输入顺序 */
export function parseCategories(raw: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(CATEGORY_SEPARATORS)) {
    const name = part.trim();
    if (name === '' || out.includes(name)) continue;
    out.push(name);
  }
  return out;
}

/** 分类数组 → 输入框里的一行文本 */
export function formatCategories(list: readonly string[]): string {
  return list.filter((name) => name !== '').join('、');
}

/**
 * 取一本书的全部分类。
 * 旧记录只有单列 category；新记录用 categories，缺省时回落到单列，
 * 两边都空就是「未分类」。
 */
export function categoriesOf(doc: { category?: string; categories?: readonly string[] }): string[] {
  const list = doc.categories ?? [];
  const cleaned = list.filter((name) => typeof name === 'string' && name !== '');
  if (cleaned.length > 0) return [...cleaned];
  return doc.category ? [doc.category] : [];
}

/** 是否属于某个分类（多分类的任意一个匹配即算） */
export function inCategory(doc: { category?: string; categories?: readonly string[] }, name: string): boolean {
  return categoriesOf(doc).includes(name);
}

/** 现存的全部分类（按名称排序），供筛选条与 datalist */
export function allCategories(docs: readonly { category?: string; categories?: readonly string[] }[]): string[] {
  const set = new Set<string>();
  for (const doc of docs) for (const name of categoriesOf(doc)) set.add(name);
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

/**
 * 分类改名 / 删除后，单本书的新分类数组。
 * 删除即从数组里去掉；改名即原位替换；都不产生重复。
 */
export function remapCategories(list: readonly string[], from: string, to: string | null): string[] {
  const out: string[] = [];
  for (const name of list) {
    const next = name === from ? (to ?? '').trim() : name;
    if (next === '' || out.includes(next)) continue;
    out.push(next);
  }
  return out;
}

/**
 * 分类批量移动时是否要改这本书：
 * 源分类不在书里就不动；目标分类已在书里也不重复加。
 */
export function moveCategory(list: readonly string[], from: string, to: string): string[] {
  if (!list.includes(from)) return [...list];
  return remapCategories(list, from, to);
}
