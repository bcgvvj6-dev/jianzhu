import { describe, expect, it } from 'vitest';
import type { Annotation } from './annotations';
import type { Glyph } from './glyph';
import {
  SNAPSHOT_VERSION,
  diffDoc,
  parseSnapshot,
  pruneSnapshot,
  serializeSnapshot,
  snapshotOfDoc,
} from './syncSnapshot';

const glyph = (patch: Partial<Glyph> = {}): Glyph => ({
  id: 'g1',
  docId: 'doc1',
  pageNo: 1,
  x: 0.1,
  y: 0.2,
  w: 0.03,
  h: 0.04,
  columnIdx: null,
  rowIdx: null,
  isInlineNote: false,
  ocrText: null,
  ocrConf: null,
  text: '甲',
  state: 'draft',
  rev: 1,
  updatedAt: 1000,
  deviceId: 'dev-a',
  ...patch,
});

const ann = (patch: Partial<Annotation> = {}): Annotation => ({
  id: 'a1',
  docId: 'doc1',
  category: 'explain',
  scope: 'text',
  anchorJson: '{"kind":"pdf"}',
  quoteText: '子曰',
  noteMd: '注',
  createdAt: 1000,
  updatedAt: 1000,
  ...patch,
});

describe('parseSnapshot', () => {
  it('从没写过返回 null（与「写过但是空的」区分）', () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot('')).toBeNull();
  });

  it('坏 JSON 与版本不符都按「从没写过」处理，不抛错', () => {
    expect(parseSnapshot('{oops')).toBeNull();
    expect(parseSnapshot('[]')).toBeNull();
    expect(parseSnapshot(JSON.stringify({ v: 99, docs: {} }))).toBeNull();
  });

  it('读回时丢掉非数字与非字符串键', () => {
    const raw = JSON.stringify({ v: SNAPSHOT_VERSION, docs: { doc1: { g: { g1: 3, bad: 'x' }, a: { '': 7, a1: 4 } } } });
    const snap = parseSnapshot(raw);
    expect(snap?.docs.doc1).toEqual({ g: { g1: 3 }, a: { a1: 4 } });
  });

  it('序列化后能原样读回', () => {
    const snap = { v: SNAPSHOT_VERSION, docs: { doc1: { g: { g1: 2 }, a: { a1: 5 } } } };
    expect(parseSnapshot(serializeSnapshot(snap))).toEqual(snap);
  });
});

describe('diffDoc', () => {
  it('本机与基线一致时一条都不产出（幂等，不重复推）', () => {
    const local = { glyphs: [glyph()], annotations: [ann()] };
    const snap = snapshotOfDoc(local.glyphs, local.annotations);
    expect(diffDoc('doc1', local, snap)).toEqual([]);
  });

  it('本机更新的字形与本机更新的批注各补一条 upsert', () => {
    const local = { glyphs: [glyph({ rev: 3 })], annotations: [ann({ updatedAt: 2000 })] };
    const out = diffDoc('doc1', local, { g: { g1: 1 }, a: { a1: 1000 } }, 5000);
    expect(out).toHaveLength(2);
    expect(out.find((r) => r.entity === 'glyph')).toMatchObject({ op: 'upsert', rev: 3, entityId: 'g1' });
    expect(out.find((r) => r.entity === 'annotation')).toMatchObject({ op: 'upsert', rev: 2000, entityId: 'a1' });
  });

  it('快照里没有的实体（日志丢了的那一笔）也会补上', () => {
    const out = diffDoc('doc1', { glyphs: [glyph()], annotations: [ann()] }, { g: {}, a: {} }, 5000);
    expect(out.map((r) => r.entityId).sort()).toEqual(['a1', 'g1']);
    expect(out.every((r) => r.op === 'upsert')).toBe(true);
  });

  it('本机已删的批注补一条 delete，rev 是「最后见到的时间 + 1」而不是 now', () => {
    const out = diffDoc('doc1', { glyphs: [], annotations: [] }, { g: {}, a: { a1: 1000 } }, 9999);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ entity: 'annotation', entityId: 'a1', op: 'delete', payload: null, rev: 1001 });
    expect(out[0]!.createdAt).toBe(9999);
  });

  it('字形不产生 delete（取消用 rejected 表示，不是删除）', () => {
    const out = diffDoc('doc1', { glyphs: [], annotations: [] }, { g: { g1: 2 }, a: {} }, 5000);
    expect(out).toEqual([]);
  });

  it('基线比本机还新时不倒推（另一端后来居上的情形）', () => {
    const out = diffDoc('doc1', { glyphs: [glyph({ rev: 1 })], annotations: [ann({ updatedAt: 1000 })] }, {
      g: { g1: 5 },
      a: { a1: 3000 },
    }, 5000);
    expect(out).toEqual([]);
  });
});

describe('pruneSnapshot', () => {
  it('删掉本机已不存在的书，其余原样保留', () => {
    const snap = {
      v: SNAPSHOT_VERSION,
      docs: { doc1: { g: { g1: 1 }, a: {} }, gone: { g: {}, a: { a1: 2 } } },
    };
    expect(pruneSnapshot(snap, ['doc1'])).toEqual({ v: SNAPSHOT_VERSION, docs: { doc1: { g: { g1: 1 }, a: {} } } });
  });
});
