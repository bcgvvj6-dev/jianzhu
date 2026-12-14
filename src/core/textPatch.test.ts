import { describe, expect, it } from 'vitest';
import {
  EMPTY_PATCH,
  addBox,
  boxToItem,
  isEmptyPatch,
  itemKey,
  matchItemKey,
  normalizeBox,
  orphanRemoved,
  parseItemKey,
  parsePatch,
  patchHasText,
  patchItems,
  removeBox,
  toggleRemoved,
  updateBox,
  type PageTextPatch,
  type TextPatchBox,
} from './textPatch';
import { buildPageTextIndex } from './anchor';

const item = (str: string, x0: number, y0: number, x1: number, y1: number) => ({ str, x0, y0, x1, y1 });

const box = (id: string, text: string, x0: number, y0: number, x1: number, y1: number): TextPatchBox => ({
  id,
  text,
  x0,
  y0,
  x1,
  y1,
});

describe('补丁的增删', () => {
  it('空补丁视为没有补丁，原样返回（引用可复用）', () => {
    expect(isEmptyPatch(null)).toBe(true);
    expect(isEmptyPatch(EMPTY_PATCH)).toBe(true);
    const base = [item('甲', 0, 0, 10, 10)];
    expect(patchItems(base, EMPTY_PATCH)).toEqual(base);
  });

  it('删掉的项不再进文本层，其余保持原顺序', () => {
    const a = item('甲', 0, 0, 10, 10);
    const b = item('乙', 0, 20, 10, 30);
    const patch: PageTextPatch = { added: [], removed: [itemKey(a)] };
    expect(patchItems([a, b], patch)).toEqual([b]);
  });

  it('同一项再删一次即恢复（误删不必找撤销）', () => {
    const a = item('甲', 0, 0, 10, 10);
    const once = toggleRemoved(EMPTY_PATCH, itemKey(a));
    expect(once.removed).toHaveLength(1);
    const twice = toggleRemoved(once, itemKey(a));
    expect(twice.removed).toHaveLength(0);
    expect(patchItems([a], twice)).toEqual([a]);
  });

  it('补的字按纵向位置插进去，而不是一律接在页尾', () => {
    const top = item('第一行', 0, 0, 40, 10);
    const bottom = item('第三行', 0, 40, 40, 50);
    const patch = addBox(EMPTY_PATCH, box('x', '第二行', 0, 20, 40, 30));
    const items = patchItems([top, bottom], patch);
    expect(items.map((i) => i.str)).toEqual(['第一行', '第二行', '第三行']);
  });

  it('补丁参与页文本索引，前后文因此可读', () => {
    const top = item('天地', 0, 0, 20, 10);
    const patch = addBox(EMPTY_PATCH, box('x', '玄黄', 0, 12, 20, 22));
    const index = buildPageTextIndex(patchItems([top], patch));
    expect(index.text).toBe('天地玄黄');
  });

  it('空白或退化的补字块被忽略（不会在页面上留一个空锚点）', () => {
    const patch: PageTextPatch = {
      added: [box('a', '   ', 0, 0, 10, 10), box('b', '字', 10, 10, 10, 20)],
      removed: [],
    };
    expect(patchItems([], patch)).toHaveLength(0);
    expect(patchHasText(patch)).toBe(false);
  });

  it('改字与删块', () => {
    const one = addBox(EMPTY_PATCH, box('a', '甲', 0, 0, 10, 10));
    expect(updateBox(one, 'a', '乙').added[0]!.text).toBe('乙');
    expect(removeBox(one, 'a').added).toHaveLength(0);
    // 同一个 id 再加一次是替换而不是追加
    expect(addBox(one, box('a', '丙', 0, 0, 10, 10)).added).toHaveLength(1);
  });
});

describe('补丁的规整与读回', () => {
  it('反向拖动与出页都被规整到页内', () => {
    expect(normalizeBox({ x0: 90, y0: 80, x1: -10, y1: 10 }, 100, 100)).toEqual({ x0: 0, y0: 10, x1: 90, y1: 80 });
    const tiny = normalizeBox({ x0: 10, y0: 10, x1: 11, y1: 11 }, 100, 100);
    expect(tiny.x1 - tiny.x0).toBeGreaterThanOrEqual(6);
    expect(tiny.y1 - tiny.y0).toBeGreaterThanOrEqual(6);
    const outside = normalizeBox({ x0: 200, y0: 200, x1: 300, y1: 300 }, 100, 100);
    expect(outside.x1).toBeLessThanOrEqual(100);
    expect(outside.y1).toBeLessThanOrEqual(100);
  });

  it('坏数据只丢坏块，其余保留', () => {
    const patch = parsePatch({
      added: [
        { id: 'ok', text: '字', x0: 0, y0: 0, x1: 10, y1: 10 },
        { id: 'bad', text: '字', x0: 10, y0: 10, x1: 0, y1: 0 },
        { id: '', text: '字', x0: 0, y0: 0, x1: 10, y1: 10 },
        { id: 'n', text: '', x0: 0, y0: 0, x1: 10, y1: 10 },
      ],
      removed: ['k', 3, null],
    });
    expect(patch.added.map((b) => b.id)).toEqual(['ok']);
    expect(patch.removed).toEqual(['k']);
    expect(parsePatch(null)).toEqual({ added: [], removed: [] });
    expect(parsePatch('oops')).toEqual({ added: [], removed: [] });
  });

  it('键含几何与原文：不同行不会撞键', () => {
    expect(itemKey(item('甲', 0, 0, 10, 10))).not.toBe(itemKey(item('甲', 0, 20, 10, 30)));
    expect(itemKey(item('甲', 0, 0, 10, 10))).toBe(itemKey(item('甲', 0, 0.04, 10, 10.02)));
    expect(boxToItem(box('a', '甲', 0, 0, 10, 10))).toEqual(item('甲', 0, 0, 10, 10));
  });

  it('键可以反解回几何与原文，原文里含 | 也不切错', () => {
    const parsed = parseItemKey(itemKey(item('乙|丙', 12.34, 45.6, 78.9, 99)));
    expect(parsed).toEqual({ x0: 12.3, y0: 45.6, x1: 78.9, y1: 45.6, str: '乙|丙' });
    expect(parseItemKey('不是键')).toBeNull();
  });
});

describe('重做识别后认回删字（P2-5）', () => {
  const original = item('誤', 100, 200, 120, 220);

  it('几何没变时精确命中', () => {
    expect(matchItemKey([original], itemKey(original))).toBe(original);
  });

  it('框漂了几个 pt、原文没变：模糊认回，删字不会静默复活', () => {
    const redone = item('誤', 102.4, 198.6, 121.9, 219);
    const patch: PageTextPatch = { added: [], removed: [itemKey(original)] };
    expect(matchItemKey([redone], patch.removed[0]!)).toBe(redone);
    expect(patchItems([redone], patch)).toEqual([]);
    expect(orphanRemoved(patch, [redone])).toEqual([]);
  });

  it('原文认错了（重认成别的字）：认不回来，报失效而不是删错字', () => {
    const redone = item('娱', 102, 199, 122, 219);
    const patch: PageTextPatch = { added: [], removed: [itemKey(original)] };
    expect(matchItemKey([redone], patch.removed[0]!)).toBeNull();
    expect(patchItems([redone], patch)).toEqual([redone]);
    expect(orphanRemoved(patch, [redone])).toEqual(patch.removed);
  });

  it('漂得太远（位置换了一行）同样算失效', () => {
    const moved = item('誤', 100, 400, 120, 420);
    const patch: PageTextPatch = { added: [], removed: [itemKey(original)] };
    expect(orphanRemoved(patch, [moved])).toHaveLength(1);
  });

  it('容差内有两个同文的候选：宁可不删，整条报失效', () => {
    const near1 = item('之', 101, 200, 121, 220);
    const near2 = item('之', 99, 205, 119, 225);
    const patch: PageTextPatch = { added: [], removed: [itemKey(item('之', 100, 200, 120, 220))] };
    expect(matchItemKey([near1, near2], patch.removed[0]!)).toBeNull();
    expect(patchItems([near1, near2], patch)).toEqual([near1, near2]);
  });

  it('坏键不抛错，只算认不回来', () => {
    const patch: PageTextPatch = { added: [], removed: ['乱码'] };
    expect(matchItemKey([original], '乱码')).toBeNull();
    expect(orphanRemoved(patch, [original])).toEqual(['乱码']);
  });

  it('没有删字补丁时没有失效项', () => {
    expect(orphanRemoved(null, [original])).toEqual([]);
    expect(orphanRemoved(EMPTY_PATCH, [original])).toEqual([]);
  });
});
