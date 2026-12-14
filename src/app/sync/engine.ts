/**
 * 同步引擎（P4 / 方案 §9）：拉 → 合 → 推。
 *
 * 顺序不能反：先推会把「本机还不知道别人改了什么」这件事固化下来，
 * 下一轮再拉就容易撞成假冲突。所以固定 pull → apply → push → 写清单。
 *
 * 这一层只做编排与 IO，所有判断（谁胜出、要不要留下冲突副本）都在
 * `core/syncMerge.ts` 里，纯函数有单测。传输走 `Platform.webdav`：
 * Tauri 是 Rust 的 reqwest（绕开 CORS、能带 Basic 认证），浏览器回退是 fetch（仅供本地验证）。
 */
import type { Platform } from '../../platform';
import type { ChangeRecord } from '../../core/syncPack';
import {
  MANIFEST_PATH,
  SYNC_PACK_LIMIT,
  buildPack,
  chunkChanges,
  newDeviceId,
  parseManifest,
  parsePack,
  packPath,
  upsertManifestDevice,
  type SyncManifest,
} from '../../core/syncPack';
import { mergeAnnotations, mergeGlyphs, retargetRecord } from '../../core/syncMerge';
import {
  SNAPSHOT_VERSION,
  diffDoc,
  parseSnapshot,
  pruneSnapshot,
  serializeSnapshot,
  snapshotOfDoc,
  type PushedSnapshot,
  type SnapshotDoc,
} from '../../core/syncSnapshot';
import { childNames, packSeqOf, parsePropfind } from '../../core/webdavXml';

export interface SyncConfig {
  /** 远端根目录（如 https://dav.jianguoyun.com/dav/笺注） */
  url: string;
  username: string;
  /** 自动同步：启动与回到前台时跑一次（方案 §9.5） */
  auto: boolean;
}

export const EMPTY_CONFIG: SyncConfig = { url: '', username: '', auto: false };

export interface SyncOutcome {
  ok: boolean;
  message: string;
  pushed: number;
  pulled: number;
  glyphs: number;
  annotations: number;
  conflicts: number;
  /** 远端有变更但本机没有这本书，跳过（文件面还没同步，B-093） */
  skippedDocs: number;
  /** 被跳过的书名，给用户一句可执行的提示而不是一个数字（D-123） */
  skippedTitles: string[];
  /** 日志里丢了、本轮靠全量比对补记的条数（B-092） */
  backfilled: number;
}

const CONFIG_KEY = 'config';
const PASSWORD_KEY = 'password';
const CURSOR_KEY = 'pulled';
const LAST_AT_KEY = 'last_sync_at';
const DEVICE_ID_KEY = 'device_id';
const SNAPSHOT_KEY = 'pushed_snapshot';

const joinUrl = (base: string, rel: string) => `${base.replace(/\/+$/, '')}/${rel}`.replace(/([^:])\/{2,}/g, '$1/');

/** 设备名只在清单里给人看，取不到就退回设备号 */
export function deviceLabel(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return '本机';
}

export async function loadConfig(platform: Platform): Promise<{ config: SyncConfig; hasPassword: boolean }> {
  const raw = await platform.getSyncValue(CONFIG_KEY);
  let config = EMPTY_CONFIG;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<SyncConfig>;
      config = {
        url: typeof parsed.url === 'string' ? parsed.url : '',
        username: typeof parsed.username === 'string' ? parsed.username : '',
        auto: parsed.auto === true,
      };
    } catch {
      config = EMPTY_CONFIG;
    }
  }
  const password = await platform.secretGet(PASSWORD_KEY);
  return { config, hasPassword: typeof password === 'string' && password !== '' };
}

/** 保存配置；`password === null` 表示「这次不改密码」 */
export async function saveConfig(
  platform: Platform,
  config: SyncConfig,
  password?: string | null,
): Promise<void> {
  await platform.setSyncValue(CONFIG_KEY, JSON.stringify(config));
  if (password === undefined || password === null) return;
  if (password === '') await platform.secretDelete(PASSWORD_KEY);
  else await platform.secretSet(PASSWORD_KEY, password);
}

interface Ctx {
  platform: Platform;
  config: SyncConfig;
  password: string;
  deviceId: string;
}

async function dav(
  ctx: Ctx,
  method: 'GET' | 'PUT' | 'DELETE' | 'PROPFIND' | 'MKCOL',
  rel: string,
  body?: string,
): Promise<{ status: number; body: string }> {
  return ctx.platform.webdav({
    method,
    url: joinUrl(ctx.config.url, rel),
    username: ctx.config.username || undefined,
    password: ctx.password || undefined,
    body,
    headers: method === 'PROPFIND' ? { Depth: '1' } : undefined,
  });
}

function statusText(status: number): string {
  if (status === 401 || status === 403) return '账号或密码不对（也可能是应用专用密码没生效）';
  if (status === 404) return '地址不对：远端找不到这个目录';
  if (status === 507) return '远端空间不足';
  if (status === 429 || status === 503) return '服务器忙，稍后再试';
  return `服务器返回 ${status}`;
}

async function ensureDirs(ctx: Ctx): Promise<void> {
  for (const rel of ['state', 'state/changes', `state/changes/${ctx.deviceId}`]) {
    const res = await dav(ctx, 'MKCOL', rel);
    // 201 新建；405/301 已存在；409 父目录还没建好（顺序建，正常不会出现）
    if (res.status >= 400 && res.status !== 405 && res.status !== 409 && res.status !== 301) {
      throw new Error(`建目录 ${rel} 失败：${statusText(res.status)}`);
    }
  }
}

async function readManifest(ctx: Ctx): Promise<SyncManifest> {
  const res = await dav(ctx, 'GET', MANIFEST_PATH);
  if (res.status === 404) return { v: 1, devices: [] };
  if (res.status !== 200) throw new Error(`读清单失败：${statusText(res.status)}`);
  try {
    return parseManifest(JSON.parse(res.body));
  } catch {
    // 清单坏了不该阻断同步：当成空清单重新写回去
    return { v: 1, devices: [] };
  }
}

async function loadCursors(ctx: Ctx): Promise<Record<string, number>> {
  const raw = await ctx.platform.getSyncValue(CURSOR_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

interface PullResult {
  changes: ChangeRecord[];
  packs: number;
  cursors: Record<string, number>;
}

async function pull(ctx: Ctx): Promise<PullResult> {
  const cursors = await loadCursors(ctx);
  const changes: ChangeRecord[] = [];
  let packs = 0;

  const list = await dav(ctx, 'PROPFIND', 'state/changes');
  if (list.status === 404) return { changes, packs, cursors };
  if (list.status >= 400) throw new Error(`列设备目录失败：${statusText(list.status)}`);

  const devices = childNames(parsePropfind(list.body), 'changes')
    .filter((e) => e.isDir && e.name !== ctx.deviceId)
    .map((e) => e.name);

  for (const device of devices) {
    const dir = `state/changes/${device}`;
    const res = await dav(ctx, 'PROPFIND', dir);
    if (res.status >= 400) continue;
    const since = cursors[device] ?? 0;
    const seqs = childNames(parsePropfind(res.body), device)
      .filter((e) => !e.isDir)
      .map((e) => packSeqOf(e.name))
      .filter((n): n is number => n !== null && n > since)
      .sort((a, b) => a - b);

    for (const seq of seqs) {
      const file = await dav(ctx, 'GET', packPath(device, seq));
      if (file.status !== 200) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(file.body);
      } catch {
        continue;
      }
      const { pack } = parsePack(raw);
      if (!pack) continue;
      changes.push(...pack.changes);
      packs++;
      // 游标逐包推进：中途失败时下一轮只补没读到的那些
      cursors[device] = seq;
    }
  }

  return { changes, packs, cursors };
}

interface ApplyResult {
  glyphs: number;
  annotations: number;
  conflicts: number;
  skippedDocs: number;
  /** 被跳过的书名（对端看到的），用于给出可执行的提示 */
  skippedTitles: string[];
  /** 真正落地到本机的变更（docId 已改挂成本机的），供 noteApplied 记账 */
  touched: ChangeRecord[];
}
async function apply(ctx: Ctx, changes: readonly ChangeRecord[]): Promise<ApplyResult> {
  const docs = await ctx.platform.listDocuments();
  const known = new Set(docs.map((d) => d.id));
  // 两端各自导入同一本书时 docId 不同：按源文件哈希认亲（D-123）
  const byHash = new Map(docs.filter((d) => d.fileHash).map((d) => [d.fileHash, d.id]));
  const glyphRecords: ChangeRecord[] = [];
  const annRecords: ChangeRecord[] = [];
  const skipped = new Set<string>();
  const skippedTitles: string[] = [];
  const touched: ChangeRecord[] = [];
  let glyphs = 0;
  let annotations = 0;
  let conflicts = 0;

  for (const rec of changes) {
    if (known.has(rec.docId)) {
      touched.push(rec);
      (rec.entity === 'glyph' ? glyphRecords : annRecords).push(rec);
      continue;
    }
    const local = rec.fileHash ? byHash.get(rec.fileHash) : undefined;
    if (local) {
      const moved = retargetRecord(rec, local);
      touched.push(moved);
      (moved.entity === 'glyph' ? glyphRecords : annRecords).push(moved);
      continue;
    }
    if (!skipped.has(rec.docId)) {
      skipped.add(rec.docId);
      skippedTitles.push(rec.docTitle ?? rec.docId);
    }
  }

  const byDoc = new Map<string, ChangeRecord[]>();
  for (const rec of glyphRecords) {
    const list = byDoc.get(rec.docId) ?? [];
    list.push(rec);
    byDoc.set(rec.docId, list);
  }
  for (const [docId, records] of byDoc) {
    const local = await ctx.platform.listGlyphs(docId);
    const { apply: winners } = mergeGlyphs(local, records);
    if (winners.length > 0) await ctx.platform.importGlyphs(winners);
    glyphs += winners.length;
  }

  const annByDoc = new Map<string, ChangeRecord[]>();
  for (const rec of annRecords) {
    const list = annByDoc.get(rec.docId) ?? [];
    list.push(rec);
    annByDoc.set(rec.docId, list);
  }
  for (const [docId, records] of annByDoc) {
    const local = await ctx.platform.listAnnotations(docId);
    const out = mergeAnnotations(local, records);
    if (out.upserts.length > 0 || out.removals.length > 0) {
      await ctx.platform.importAnnotations(out.upserts, out.removals);
    }
    annotations += out.upserts.length + out.removals.length;
    conflicts += out.conflicts;
  }

  return { glyphs, annotations, conflicts, skippedDocs: skipped.size, skippedTitles, touched };
}

interface Reconciled {
  snapshot: PushedSnapshot;
  backfilled: number;
}

/**
 * 用本机真值校验 change_log（B-092）。
 *
 * 日志写失败是静默的，丢一条就永久少推一条，而且不会报错。这里拿「上次推出去的状态」
 * 快照跟本机现状比，把缺的 upsert / delete 补回日志，随后照常由 push 推出去。
 * **必须跑在拉取之前**：若放在落地之后，刚拉回来的那些条目在快照里还没有，
 * 会被判成「本机多出来的」又推回给对端，两端开始打乒乓。
 */
async function reconcile(ctx: Ctx): Promise<Reconciled> {
  const docs = await ctx.platform.listDocuments();
  const saved = parseSnapshot(await ctx.platform.getSyncValue(SNAPSHOT_KEY));
  const records: ChangeRecord[] = [];
  const next: PushedSnapshot = saved
    ? { v: SNAPSHOT_VERSION, docs: { ...saved.docs } }
    : { v: SNAPSHOT_VERSION, docs: {} };

  for (const doc of docs) {
    const glyphs = await ctx.platform.listGlyphs(doc.id);
    const annotations = await ctx.platform.listAnnotations(doc.id);
    const prev: SnapshotDoc | undefined = saved?.docs[doc.id];
    next.docs[doc.id] = snapshotOfDoc(glyphs, annotations);
    // 从没写过快照（首次同步）或这本书第一次进快照：只能采信现状当基线，
    // 否则第一次同步会把整库当成「日志漏记」重推一遍
    if (prev) records.push(...diffDoc(doc.id, { glyphs, annotations }, prev));
  }

  const backfilled = records.length > 0 ? await ctx.platform.backfillChanges(records) : 0;
  return { snapshot: pruneSnapshot(next, docs.map((d) => d.id)), backfilled };
}

/**
 * 落地之后，把受影响的书重新记进快照。
 *
 * 这一笔不能省：拉回来的条目与合并时生成的冲突副本都已经是本机真值，
 * 但快照里还没有 —— 不记的话下一轮 reconcile 会把它们判成「漏记」推回对端。
 */
async function noteApplied(
  ctx: Ctx,
  snapshot: PushedSnapshot,
  changes: readonly ChangeRecord[],
): Promise<PushedSnapshot> {
  const touched = [...new Set(changes.map((c) => c.docId))].filter((id) => id in snapshot.docs);
  if (touched.length === 0) return snapshot;
  const next: PushedSnapshot = { v: SNAPSHOT_VERSION, docs: { ...snapshot.docs } };
  for (const docId of touched) {
    const glyphs = await ctx.platform.listGlyphs(docId);
    const annotations = await ctx.platform.listAnnotations(docId);
    next.docs[docId] = snapshotOfDoc(glyphs, annotations);
  }
  return next;
}

async function push(ctx: Ctx): Promise<{ count: number; lastSeq: number }> {
  // 包里带上源文件哈希与书名：对端靠哈希认「同一本书」，跳过的书也能报出名字（D-123）
  const docs = await ctx.platform.listDocuments();
  const meta = new Map(docs.map((d) => [d.id, { fileHash: d.fileHash, docTitle: d.title }]));
  let count = 0;
  let lastSeq = 0;
  for (;;) {
    const pending = await ctx.platform.listPendingChanges(SYNC_PACK_LIMIT);
    if (pending.length === 0) break;
    const chunks = chunkChanges(pending);
    for (const chunk of chunks) {
      const head = chunk[0]!;
      const tail = chunk[chunk.length - 1]!;
      const pack = buildPack({
        deviceId: ctx.deviceId,
        seqFrom: head.seq,
        seqTo: tail.seq,
        createdAt: Date.now(),
        // seq / synced 是本机字段，不进线格式
        changes: chunk.map((row) => ({
          entity: row.entity,
          entityId: row.entityId,
          docId: row.docId,
          rev: row.rev,
          op: row.op,
          payload: row.payload,
          createdAt: row.createdAt,
          deviceId: row.deviceId,
          ...meta.get(row.docId),
        })),
      });
      const res = await dav(ctx, 'PUT', packPath(ctx.deviceId, tail.seq), JSON.stringify(pack));
      if (res.status >= 400) throw new Error(`推送失败：${statusText(res.status)}`);
      await ctx.platform.markChangesSynced(chunk.map((c) => c.seq));
      count += chunk.length;
      lastSeq = Math.max(lastSeq, tail.seq);
    }
  }
  return { count, lastSeq };
}

async function writeManifest(ctx: Ctx, remote: SyncManifest, lastSeq: number): Promise<void> {
  const next = upsertManifestDevice(remote, {
    id: ctx.deviceId,
    name: deviceLabel(),
    lastSeq,
  });
  await dav(ctx, 'PUT', MANIFEST_PATH, JSON.stringify(next));
}

/** 「测一下通不通」：连根目录 PROPFIND 一次即可，不必写任何东西 */
export async function testConnection(
  platform: Platform,
  config: SyncConfig,
  password: string,
): Promise<{ ok: boolean; message: string }> {
  if (!config.url.trim()) return { ok: false, message: '先填 WebDAV 地址' };
  try {
    const res = await platform.webdav({
      method: 'PROPFIND',
      url: config.url.replace(/\/+$/, '') + '/',
      username: config.username || undefined,
      password: password || undefined,
      headers: { Depth: '0' },
    });
    if (res.status === 207 || res.status === 200) return { ok: true, message: '连得上，账号也有效' };
    if (res.status === 401 || res.status === 403) return { ok: false, message: statusText(res.status) };
    if (res.status === 404) return { ok: false, message: '这个地址上没有 WebDAV 服务（404）' };
    if (res.status === 405) return { ok: false, message: '地址能连上，但对方不是 WebDAV（不支持 PROPFIND）' };
    return { ok: false, message: statusText(res.status) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function lastSyncAt(platform: Platform): Promise<number | null> {
  const raw = await platform.getSyncValue(LAST_AT_KEY);
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : null;
}

/** 跑一轮同步。任何一步失败都整体回报，并把已推进的游标落库（不重推已成的包） */
export async function runSync(platform: Platform, config?: SyncConfig, password?: string): Promise<SyncOutcome> {
  const empty: SyncOutcome = {
    ok: false,
    message: '',
    pushed: 0,
    pulled: 0,
    glyphs: 0,
    annotations: 0,
    conflicts: 0,
    skippedDocs: 0,
    skippedTitles: [],
    backfilled: 0,
  };
  const cfg = config ?? (await loadConfig(platform)).config;
  if (!cfg.url.trim()) return { ...empty, message: '还没设置同步地址' };
  const pass = password ?? (await platform.secretGet(PASSWORD_KEY)) ?? '';
  let deviceId = (await platform.getSyncValue(DEVICE_ID_KEY)) ?? '';
  // 从没写过变更的机器还没有设备号：这里补一个，别让用户先去「保存设置」绕一圈
  if (!deviceId) {
    deviceId = newDeviceId();
    await platform.setSyncValue(DEVICE_ID_KEY, deviceId);
  }

  const ctx: Ctx = { platform, config: cfg, password: pass, deviceId };
  try {
    await ensureDirs(ctx);
    const manifest = await readManifest(ctx);
    // 先补记再拉取：补记要在「本机还没有对端条目」的前提下比对（见 reconcile 注释）
    const recon = await reconcile(ctx);
    const pulled = await pull(ctx);
    const applied = await apply(ctx, pulled.changes);
    const snapshot = await noteApplied(ctx, recon.snapshot, applied.touched);
    const pushed = await push(ctx);

    // 游标与时间戳落库放在推送之后：推送失败时游标已推进，下一轮不会重复拉同一批
    await platform.setSyncValue(CURSOR_KEY, JSON.stringify(pulled.cursors));
    await platform.setSyncValue(LAST_AT_KEY, String(Date.now()));
    // 快照只在推送成功后落库：推送失败时不更新，下一轮会再比对一次（重复补记是幂等的）
    await platform.setSyncValue(SNAPSHOT_KEY, serializeSnapshot(snapshot));
    await writeManifest(ctx, manifest, pushed.lastSeq).catch(() => undefined);

    const parts = [
      pushed.count > 0 ? `推出 ${pushed.count} 条` : '没有要推的',
      pulled.changes.length > 0 ? `拉回 ${pulled.changes.length} 条（字形 ${applied.glyphs} / 批注 ${applied.annotations}）` : '没有新变更',
    ];
    if (recon.backfilled > 0) parts.push(`日志缺失 ${recon.backfilled} 条已补记`);
    if (applied.conflicts > 0) parts.push(`其中 ${applied.conflicts} 条冲突已留副本`);
    if (applied.skippedDocs > 0) {
      const names = applied.skippedTitles.slice(0, 3).map((t) => `《${t}》`).join('');
      const more = applied.skippedTitles.length > 3 ? ` 等 ${applied.skippedTitles.length} 本` : '';
      parts.push(`本机没有 ${names}${more}，导入同一文件后即可合并`);
    }
    return {
      ok: true,
      message: parts.join('，'),
      pushed: pushed.count,
      pulled: pulled.changes.length,
      glyphs: applied.glyphs,
      annotations: applied.annotations,
      conflicts: applied.conflicts,
      skippedDocs: applied.skippedDocs,
      skippedTitles: applied.skippedTitles,
      backfilled: recon.backfilled,
    };
  } catch (err) {
    return { ...empty, message: err instanceof Error ? err.message : String(err) };
  }
}
