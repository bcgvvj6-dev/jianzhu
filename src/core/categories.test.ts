import { describe, expect, it } from 'vitest';
import {
  allCategories,
  categoriesOf,
  formatCategories,
  inCategory,
  moveCategory,
  parseCategories,
  remapCategories,
} from './categories';

describe('parseCategories / formatCategories', () => {
  it('按中文顿号、逗号与分号拆分，去空白去重', () => {
    expect(parseCategories('经部、史部，子部;集部/待读|经部')).toEqual(['经部', '史部', '子部', '集部', '待读']);
  });

  it('空串与纯分隔符得到空数组', () => {
    expect(parseCategories('')).toEqual([]);
    expect(parseCategories(' 、 ； ')).toEqual([]);
  });

  it('单个分类原样保留（含内部空格）', () => {
    expect(parseCategories('待 读')).toEqual(['待 读']);
  });

  it('格式化回一行文本', () => {
    expect(formatCategories(['经部', '', '待读'])).toBe('经部、待读');
    expect(formatCategories([])).toBe('');
  });
});

describe('categoriesOf', () => {
  it('新记录用 categories，旧记录回落到单列', () => {
    expect(categoriesOf({ category: '经部', categories: ['经部', '待读'] })).toEqual(['经部', '待读']);
    expect(categoriesOf({ category: '经部' })).toEqual(['经部']);
  });

  it('都为空即未分类', () => {
    expect(categoriesOf({ category: '', categories: [] })).toEqual([]);
    expect(categoriesOf({})).toEqual([]);
  });

  it('categories 里的空串被剔除', () => {
    expect(categoriesOf({ category: '史部', categories: ['', '史部'] })).toEqual(['史部']);
  });

  it('inCategory 任意一个命中即算', () => {
    expect(inCategory({ categories: ['经部', '待读'] }, '待读')).toBe(true);
    expect(inCategory({ categories: ['经部', '待读'] }, '子部')).toBe(false);
  });

  it('allCategories 去重排序', () => {
    expect(allCategories([{ categories: ['史部', '经部'] }, { category: '经部' }, {}])).toEqual(['史部', '经部'].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')));
  });
});

describe('remapCategories / moveCategory', () => {
  it('改名原位替换，不产生重复', () => {
    expect(remapCategories(['经部', '待读'], '经部', '经学')).toEqual(['经学', '待读']);
    expect(remapCategories(['经部', '待读'], '经部', '待读')).toEqual(['待读']);
  });

  it('删除即去掉该分类', () => {
    expect(remapCategories(['经部', '待读'], '经部', null)).toEqual(['待读']);
  });

  it('移动到目标分类：源分类不在书里就不动', () => {
    expect(moveCategory(['史部'], '经部', '待读')).toEqual(['史部']);
    expect(moveCategory(['经部', '史部'], '经部', '待读')).toEqual(['待读', '史部']);
    expect(moveCategory(['经部', '待读'], '经部', '待读')).toEqual(['待读']);
  });
});
