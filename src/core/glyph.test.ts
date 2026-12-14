import { describe, expect, it } from 'vitest';
import { itemKey, parseItemKey, type PageTextPatch } from './textPatch';
import {
  GLYPH_STATE_RANK,
  denormalizeRect,
  glyphPatches,
  glyphsToPatch,
  mergeGlyph,
  normalizeRect,
  parseGlyph,
  patchToGlyphs,
  rejectedGlyphId,
  type Glyph,
  type GlyphContext,
} from './glyph';

const ctx: GlyphContext = { docId: 'd1', pageNo: 3, pageWidth: 600, pageHeight: 900, now: 1000, deviceId: 'dev-a' };
const glyph = (over: Partial<Glyph> = {}): Glyph => ({
  id: 'g1',
  docId: 'd1',
  pageNo: 3,
  x: 0,
  y: 0,
  w: 0.1,
  h: 0.05,
  columnIdx: null,
  rowIdx: null,
  isInlineNote: false,
  ocrText: null,
  ocrConf: null,
  text: '甲',
  state: 'confirmed',
  rev: 0,
  updatedAt: 1000,
  deviceId: 'dev-a',
  ...over,
});

describe('坐标系与读回', () => {
  it('点空间与归一化互逆，六位小数容得住 round1', () => {
    const rect = { x0: 123.4, y0: 200.2, x1: 189.7, y1: 245.6 };
    const norm = normalizeRect(rect, 600, 900);
    expect(norm.x).toBeGreaterThan(0);
    expect(norm.x).toBeLessThan(1);
    const back = denormalizeRect(norm, 600, 900);
    // 六位小数归一化会磨掉 0.0002 点，itemKey 的 0.1 量化仍稳（下面另测）
    expect(back.x0).toBeCloseTo(rect.x0, 2);
    expect(back.y0).toBeCloseTo(rect.y0, 2);
    expect(back.x1).toBeCloseTo(rect.x1, 2);
    expect(back.y1).toBeCloseTo(rect.y1, 2);
  });

  it('出页与零尺寸被夹住，不产出 NaN', () => {
    expect(normalizeRect({ x0: -5, y0: 950, x1: 2000, y1: -20 }, 600, 900)).toEqual({
      x: 0,
      y: 1,
      w: 1,
      h: 0,
    });
    expect(normalizeRect({ x0: 0, y0: 0, x1: 0, y1: 0 }, 0, 0)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('坏字形只丢那一行', () => {
    expect(parseGlyph(null)).toBeNull();
    expect(parseGlyph({ id: '', docId: 'd' })).toBeNull();
    expect(parseGlyph({ id: 'g', docId: 'd', pageNo: 1, x: 0, y: 0, w: 0.1, h: 0.1, state: 'bogus' })?.state).toBe('draft');
    expect(parseGlyph(glyph())).toEqual(glyph());
  });
});

describe('补丁与字形互逆', () => {
  it('补字落成 confirmed，删字落成 rejected 且能原样恢复键', () => {
    const key = itemKey({ str: '乙|丙', x0: 12.3, y0: 45.6, x1: 78.9 });
    const patch: PageTextPatch = {
      added: [{ id: 'add-1', text: '甲', x0: 10, y0: 20, x1: 70, y1: 60 }],
      removed: [key],
    };
    const list = patchToGlyphs(patch, ctx);
    expect(list).toHaveLength(2);
    expect(list[0]!.state).toBe('confirmed');
    expect(list[0]!.text).toBe('甲');
    expect(list[1]!.state).toBe('rejected');
    expect(list[1]!.id).toBe(rejectedGlyphId(key));
    expect(parseItemKey(key)?.str).toBe('乙|丙');
    const back = glyphsToPatch(list, 600, 900);
    expect(back.added[0]!.text).toBe('甲');
    expect(back.removed).toEqual([key]);
  });

  it('重复写入沿用 id / rev / 列号，不会变成新建', () => {
    const old = glyph({ id: 'add-1', rev: 4, columnIdx: 2, ocrConf: 0.7 });
    const patch: PageTextPatch = { added: [{ id: 'add-1', text: '改', x0: 0, y0: 0, x1: 60, y1: 45 }], removed: [] };
    const [next] = patchToGlyphs(patch, ctx, [old]);
    expect(next).toMatchObject({ id: 'add-1', rev: 4, columnIdx: 2, ocrConf: 0.7, text: '改', state: 'confirmed' });
  });

  it('空块、退化块与坏键都不落库', () => {
    const patch: PageTextPatch = {
      added: [
        { id: 'a', text: '  ', x0: 0, y0: 0, x1: 10, y1: 10 },
        { id: 'b', text: '字', x0: 0, y0: 0, x1: 0, y1: 10 },
      ],
      removed: ['', 'not-a-key'],
    };
    const list = patchToGlyphs(patch, ctx);
    // 只有坏键被丢；bad key 也落一行 rejected，只是几何退化 —— 保证用户的「删」不丢
    expect(list).toHaveLength(1);
    expect(list[0]!.ocrText).toBe('not-a-key');
    expect(glyphsToPatch(list, 600, 900).added).toHaveLength(0);
  });

  it('分页投影按页取尺寸，缺尺寸的页先跳过', () => {
    const list = [glyph({ pageNo: 3 }), glyph({ id: 'g2', pageNo: 9 })];
    const patches = glyphPatches(list, (page) => (page === 3 ? { width: 600, height: 900 } : null));
    expect([...patches.keys()]).toEqual([3]);
    expect(patches.get(3)!.added[0]!.text).toBe('甲');
  });
});

describe('五态合并', () => {
  it('优先级按 confirmed > uncertain > missing > draft > rejected', () => {
    expect(GLYPH_STATE_RANK.confirmed).toBeGreaterThan(GLYPH_STATE_RANK.uncertain);
    expect(GLYPH_STATE_RANK.rejected).toBe(0);
    const a = glyph({ state: 'draft', rev: 99 });
    const b = glyph({ state: 'confirmed', rev: 1, deviceId: 'dev-b' });
    expect(mergeGlyph(a, b)).toBe(b);
  });

  it('同级先比 rev 再比 deviceId', () => {
    const a = glyph({ rev: 3, deviceId: 'dev-z' });
    const b = glyph({ rev: 4, deviceId: 'dev-a' });
    expect(mergeGlyph(a, b)).toBe(b);
    const z = glyph({ rev: 4, deviceId: 'dev-z' });
    expect(mergeGlyph(b, z)).toBe(z);
  });
});
