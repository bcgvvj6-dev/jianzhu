/**
 * 双平面合并规则（P4 / 方案 §9.3）。纯函数，不碰 IO —— 传输层只管搬 JSON。
 *
 * 三条规则：
 * 1. **字形**：字段级 LWW，但状态优先级先于 rev（`mergeGlyph`，D-106）。
 *    `confirmed` 是人工确认的成果，不能被另一端的 OCR `draft` 覆盖；
 *    删除用 `rejected` 表示，所以字形没有 delete 分支。
 * 2. **批注**：按 `updatedAt` 比新旧；同刻同 id 但内容不同 = 真并发，
 *    两侧都留，远端那条落成 `#c#` 副本并在正文末尾写明来源（不静默丢字）。
 * 3. **删除**：删除时间戳不早于本地更新时间才生效，否则视为「本地又改回来了」。
 *
 * 幂等是硬要求：同一批变更跑两遍不能长出第二条副本 —— 冲突副本 id 由
 * 「原 id + 来源设备」确定性生成，第二遍只会覆盖同一行。
 */
import type { Annotation } from './annotations';
import { isCategory, isScope } from './annotations';
import { glyphContentEqual, mergeGlyph, parseGlyph, type Glyph } from './glyph';
import type { ChangeRecord } from './syncPack';

export interface GlyphMergeOutcome {
  /** 合并后的全量条目（按 id 对齐） */
  merged: Glyph[];
  /** 需要写回本地的条目（新增或胜出） */
  apply: Glyph[];
  /** 解析失败的记录条数 */
  dropped: number;
}

/** 字形合并：本地为基，逐条判胜负；同一条不重复写入 */
export function mergeGlyphs(local: readonly Glyph[], incoming: readonly ChangeRecord[]): GlyphMergeOutcome {
  const byId = new Map<string, Glyph>(local.map((g) => [g.id, g]));
  const apply: Glyph[] = [];
  let dropped = 0;

  for (const rec of incoming) {
    if (rec.entity !== 'glyph' || rec.op !== 'upsert') continue;
    const remote = parseGlyph(rec.payload);
    if (!remote) {
      dropped++;
      continue;
    }
    const mine = byId.get(remote.id);
    if (!mine) {
      byId.set(remote.id, remote);
      apply.push(remote);
      continue;
    }
    // 内容相同只是来源不同：不写回。否则 A 推给 B、B 又当成新变更推回 A，两端无限打乒乓
    if (glyphContentEqual(mine, remote)) continue;
    const winner = mergeGlyph(mine, remote);
    if (winner !== mine) {
      byId.set(remote.id, winner);
      apply.push(winner);
    }
  }

  return { merged: [...byId.values()], apply, dropped };
}

/**
 * 把一条变更改挂到本机的另一本书上（D-123）。
 *
 * 两端各自导入同一个文件时 docId 必然不同，靠 `fileHash` 认亲。改挂要同时改两处：
 * 记录自己的 `docId`，以及 `payload` 里的 `docId`（合并时是从 payload 解析实体的）。
 */
export function retargetRecord(rec: ChangeRecord, docId: string): ChangeRecord {
  const payload =
    rec.payload && typeof rec.payload === 'object' && typeof (rec.payload as { docId?: unknown }).docId === 'string'
      ? { ...(rec.payload as Record<string, unknown>), docId }
      : rec.payload;
  return { ...rec, docId, payload };
}

export interface AnnotationMergeOutcome {
  /** 要写入库的批注（已含冲突副本） */
  upserts: Annotation[];
  /** 要删掉的本地 id */
  removals: string[];
  /** 本次生成的冲突副本条数 */
  conflicts: number;
  /** 解析失败的记录条数 */
  dropped: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 容错读回一条批注：坏记录丢这一条，不毁整批 */
export function parseAnnotationLoose(raw: unknown): Annotation | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || o.id === '') return null;
  if (typeof o.docId !== 'string' || o.docId === '') return null;
  if (!isCategory(o.category) || !isScope(o.scope)) return null;
  return {
    id: o.id,
    docId: o.docId,
    category: o.category,
    scope: o.scope,
    anchorJson: typeof o.anchorJson === 'string' ? o.anchorJson : '',
    quoteText: typeof o.quoteText === 'string' ? o.quoteText : '',
    noteMd: typeof o.noteMd === 'string' ? o.noteMd : '',
    createdAt: isNum(o.createdAt) ? o.createdAt : 0,
    updatedAt: isNum(o.updatedAt) ? o.updatedAt : 0,
  };
}

export function annotationContentEqual(a: Annotation, b: Annotation): boolean {
  return (
    a.category === b.category &&
    a.scope === b.scope &&
    a.anchorJson === b.anchorJson &&
    a.quoteText === b.quoteText &&
    a.noteMd === b.noteMd
  );
}

/** 冲突副本 id：确定性，保证重跑不会长出第二条 */
export function conflictCopyId(id: string, deviceId: string): string {
  const who = deviceId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'unknown';
  return `${id}#c#${who}`;
}

const CONFLICT_MARK = '> （同步冲突副本：另一端同时改过这条批注，请人工合并）';

function asConflictCopy(src: Annotation, deviceId: string): Annotation {
  return {
    ...src,
    id: conflictCopyId(src.id, deviceId),
    noteMd: src.noteMd.includes(CONFLICT_MARK) ? src.noteMd : `${src.noteMd}\n\n${CONFLICT_MARK}`,
    // 抬 1ms，避免下一轮又判成「同刻不同内容」而反复生成副本
    updatedAt: src.updatedAt + 1,
  };
}

/**
 * 批注合并。`local` 传**该文档**的批注即可（调用方按 docId 取），
 * 传全量也不会错，只是多扫一遍。
 */
export function mergeAnnotations(
  local: readonly Annotation[],
  incoming: readonly ChangeRecord[],
): AnnotationMergeOutcome {
  const byId = new Map<string, Annotation>(local.map((a) => [a.id, a]));
  const upserts: Annotation[] = [];
  const removals: string[] = [];
  let conflicts = 0;
  let dropped = 0;

  for (const rec of incoming) {
    if (rec.entity !== 'annotation') continue;

    if (rec.op === 'delete') {
      const mine = byId.get(rec.entityId);
      // 本地在那之后又改过：不删，下一次推送会把本地版本带回去（删除不生效但不会丢内容）
      if (mine && rec.rev >= mine.updatedAt) {
        byId.delete(rec.entityId);
        removals.push(rec.entityId);
      }
      continue;
    }

    const remote = parseAnnotationLoose(rec.payload);
    if (!remote) {
      dropped++;
      continue;
    }
    const mine = byId.get(remote.id);
    if (!mine) {
      byId.set(remote.id, remote);
      upserts.push(remote);
      continue;
    }
    if (remote.updatedAt > mine.updatedAt) {
      byId.set(remote.id, remote);
      upserts.push(remote);
      continue;
    }
    if (remote.updatedAt === mine.updatedAt && !annotationContentEqual(mine, remote)) {
      const copy = asConflictCopy(remote, rec.deviceId || remote.id.slice(0, 6));
      // 本地那条不动；副本落库，用户自己决定留哪句
      const prevCopy = byId.get(copy.id);
      if (!prevCopy) {
        byId.set(copy.id, copy);
        upserts.push(copy);
        conflicts++;
      }
    }
  }

  return { upserts, removals, conflicts, dropped };
}
