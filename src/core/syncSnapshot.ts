/**
 * 「上次推出去的状态」快照（B-092 兜底）。
 *
 * 为什么需要这一层：`change_log` 是加速器不是真值 —— 平台层写日志失败是**静默**的
 * （批注落库才是用户要的，日志丢一条最多是那一轮没推出去）。丢了一条就永久少推一条，
 * 另一端永远差那一笔，而且没有任何东西会报错。这里补的就是这一块：
 * 存一份「本机认为远端已知的最新状态」，同步时拿本机真值跟它比，差的补回日志。
 *
 * 只存数字，不存内容：每个实体一个「新旧判据」（字形 rev、批注 updatedAt）。
 * 一个上千条字形的页也只占几 KB，比再存一份全量实体便宜得多。
 *
 * 三条判断：
 * - 本机有、快照里没有或更旧 → 补一条 upsert（丢的那一笔）
 * - 快照里有、本机没了 → 补一条 delete（删除记录同样可能被丢）
 * - 本机与快照一致 → 什么都不做（绝大多数情况，保证不重复推）
 */
import type { Annotation } from './annotations';
import type { Glyph } from './glyph';
import type { ChangeRecord } from './syncPack';

export const SNAPSHOT_VERSION = 1;

/** 一本书的基线：`g` 字形 id → rev，`a` 批注 id → updatedAt */
export interface SnapshotDoc {
  g: Record<string, number>;
  a: Record<string, number>;
}

export interface PushedSnapshot {
  v: number;
  docs: Record<string, SnapshotDoc>;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function readMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key !== '' && isNum(value)) out[key] = value;
  }
  return out;
}

/**
 * 读回快照。**返回 null 表示「从没写过」**，与「写过但是空的」分开：
 * 前者只能采信本机现状当基线（否则第一次同步会把整库当成漏记的重推一遍），
 * 后者说明远端确实什么都不知道，该补。
 */
export function parseSnapshot(raw: string | null): PushedSnapshot | null {
  if (raw === null || raw === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // 快照坏了按「从没写过」处理：宁可漏一轮兜底，也不要拿半个快照把整库重推
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const o = parsed as Record<string, unknown>;
  if (o.v !== SNAPSHOT_VERSION) return null;
  const docs: Record<string, SnapshotDoc> = {};
  if (o.docs && typeof o.docs === 'object') {
    for (const [docId, value] of Object.entries(o.docs as Record<string, unknown>)) {
      if (docId === '' || !value || typeof value !== 'object') continue;
      const d = value as Record<string, unknown>;
      docs[docId] = { g: readMap(d.g), a: readMap(d.a) };
    }
  }
  return { v: SNAPSHOT_VERSION, docs };
}

/** 本机现状 → 一本书的基线 */
export function snapshotOfDoc(glyphs: readonly Glyph[], annotations: readonly Annotation[]): SnapshotDoc {
  const doc: SnapshotDoc = { g: {}, a: {} };
  for (const g of glyphs) doc.g[g.id] = g.rev;
  for (const a of annotations) doc.a[a.id] = a.updatedAt;
  return doc;
}

/**
 * 与基线比对，产出应该补进日志的变更。`now` 只用于 delete 记录的 createdAt。
 *
 * 字形**不产生 delete**：字形没有删除态，取消一个字是写成 `rejected`（D-106），
 * 而 `mergeGlyphs` 只认 upsert。快照里多出来的字形 id 直接丢掉即可。
 */
export function diffDoc(
  docId: string,
  local: { glyphs: readonly Glyph[]; annotations: readonly Annotation[] },
  snap: SnapshotDoc,
  now = Date.now(),
): ChangeRecord[] {
  const out: ChangeRecord[] = [];

  for (const g of local.glyphs) {
    const known = snap.g[g.id];
    if (known !== undefined && known >= g.rev) continue;
    out.push({
      entity: 'glyph',
      entityId: g.id,
      docId,
      rev: g.rev,
      op: 'upsert',
      payload: g,
      createdAt: g.updatedAt,
      deviceId: g.deviceId,
    });
  }

  for (const a of local.annotations) {
    const known = snap.a[a.id];
    if (known !== undefined && known >= a.updatedAt) continue;
    out.push({
      entity: 'annotation',
      entityId: a.id,
      docId,
      rev: a.updatedAt,
      op: 'upsert',
      payload: a,
      createdAt: a.updatedAt,
      deviceId: '',
    });
  }

  // 本机已经没有的批注：补一条删除。rev 取「我们最后见到它的时间 + 1」——
  // 不用 now，是因为真正的删除时刻已经丢了；用 now 会把对端在那之后的新改动一起删掉。
  // 对端没再改过（updatedAt = known）时这条删除生效，改过就保内容、让对端赢。
  const alive = new Set(local.annotations.map((a) => a.id));
  for (const [id, known] of Object.entries(snap.a)) {
    if (alive.has(id)) continue;
    out.push({
      entity: 'annotation',
      entityId: id,
      docId,
      rev: known + 1,
      op: 'delete',
      payload: null,
      createdAt: now,
      deviceId: '',
    });
  }

  return out;
}

export function serializeSnapshot(snapshot: PushedSnapshot): string {
  return JSON.stringify(snapshot);
}

/** 去掉本机已经不存在的书（删书后快照不该继续长大） */
export function pruneSnapshot(snapshot: PushedSnapshot, liveDocIds: readonly string[]): PushedSnapshot {
  const live = new Set(liveDocIds);
  const docs: Record<string, SnapshotDoc> = {};
  for (const [docId, doc] of Object.entries(snapshot.docs)) {
    if (live.has(docId)) docs[docId] = doc;
  }
  return { v: SNAPSHOT_VERSION, docs };
}
