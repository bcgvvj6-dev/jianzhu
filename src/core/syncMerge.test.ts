import { describe, expect, it } from 'vitest';
import {
  MANIFEST_PATH,
  buildPack,
  chunkChanges,
  deviceDir,
  mergeManifest,
  newDeviceId,
  packPath,
  parseManifest,
  parsePack,
  upsertManifestDevice,
  type ChangeRecord,
  type SyncManifest,
} from './syncPack';
import { conflictCopyId, mergeAnnotations, mergeGlyphs, parseAnnotationLoose, retargetRecord } from './syncMerge';
import type { Glyph } from './glyph';
import type { Annotation } from './annotations';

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

const rec = (patch: Partial<ChangeRecord> = {}): ChangeRecord => ({
  entity: 'glyph',
  entityId: 'g1',
  docId: 'doc1',
  rev: 1,
  op: 'upsert',
  payload: glyph(),
  createdAt: 1000,
  deviceId: 'dev-b',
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
  updatedAt: 2000,
  ...patch,
});

describe('同步包路径与设备号', () => {
  it('包名按 seq 补零，字典序等于时间序', () => {
    expect(packPath('dev-a', 7)).toBe('state/changes/dev-a/000000000007.json');
    expect(packPath('dev-a', 7).localeCompare(packPath('dev-a', 10))).toBe(-1);
  });

  it('设备号里的非法字符被替换，开头的点与横线被剥掉', () => {
    expect(deviceDir('../../etc')).toBe('state/changes/etc');
    expect(deviceDir('')).toBe('state/changes/unknown');
    expect(packPath('a b/c', 1)).toBe('state/changes/a-b-c/000000000001.json');
  });

  it('新设备号互不相同且带时间前缀', () => {
    const a = newDeviceId(1700000000000, () => 0.5);
    const b = newDeviceId(1700000000000, () => 0.25);
    expect(a).not.toBe(b);
    expect(a.startsWith('d' + (1700000000000).toString(36))).toBe(true);
  });

  it('清单路径固定', () => {
    expect(MANIFEST_PATH).toBe('state/manifest.json');
  });
});

describe('读回变更包', () => {
  it('版本不符整包拒绝，不半懂地合并', () => {
    const out = parsePack({ v: 99, deviceId: 'd', changes: [] });
    expect(out.pack).toBeNull();
    expect(out.error).toContain('版本不符');
  });

  it('坏记录单独丢掉并计数，好记录照常保留', () => {
    const out = parsePack({
      v: 1,
      deviceId: 'dev-b',
      seqFrom: 1,
      seqTo: 2,
      createdAt: 5,
      changes: [rec(), { entity: 'nope' }, rec({ entityId: '' })],
    });
    expect(out.pack?.changes).toHaveLength(1);
    expect(out.dropped).toBe(2);
  });

  it('delete 记录不带 payload', () => {
    const out = parsePack({ v: 1, deviceId: 'd', changes: [rec({ op: 'delete', payload: { x: 1 } })] });
    expect(out.pack?.changes[0]?.payload).toBeNull();
  });

  it('空 changes 是合法包', () => {
    expect(parsePack({ v: 1, deviceId: 'd', changes: [] }).pack?.changes).toEqual([]);
  });

  it('buildPack 统一写版本号', () => {
    const pack = buildPack({ deviceId: 'd', seqFrom: 1, seqTo: 2, createdAt: 3, changes: [] });
    expect(pack.v).toBe(1);
  });

  it('分片按上限切，末片可以不满', () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ ...rec(), seq: i + 1 }));
    expect(chunkChanges(rows).map((c) => c.length)).toEqual([7]);
    expect(chunkChanges(rows.slice(0, 0))).toEqual([]);
  });

  it('源文件哈希与书名随记录读回（D-123）', () => {
    const out = parsePack({
      v: 1,
      deviceId: 'd',
      changes: [rec({ fileHash: 'abc123', docTitle: '荀子' })],
    });
    expect(out.pack?.changes[0]).toMatchObject({ fileHash: 'abc123', docTitle: '荀子' });
  });

  it('旧包没有这两项也照常读回，不因为缺字段丢记录', () => {
    const out = parsePack({ v: 1, deviceId: 'd', changes: [rec()] });
    expect(out.pack?.changes).toHaveLength(1);
    expect(out.pack?.changes[0]?.fileHash).toBeUndefined();
    expect(out.pack?.changes[0]?.docTitle).toBeUndefined();
  });

  it('空串的哈希与书名不写进记录', () => {
    const out = parsePack({ v: 1, deviceId: 'd', changes: [{ ...rec(), fileHash: '', docTitle: '' }] });
    expect(out.pack?.changes[0]?.fileHash).toBeUndefined();
    expect(out.pack?.changes[0]?.docTitle).toBeUndefined();
  });
});

describe('改挂到本机的另一本书（两端各自导入同一文件，D-123）', () => {
  it('记录与 payload 的 docId 一起改', () => {
    const moved = retargetRecord(rec({ fileHash: 'abc' }), 'doc-local');
    expect(moved.docId).toBe('doc-local');
    expect((moved.payload as Glyph).docId).toBe('doc-local');
    // 其余字段原样保留
    expect(moved.entityId).toBe('g1');
    expect(moved.fileHash).toBe('abc');
  });

  it('批注同样改挂', () => {
    const moved = retargetRecord(rec({ entity: 'annotation', payload: ann() }), 'doc-local');
    expect((moved.payload as Annotation).docId).toBe('doc-local');
  });

  it('delete 记录（payload 为 null）只改记录本身', () => {
    const moved = retargetRecord(rec({ op: 'delete', payload: null }), 'doc-local');
    expect(moved.docId).toBe('doc-local');
    expect(moved.payload).toBeNull();
  });

  it('payload 不是对象时原样带回，不炸', () => {
    const moved = retargetRecord(rec({ payload: 'oops' }), 'doc-local');
    expect(moved.payload).toBe('oops');
    expect(moved.docId).toBe('doc-local');
  });

  it('改挂后仍按本机 docId 合并，冲突副本照常生成', () => {
    const moved = retargetRecord(rec({ entity: 'annotation', payload: ann({ updatedAt: 3000 }) }), 'doc-local');
    const out = mergeAnnotations([ann({ docId: 'doc-local', updatedAt: 2000 })], [moved]);
    expect(out.upserts).toHaveLength(1);
    expect(out.upserts[0]?.docId).toBe('doc-local');
  });
});

describe('清单合并', () => {
  const local: SyncManifest = { v: 1, devices: [{ id: 'a', name: 'A', lastSeq: 5, updatedAt: 100 }] };

  it('按设备 id 取并集，游标各取较大者（不互相覆盖）', () => {
    const remote: SyncManifest = {
      v: 1,
      devices: [
        { id: 'a', name: 'A', lastSeq: 9, updatedAt: 50 },
        { id: 'b', name: 'B', lastSeq: 2, updatedAt: 300 },
      ],
    };
    const out = mergeManifest(local, remote);
    expect(out.devices.map((d) => d.id)).toEqual(['a', 'b']);
    expect(out.devices[0]).toMatchObject({ lastSeq: 9, updatedAt: 100 });
    expect(out.devices[1]).toMatchObject({ lastSeq: 2, updatedAt: 300 });
  });

  it('坏清单退化为空清单，不抛错', () => {
    expect(parseManifest(null).devices).toEqual([]);
    expect(parseManifest({ devices: [{ id: '' }, { id: 'x', lastSeq: 'nope' }] }).devices).toEqual([
      { id: 'x', name: 'x', lastSeq: 0, updatedAt: 0 },
    ]);
  });

  it('写自己的游标时替换而不是追加', () => {
    const out = upsertManifestDevice(local, { id: 'a', name: '甲', lastSeq: 12 }, 999);
    expect(out.devices).toHaveLength(1);
    expect(out.devices[0]).toMatchObject({ id: 'a', lastSeq: 12, updatedAt: 999 });
  });
});

describe('字形合并（状态优先级 + rev）', () => {
  it('本地没有就收下', () => {
    const out = mergeGlyphs([], [rec()]);
    expect(out.apply).toHaveLength(1);
    expect(out.dropped).toBe(0);
  });

  it('对方 rev 更高则胜出', () => {
    const out = mergeGlyphs([glyph({ rev: 1 })], [rec({ payload: glyph({ rev: 3, text: '乙' }) })]);
    expect(out.apply[0]?.text).toBe('乙');
    expect(out.merged[0]?.rev).toBe(3);
  });

  it('对方 rev 更低则不动本地', () => {
    const out = mergeGlyphs([glyph({ rev: 4 })], [rec({ payload: glyph({ rev: 2 }) })]);
    expect(out.apply).toEqual([]);
  });

  it('人工 confirmed 不会被另一端更高的 rev 的 draft 覆盖', () => {
    const mine = glyph({ state: 'confirmed', rev: 1 });
    const remote = glyph({ state: 'draft', rev: 9, text: 'OCR 草稿' });
    const out = mergeGlyphs([mine], [rec({ payload: remote })]);
    expect(out.apply).toEqual([]);
    expect(out.merged[0]?.state).toBe('confirmed');
  });

  it('坏 payload 丢这一条并计数', () => {
    const out = mergeGlyphs([], [rec({ payload: { id: 'x' } })]);
    expect(out.apply).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it('同一批跑两遍结果一致（幂等）', () => {
    const first = mergeGlyphs([glyph({ rev: 1 })], [rec({ payload: glyph({ rev: 2 }) })]);
    const second = mergeGlyphs(first.merged, [rec({ payload: glyph({ rev: 2 }) })]);
    expect(second.apply).toEqual([]);
  });

  it('内容相同只是来源不同 → 不写回（防两端打乒乓）', () => {
    const mine = glyph({ rev: 3, deviceId: 'dev-a' });
    const remote = glyph({ rev: 3, deviceId: 'dev-b' });
    expect(mergeGlyphs([mine], [rec({ payload: remote })]).apply).toEqual([]);
  });

  it('批注记录不会混进字形合并', () => {
    const out = mergeGlyphs([], [rec({ entity: 'annotation', payload: ann() })]);
    expect(out.apply).toEqual([]);
  });
});

describe('批注合并', () => {
  const annRec = (patch: Partial<ChangeRecord> = {}) =>
    rec({ entity: 'annotation', entityId: 'a1', rev: 2000, payload: ann(), ...patch });

  it('本地没有就收下', () => {
    const out = mergeAnnotations([], [annRec()]);
    expect(out.upserts).toHaveLength(1);
    expect(out.removals).toEqual([]);
  });

  it('更新的覆盖旧的', () => {
    const out = mergeAnnotations([ann({ updatedAt: 1000 })], [annRec({ payload: ann({ noteMd: '新' }) })]);
    expect(out.upserts[0]?.noteMd).toBe('新');
  });

  it('更旧的被忽略', () => {
    const out = mergeAnnotations([ann({ updatedAt: 3000 })], [annRec({ payload: ann({ noteMd: '旧' }) })]);
    expect(out.upserts).toEqual([]);
  });

  it('同刻同内容视为无变化', () => {
    const out = mergeAnnotations([ann()], [annRec()]);
    expect(out.upserts).toEqual([]);
    expect(out.conflicts).toBe(0);
  });

  it('同刻不同内容 → 保留本地并生成冲突副本', () => {
    const out = mergeAnnotations([ann({ noteMd: '我的' })], [annRec({ payload: ann({ noteMd: '他的' }) })]);
    expect(out.upserts).toHaveLength(1);
    expect(out.upserts[0]?.id).toBe(conflictCopyId('a1', 'dev-b'));
    expect(out.upserts[0]?.noteMd).toContain('他的');
    expect(out.upserts[0]?.noteMd).toContain('冲突副本');
    expect(out.conflicts).toBe(1);
  });

  it('冲突副本 id 确定性，重跑不会长出第二条', () => {
    const local = [ann({ noteMd: '我的' })];
    const first = mergeAnnotations(local, [annRec({ payload: ann({ noteMd: '他的' }) })]);
    const second = mergeAnnotations([...local, ...first.upserts], [annRec({ payload: ann({ noteMd: '他的' }) })]);
    expect(second.upserts).toEqual([]);
    expect(second.conflicts).toBe(0);
  });

  it('删除：时间戳不早于本地才删', () => {
    const out = mergeAnnotations([ann({ updatedAt: 1000 })], [annRec({ op: 'delete', rev: 1000 })]);
    expect(out.removals).toEqual(['a1']);
  });

  it('删除：本地在那之后改过则不删（内容不丢）', () => {
    const out = mergeAnnotations([ann({ updatedAt: 2000 })], [annRec({ op: 'delete', rev: 1000 })]);
    expect(out.removals).toEqual([]);
  });

  it('删本地没有的 id 不产生操作', () => {
    const out = mergeAnnotations([], [annRec({ op: 'delete' })]);
    expect(out.removals).toEqual([]);
  });

  it('坏批注丢这一条并计数', () => {
    const out = mergeAnnotations([], [annRec({ payload: { id: 'a2', docId: 'doc1' } })]);
    expect(out.upserts).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it('字形记录不会混进批注合并', () => {
    const out = mergeAnnotations([], [rec()]);
    expect(out.upserts).toEqual([]);
  });

  it('容错读回：缺类别或范围的一律不收', () => {
    expect(parseAnnotationLoose({ id: 'a', docId: 'd' })).toBeNull();
    expect(parseAnnotationLoose(ann())?.id).toBe('a1');
  });
});
