/**
 * 同步「状态面」的线格式（P4 / 方案 §9.2、§9.3）。
 *
 * 远端目录长这样：
 * ```
 * state/manifest.json                      设备清单与各自游标
 * state/changes/<deviceId>/<seqTo>.json    每设备一串增量包，互不覆盖
 * ```
 * 为什么按设备分目录：两台设备同时改同一本书，谁也不必抢同一个文件。
 * 拉取方各自合并，合并规则在 `syncMerge.ts`（纯函数、可单测），
 * 传输层只负责把 JSON 搬过去 —— 这样换传输协议不必动合并逻辑。
 *
 * 包里**不带本地 seq**：seq 只在本机 change_log 里有意义，推上去只在文件名里用一次。
 */
import type { Glyph } from './glyph';
import type { Annotation } from './annotations';

/** 线格式版本；不兼容时整包丢弃并发一条可读原因，绝不半途合并 */
export const SYNC_VERSION = 1;

export type SyncEntity = 'glyph' | 'annotation';

/** 一条变更（payload 为实体全量快照；delete 时为 null） */
export interface ChangeRecord {
  entity: SyncEntity;
  entityId: string;
  /** 归属文档：拉回来要知道写进哪本书；书不在本机就跳过并计数 */
  docId: string;
  /** 源文件的 sha256（导入时算的整串 hex）：两端各自导入同一本书时 docId 不同，靠它认亲（D-123） */
  fileHash?: string;
  /** 源端看到的书名：跳过时给人看的一句话，而不是一个数字 */
  docTitle?: string;
  /** 实体自身的修订序号（glyph 用 rev，批注用 updatedAt），合并靠它比新旧 */
  rev: number;
  op: 'upsert' | 'delete';
  payload: unknown;
  createdAt: number;
  deviceId: string;
}

export interface ChangePack {
  v: number;
  deviceId: string;
  /** 包里最小 / 最大的本地 seq，仅供排错与「已推到哪里」自查 */
  seqFrom: number;
  seqTo: number;
  createdAt: number;
  changes: ChangeRecord[];
}

/** change_log 表一行：`seq` 只在本机有意义（远端包里不带） */
export interface ChangeRow extends ChangeRecord {
  seq: number;
  synced: boolean;
}

export interface ManifestDevice {
  id: string;
  /** 人读名（平台 + 主机名），只在设置面板里显示 */
  name: string;
  /** 该设备已写出的最大 seq */
  lastSeq: number;
  /** 该设备最后一次写包的时间 */
  updatedAt: number;
}

export interface SyncManifest {
  v: number;
  devices: ManifestDevice[];
}

export const MANIFEST_PATH = 'state/manifest.json';

/** 设备目录：`deviceId` 只允许安全字符，避免拼出越界路径 */
export function deviceDir(deviceId: string): string {
  return `state/changes/${safeSegment(deviceId)}`;
}

/** 包文件名：seq 补零到 12 位，保证按字典序 = 按时间序 */
export function packPath(deviceId: string, seqTo: number): string {
  return `${deviceDir(deviceId)}/${String(Math.max(0, Math.floor(seqTo))).padStart(12, '0')}.json`;
}

/** 设备 id：时间前缀 + 随机，便于人读排查，也保证碰撞概率可忽略 */
export function newDeviceId(now = Date.now(), rand = Math.random): string {
  const tail = Math.floor(rand() * 0x100000000)
    .toString(16)
    .padStart(8, '0');
  return `d${now.toString(36)}${tail}`;
}

function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '');
  return cleaned === '' ? 'unknown' : cleaned;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

export function isSyncEntity(v: unknown): v is SyncEntity {
  return v === 'glyph' || v === 'annotation';
}

/**
 * 读回一条变更：坏记录单独丢掉并计数，不让一条脏数据毁掉整包。
 * `payload` 不在这里解析成实体 —— glyph 与 annotation 各有自己的容错解析器，
 * 交给 `syncMerge` 用同一份判据，避免两处标准不一致。
 */
export function parseChangeRecord(raw: unknown): ChangeRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!isSyncEntity(o.entity)) return null;
  if (!isStr(o.entityId) || o.entityId === '') return null;
  if (!isStr(o.docId)) return null;
  if (!isNum(o.rev)) return null;
  if (o.op !== 'upsert' && o.op !== 'delete') return null;
  return {
    entity: o.entity,
    entityId: o.entityId,
    docId: o.docId,
    rev: o.rev,
    op: o.op,
    payload: o.op === 'delete' ? null : (o.payload ?? null),
    createdAt: isNum(o.createdAt) ? o.createdAt : 0,
    deviceId: isStr(o.deviceId) ? o.deviceId : '',
    // 旧包（没有这两项）照常读回，只是认不出「同一本书」——不因为缺字段丢整条
    ...(isStr(o.fileHash) && o.fileHash !== '' ? { fileHash: o.fileHash } : {}),
    ...(isStr(o.docTitle) && o.docTitle !== '' ? { docTitle: o.docTitle } : {}),
  };
}

export interface ParsedPack {
  pack: ChangePack | null;
  /** 整包不可用时的原因（版本不符 / 结构坏） */
  error?: string;
  /** 坏记录条数（包仍可用） */
  dropped: number;
}

/** 读回一个包：版本不符直接拒绝（宁可丢包，也不半懂地合并） */
export function parsePack(raw: unknown): ParsedPack {
  if (!raw || typeof raw !== 'object') return { pack: null, error: '不是对象', dropped: 0 };
  const o = raw as Record<string, unknown>;
  if (o.v !== SYNC_VERSION) return { pack: null, error: `版本不符（期望 ${SYNC_VERSION}，收到 ${String(o.v)}）`, dropped: 0 };
  if (!isStr(o.deviceId) || o.deviceId === '') return { pack: null, error: '缺少 deviceId', dropped: 0 };
  if (!Array.isArray(o.changes)) return { pack: null, error: '缺少 changes', dropped: 0 };
  const changes: ChangeRecord[] = [];
  let dropped = 0;
  for (const item of o.changes) {
    const rec = parseChangeRecord(item);
    if (rec) changes.push(rec);
    else dropped++;
  }
  return {
    pack: {
      v: SYNC_VERSION,
      deviceId: o.deviceId,
      seqFrom: isNum(o.seqFrom) ? o.seqFrom : 0,
      seqTo: isNum(o.seqTo) ? o.seqTo : 0,
      createdAt: isNum(o.createdAt) ? o.createdAt : 0,
      changes,
    },
    dropped,
  };
}

export function buildPack(input: Omit<ChangePack, 'v'>): ChangePack {
  return { v: SYNC_VERSION, ...input };
}

/** 空清单是合法起点：远端第一次被同步时还没有 manifest.json */
export function parseManifest(raw: unknown): SyncManifest {
  if (!raw || typeof raw !== 'object') return { v: SYNC_VERSION, devices: [] };
  const o = raw as Record<string, unknown>;
  const devices: ManifestDevice[] = [];
  if (Array.isArray(o.devices)) {
    for (const item of o.devices) {
      if (!item || typeof item !== 'object') continue;
      const d = item as Record<string, unknown>;
      if (!isStr(d.id) || d.id === '') continue;
      devices.push({
        id: d.id,
        name: isStr(d.name) ? d.name : d.id,
        lastSeq: isNum(d.lastSeq) ? d.lastSeq : 0,
        updatedAt: isNum(d.updatedAt) ? d.updatedAt : 0,
      });
    }
  }
  return { v: SYNC_VERSION, devices };
}

/**
 * 清单合并：按设备 id 取并集，`lastSeq` 与 `updatedAt` 各取较大者。
 * 不做「后写覆盖」——两台设备各自推进游标是常态，谁覆盖谁都会让一方重推。
 */
export function mergeManifest(local: SyncManifest, remote: SyncManifest): SyncManifest {
  const byId = new Map<string, ManifestDevice>();
  for (const d of [...local.devices, ...remote.devices]) {
    const prev = byId.get(d.id);
    if (!prev) {
      byId.set(d.id, { ...d });
      continue;
    }
    byId.set(d.id, {
      id: d.id,
      name: prev.name || d.name,
      lastSeq: Math.max(prev.lastSeq, d.lastSeq),
      updatedAt: Math.max(prev.updatedAt, d.updatedAt),
    });
  }
  return { v: SYNC_VERSION, devices: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)) };
}

/** 本机在清单里的那一项（不存在时补一条） */
export function upsertManifestDevice(
  manifest: SyncManifest,
  self: { id: string; name: string; lastSeq: number },
  now = Date.now(),
): SyncManifest {
  const others = manifest.devices.filter((d) => d.id !== self.id);
  return {
    v: SYNC_VERSION,
    devices: [
      ...others,
      { id: self.id, name: self.name || self.id, lastSeq: self.lastSeq, updatedAt: now },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** 实体快照 → 变更记录（glyph 用自身 rev，批注用 updatedAt；deviceId 由写入方补） */
export function glyphChange(glyph: Glyph): ChangeRecord {
  return {
    entity: 'glyph',
    entityId: glyph.id,
    docId: glyph.docId,
    rev: glyph.rev,
    op: 'upsert',
    payload: glyph,
    createdAt: glyph.updatedAt,
    deviceId: glyph.deviceId,
  };
}

export function annotationChange(annotation: Annotation, op: 'upsert' | 'delete' = 'upsert'): ChangeRecord {
  return {
    entity: 'annotation',
    entityId: annotation.id,
    docId: annotation.docId,
    rev: annotation.updatedAt,
    op,
    payload: op === 'delete' ? null : annotation,
    createdAt: annotation.updatedAt,
    deviceId: '',
  };
}

/**
 * 待推记录 → 包。`seqTo` 取最后一条 seq；空数组返回 null（没有要推的就不写空包）。
 * 分片由调用方按 `SYNC_PACK_LIMIT` 切，避免一个包几 MB 把 WebDAV 拖死。
 */
export const SYNC_PACK_LIMIT = 300;

export function chunkChanges(rows: readonly (ChangeRecord & { seq: number })[]): (ChangeRecord & { seq: number })[][] {
  const out: (ChangeRecord & { seq: number })[][] = [];
  for (let i = 0; i < rows.length; i += SYNC_PACK_LIMIT) out.push(rows.slice(i, i + SYNC_PACK_LIMIT));
  return out;
}
