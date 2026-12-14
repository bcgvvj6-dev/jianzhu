import { describe, expect, it } from 'vitest';
import {
  CATEGORIES,
  CATEGORY_ORDER,
  SCOPE_ORDER,
  SCOPES,
  countByCategory,
  groupByCategory,
  groupByScope,
  isCategory,
  isScope,
  isValidCombination,
  sortAnnotations,
  validateDraft,
  type Annotation,
  type Category,
} from './annotations';
import type { AnnotationScope } from './anchor';

function makeAnnotation(id: string, category: Category, scope: AnnotationScope, createdAt: number): Annotation {
  return {
    id,
    docId: 'doc-1',
    category,
    scope,
    anchorJson: '{"kind":"book"}',
    quoteText: '',
    noteMd: '',
    createdAt,
    updatedAt: createdAt,
  };
}

/** 12 种组合（三类 × 四范围） */
const COMBOS: [Category, AnnotationScope][] = CATEGORY_ORDER.flatMap((c) => SCOPE_ORDER.map((s) => [c, s] as [Category, AnnotationScope]));

describe('类别与范围元数据', () => {
  it('三类颜色与角标符号符合规范', () => {
    expect(CATEGORIES.explain.color).toBe('#2F6F73');
    expect(CATEGORIES.doubt.color).toBe('#B23A2E');
    expect(CATEGORIES.derive.color).toBe('#6B4E9B');
    expect(CATEGORIES.explain.mark).toBe('○');
    expect(CATEGORIES.doubt.mark).toBe('△');
    expect(CATEGORIES.derive.mark).toBe('□');
  });

  it('四范围中文标签与排序', () => {
    expect(SCOPES.text.label).toBe('字词句');
    expect(SCOPE_ORDER.map((s) => SCOPES[s].label)).toEqual(['字词句', '页', '节', '全书']);
  });

  it('isCategory / isScope 拒绝原型链属性与非法值', () => {
    expect(isCategory('explain')).toBe(true);
    expect(isCategory('constructor')).toBe(false);
    expect(isCategory(null)).toBe(false);
    expect(isScope('page')).toBe(true);
    expect(isScope('chapter')).toBe(false);
  });
});

describe('12 种组合归类', () => {
  it('三类 × 四范围都能通过组合校验（锚点类型匹配）', () => {
    const anchorKind: Record<AnnotationScope, string> = { text: 'pdf', page: 'page', section: 'section', book: 'book' };
    expect(COMBOS).toHaveLength(12);
    for (const [category, scope] of COMBOS) {
      expect(isValidCombination(category, scope, anchorKind[scope])).toBe(true);
    }
  });

  it('锚点类型与范围不匹配时判为非法', () => {
    expect(isValidCombination('explain', 'page', 'pdf')).toBe(false);
    expect(isValidCombination('doubt', 'text', 'book')).toBe(false);
    expect(isValidCombination('derive', 'section', null)).toBe(false);
  });

  it('12 条批注按范围分组数量正确', () => {
    const list = COMBOS.map(([c, s], i) => makeAnnotation(`a${i}`, c, s, i));
    const groups = groupByScope(list);
    expect(groups.text).toHaveLength(3);
    expect(groups.page).toHaveLength(3);
    expect(groups.section).toHaveLength(3);
    expect(groups.book).toHaveLength(3);
  });

  it('目录页按三个分类分组，每组含四范围', () => {
    const list = COMBOS.map(([c, s], i) => makeAnnotation(`a${i}`, c, s, i));
    const groups = groupByCategory(list);
    expect(groups.map((g) => g.category)).toEqual(['explain', 'doubt', 'derive']);
    expect(groups.map((g) => g.total)).toEqual([4, 4, 4]);
    for (const g of groups) expect(SCOPE_ORDER.every((s) => g.scopes[s].length === 1)).toBe(true);
  });

  it('countByCategory 统计各类数量', () => {
    const list = COMBOS.map(([c, s], i) => makeAnnotation(`a${i}`, c, s, i));
    expect(countByCategory(list)).toEqual({ explain: 4, doubt: 4, derive: 4 });
  });
});

describe('排序', () => {
  it('默认按创建时间倒序，同时间按 id 稳定排序', () => {
    const list = [
      makeAnnotation('b', 'explain', 'book', 10),
      makeAnnotation('a', 'explain', 'book', 10),
      makeAnnotation('c', 'explain', 'book', 30),
    ];
    expect(sortAnnotations(list).map((a) => a.id)).toEqual(['c', 'a', 'b']);
    expect(sortAnnotations(list, 'created', false).map((a) => a.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('validateDraft', () => {
  it('合法组合但无引文无笔记时 ok=true、empty=true', () => {
    const v = validateDraft({ category: 'explain', scope: 'page', anchorJson: '{"kind":"page","page":1}' }, 'page');
    expect(v).toEqual({ ok: true, empty: true });
  });

  it('有笔记时 empty=false', () => {
    const v = validateDraft(
      { category: 'explain', scope: 'page', anchorJson: '{"kind":"page","page":1}', noteMd: '此页论性恶' },
      'page',
    );
    expect(v).toEqual({ ok: true, empty: false });
  });

  it('既无引文也无笔记时标记 empty', () => {
    const v = validateDraft({ category: 'derive', scope: 'book', anchorJson: '{"kind":"book"}', quoteText: '  ', noteMd: '' }, 'book');
    expect(v).toEqual({ ok: true, empty: true });
  });

  it('范围与锚点不符时 ok=false', () => {
    const v = validateDraft({ category: 'doubt', scope: 'section', anchorJson: '{"kind":"page","page":3}' }, 'page');
    expect(v.ok).toBe(false);
  });
});
