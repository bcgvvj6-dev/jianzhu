/**
 * 阶段 11 冒烟：同步（P4）状态面往返。
 *
 * 起一个最小 WebDAV 服务（PROPFIND / MKCOL / GET / PUT / DELETE + Basic 认证 + CORS），
 * 用真实浏览器走完整链路：配地址 → 测连接 → 建批注 → 立即同步 → 服务器收到增量包
 * → 造一个「另一台设备」的包 → 再同步 → 本地批注被合并进来（含冲突副本）。
 *
 * 用法：先 npm run dev（5173），再 node scripts/smoke-sync.mjs
 */
/* eslint-disable no-undef -- 页面内的 evaluate 跑在浏览器上下文 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures += 1;
};

/* ---------------- 最小 WebDAV 服务 ---------------- */

const USER = 'reader';
const PASS = 'secret';
const BASE = '/dav/jianzhu';
/** key: 绝对路径（不带 BASE 前缀），value: { dir: true } 或 { body: string } */
const files = new Map([['', { dir: true }]]);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'OPTIONS, GET, PUT, DELETE, PROPFIND, MKCOL',
  'Access-Control-Allow-Headers': 'Authorization, Depth, Content-Type',
  'Access-Control-Max-Age': '600',
};

const send = (res, status, body = '', extra = {}) => {
  res.writeHead(status, { ...cors, ...extra });
  res.end(body);
};

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const server = createServer((req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204);

  const auth = req.headers.authorization ?? '';
  if (auth !== `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`) {
    return send(res, 401, 'auth required', { 'WWW-Authenticate': 'Basic realm="dav"' });
  }

  const rawPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  if (!rawPath.startsWith(BASE)) return send(res, 404, 'not here');
  const path = rawPath.slice(BASE.length).replace(/\/+$/, '');
  const rel = path.replace(/^\//, '');

  if (req.method === 'PROPFIND') {
    const node = files.get(rel);
    if (!node || !node.dir) return send(res, 404, 'no dir');
    const self = `${BASE}/${rel ? rel + '/' : ''}`;
    const children = [...files.keys()]
      .filter((k) => k !== rel && k.startsWith(rel === '' ? '' : rel + '/'))
      .filter((k) => !k.slice(rel === '' ? 0 : rel.length + 1).includes('/'));
    const parts = [
      `<D:response><D:href>${esc(self)}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`,
    ];
    for (const k of children) {
      const isDir = files.get(k)?.dir === true;
      parts.push(
        `<D:response><D:href>${esc(`${BASE}/${k}${isDir ? '/' : ''}`)}</D:href><D:propstat><D:prop><D:resourcetype>${
          isDir ? '<D:collection/>' : ''
        }</D:resourcetype></D:prop></D:propstat></D:response>`,
      );
    }
    return send(res, 207, `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${parts.join('')}</D:multistatus>`, {
      'Content-Type': 'application/xml; charset=utf-8',
    });
  }

  if (req.method === 'MKCOL') {
    if (files.has(rel)) return send(res, 405, 'already exists');
    const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (!files.get(parent)?.dir) return send(res, 409, 'no parent');
    files.set(rel, { dir: true });
    return send(res, 201);
  }

  if (req.method === 'PUT') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      files.set(rel, { body: Buffer.concat(chunks).toString('utf8') });
      send(res, 201);
    });
    return;
  }

  if (req.method === 'GET') {
    const node = files.get(rel);
    if (!node || node.dir) return send(res, 404, 'no file');
    return send(res, 200, node.body, { 'Content-Type': 'application/json; charset=utf-8' });
  }

  if (req.method === 'DELETE') {
    if (!files.has(rel)) return send(res, 404);
    files.delete(rel);
    return send(res, 204);
  }

  send(res, 405, 'unsupported');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const davUrl = `http://127.0.0.1:${port}${BASE}`;
console.log(`WebDAV 测试服务：${davUrl}`);

const packKeys = () => [...files.keys()].filter((k) => /^state\/changes\/[^/]+\/\d+\.json$/.test(k));

/* ---------------- 浏览器 ---------------- */

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
/** 测试服务会按预期回 404（首轮没有 manifest）与 405（目录已存在），
 *  浏览器把它们记成控制台错误；按来源地址滤掉，别让预期行为顶掉真问题。 */
const fromTestDav = (url) => typeof url === 'string' && url.includes(`127.0.0.1:${port}`);
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  if (fromTestDav(m.location()?.url)) return;
  errs.push(m.text());
});
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });

const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([join(here, '..', 'fixtures', 'fixture-A-5pages.pdf')]);
await page.waitForSelector('.book');
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page');
await page.waitForTimeout(700);

const localDoc = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.documents') || '[]')[0]);
const docId = localDoc.id;
check(typeof docId === 'string' && docId.length > 0, '夹具已导入，拿到文档 id');

/* 1. 建一条批注：手型下必须从文字上起拖 */
await page.locator('.reader__bar').getByRole('button', { name: '批注' }).click();
const pg = await page.locator('.pdf-page').first().boundingBox();
const textPt = await page.evaluate(() => {
  const span = document.querySelector('.pdf-page .textLayer span');
  if (!span) return null;
  const r = span.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
const sx = textPt ? textPt.x : pg.x + 70;
const sy = textPt ? textPt.y : pg.y + 80;
await page.mouse.move(sx, sy);
await page.mouse.down();
await page.mouse.move(pg.x + pg.width - 70, sy + 24, { steps: 8 });
await page.mouse.up();
await page.waitForSelector('.sel-menu');
await page.locator('.sel-menu__cat', { hasText: '解释' }).click();
await page.locator('.sel-menu__item', { hasText: '词句' }).click();
await page.waitForTimeout(500);

const localAnn = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.annotations') || '[]')[0]);
check(Boolean(localAnn?.id), '建了一条批注（本地）');

const pendingBefore = await page.evaluate(() => (JSON.parse(localStorage.getItem('jianzhu.sync.changes') || '[]')).length);
check(pendingBefore >= 1, `批注写入即进变更日志（${pendingBefore} 条待推）`);

/* 2. 回书架，打开同步设置 */
await page.locator('.reader__bar button[title="返回书架"]').click();
await page.waitForSelector('.home');
await page.getByRole('button', { name: '同步', exact: true }).click();
await page.waitForSelector('[aria-label="同步设置"]');

const dlg = page.locator('[aria-label="同步设置"]');
await dlg.getByPlaceholder(/dav\.jianguoyun/).fill(davUrl);
await dlg.locator('input[type="text"]').first().fill(USER);
await dlg.locator('input[type="password"]').fill(PASS);
await dlg.getByRole('button', { name: '测试连接' }).click();
await page.waitForSelector('.sync-dialog__status, .sync-dialog__status--error', { timeout: 15000 });
const testText = await dlg.locator('.sync-dialog__status').innerText();
check(/连得上/.test(testText), `测试连接通过（${testText.trim()}）`);

/* 3. 立即同步：服务器应收到增量包，包里有那条批注 */
await dlg.getByRole('button', { name: '立即同步' }).click();
await page.waitForFunction(
  () => {
    const el = document.querySelector('.sync-dialog__status');
    return el && !/同步中/.test(el.textContent || '');
  },
  { timeout: 30000 },
);
const syncText = await dlg.locator('.sync-dialog__status').innerText();
check(/推出 \d+ 条/.test(syncText), `第一轮同步完成（${syncText.trim()}）`);

const packs = packKeys();
check(packs.length >= 1, `远端收到增量包（${packs.join(', ')}）`);
const firstPack = packs[0] ? JSON.parse(files.get(packs[0]).body) : null;
check(firstPack?.v === 1, '包版本号为 1');
check(firstPack?.deviceId && firstPack.deviceId !== 'd-remote', '包带本机 deviceId');
check(
  Array.isArray(firstPack?.changes) && firstPack.changes.some((c) => c.entity === 'annotation' && c.entityId === localAnn.id),
  '包里有那条批注的变更',
);
check(
  Boolean(localDoc.fileHash) && firstPack?.changes?.[0]?.fileHash === localDoc.fileHash,
  '包里带上源文件哈希，对端靠它认「同一本书」（D-123）',
);
check(firstPack?.changes?.[0]?.docTitle === localDoc.title, '包里带上书名，跳过时能报出名字（D-123）');
check(files.has('state/manifest.json'), '清单写到了 state/manifest.json');
const manifest = files.has('state/manifest.json') ? JSON.parse(files.get('state/manifest.json').body) : null;
check(Array.isArray(manifest?.devices) && manifest.devices.length === 1, '清单里有本机一台设备');

/* 4. 造「另一台设备」：更新同一条批注（更晚）+ 一条全新批注 + 一本本机没有的书 */
const remotePack = {
  v: 1,
  deviceId: 'd-remote',
  seqFrom: 1,
  seqTo: 2,
  createdAt: Date.now(),
  changes: [
    {
      entity: 'annotation',
      entityId: localAnn.id,
      docId,
      rev: localAnn.updatedAt,
      op: 'upsert',
      payload: { ...localAnn, noteMd: '另一端同时改的正文', category: 'doubt' },
      createdAt: Date.now(),
      deviceId: 'd-remote',
    },
    {
      entity: 'annotation',
      entityId: 'remote-ann-1',
      docId,
      rev: localAnn.updatedAt + 5000,
      op: 'upsert',
      payload: {
        id: 'remote-ann-1',
        docId,
        category: 'derive',
        scope: 'page',
        anchorJson: '{"kind":"page","page":2}',
        quoteText: '',
        noteMd: '另一端新写的一条',
        createdAt: Date.now(),
        updatedAt: localAnn.updatedAt + 5000,
      },
      createdAt: Date.now(),
      deviceId: 'd-remote',
    },
    {
      entity: 'annotation',
      entityId: 'remote-ann-phantom',
      docId: 'no-such-doc',
      rev: Date.now(),
      op: 'upsert',
      payload: {
        id: 'remote-ann-phantom',
        docId: 'no-such-doc',
        category: 'explain',
        scope: 'book',
        anchorJson: '{"kind":"book"}',
        quoteText: '',
        noteMd: '本机没有这本书',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      createdAt: Date.now(),
      deviceId: 'd-remote',
      // 对端认得这本书的名字（本机没有，跳过时界面要报名字而不是一个数字）
      docTitle: '另一端的书',
    },
    {
      // 两端各自导入同一个文件：docId 必然不同，靠 fileHash 认亲后改挂到本机那本（D-123）
      entity: 'annotation',
      entityId: 'remote-ann-sibling',
      docId: 'other-device-doc-id',
      fileHash: localDoc.fileHash,
      docTitle: localDoc.title,
      rev: Date.now(),
      op: 'upsert',
      payload: {
        id: 'remote-ann-sibling',
        docId: 'other-device-doc-id',
        category: 'explain',
        scope: 'page',
        anchorJson: '{"kind":"page","page":3}',
        quoteText: '',
        noteMd: '另一端在同一个文件上写的一条',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      createdAt: Date.now(),
      deviceId: 'd-remote',
    },
  ],
};
files.set('state/changes/d-remote', { dir: true });
files.set('state/changes/d-remote/000000000002.json', { body: JSON.stringify(remotePack) });

await dlg.getByRole('button', { name: '立即同步' }).click();
await page.waitForFunction(
  () => {
    const el = document.querySelector('.sync-dialog__status');
    return el && !/同步中/.test(el.textContent || '') && /拉回|没有新变更/.test(el.textContent || '');
  },
  { timeout: 30000 },
);
const secondText = await dlg.locator('.sync-dialog__status').innerText();
check(/拉回 4 条/.test(secondText), `第二轮拉回 4 条（${secondText.trim()}）`);
check(/本机没有\s*《另一端的书》/.test(secondText), `跳过的书报出书名而不是数字（${secondText.trim()}）`);
check(/导入同一文件后即可合并/.test(secondText), '跳过时给出可执行的一句话');
check(/冲突/.test(secondText), '同刻不同内容被记为冲突');

const after = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.annotations') || '[]'));
const ids = after.map((a) => a.id);
check(ids.includes('remote-ann-1'), '远端新批注被合并进本地');
check(!ids.includes('remote-ann-phantom'), '本机没有的书：那条批注没落库');
const sibling = after.find((a) => a.id === 'remote-ann-sibling');
check(Boolean(sibling), '同一文件不同 docId 的批注按 fileHash 认亲后落库（D-123）');
check(sibling?.docId === docId, `认亲后改挂到本机那本（${sibling?.docId} === ${docId}）`);
const copy = after.find((a) => a.id.startsWith(`${localAnn.id}#c#`));
check(Boolean(copy), '冲突副本以 #c# 落库');
check(copy?.noteMd.includes('冲突副本'), '冲突副本正文里写明来源');
check(
  after.filter((a) => a.id.startsWith(`${localAnn.id}#c#`)).length === 1,
  '同一冲突只留一份副本（幂等）',
);

/* 5. 第三轮：没有新变更时不该重复拉，也不该重复推 */
const packsBefore = packKeys().length;
await dlg.getByRole('button', { name: '立即同步' }).click();
await page.waitForFunction(
  () => {
    const el = document.querySelector('.sync-dialog__status');
    return el && !/同步中/.test(el.textContent || '') && /没有新变更/.test(el.textContent || '');
  },
  { timeout: 30000 },
);
const thirdText = await dlg.locator('.sync-dialog__status').innerText();
check(/没有新变更/.test(thirdText), `第三轮不重复拉（${thirdText.trim()}）`);
check(packKeys().length === packsBefore, '第三轮没有因为落地而反复推包');

/* 6. B-092 兜底：日志丢条（appendChange 静默失败）时，同步靠全量比对把那一笔补回来 */
const newestPack = () => {
  const keys = packKeys().sort();
  const last = keys[keys.length - 1];
  return last ? JSON.parse(files.get(last).body) : null;
};
const waitIdle = async (pattern) => {
  await page.waitForFunction(
    () => {
      const el = document.querySelector('.sync-dialog__status');
      return el && !/同步中/.test(el.textContent || '');
    },
    { timeout: 30000 },
  );
  const text = await dlg.locator('.sync-dialog__status').innerText();
  if (pattern) check(pattern.test(text), `同步结果符合预期（${text.trim()}）`);
  return text;
};

// 6.1 改本地批注内容 + 抹掉待推行 = 「日志没写进去」，内容本身不能丢
await page.evaluate(() => {
  const akey = 'jianzhu.annotations';
  const list = JSON.parse(localStorage.getItem(akey) || '[]');
  const target = list.find((a) => a.id === 'remote-ann-1');
  target.noteMd = '日志丢了也不该丢这一笔';
  target.updatedAt = Date.now() + 10000;
  localStorage.setItem(akey, JSON.stringify(list));
  const ck = 'jianzhu.sync.changes';
  const kept = JSON.parse(localStorage.getItem(ck) || '[]').filter((r) => r.synced !== false);
  localStorage.setItem(ck, JSON.stringify(kept));
});
const pendingNow = await page.evaluate(
  () => JSON.parse(localStorage.getItem('jianzhu.sync.changes') || '[]').filter((r) => !r.synced).length,
);
check(pendingNow === 0, '待推队列被清空（等价于 appendChange 静默失败）');

await dlg.getByRole('button', { name: '立即同步' }).click();
await waitIdle(/日志缺失 1 条已补记/);
const fixedPack = newestPack();
check(
  Boolean(fixedPack?.changes.some((c) => c.entity === 'annotation' && c.entityId === 'remote-ann-1' && c.op === 'upsert')),
  '补记出来的那一条真的推出去了',
);
check(
  Boolean(fixedPack?.changes.some((c) => c.entity === 'annotation' && c.payload?.noteMd === '日志丢了也不该丢这一笔')),
  '推出去的是改后的内容（不是旧版本）',
);

// 6.2 本地删掉一条批注且删除日志也丢了：要靠比对补出一条 delete
await page.evaluate(() => {
  const akey = 'jianzhu.annotations';
  const list = JSON.parse(localStorage.getItem(akey) || '[]').filter((a) => a.id !== 'remote-ann-1');
  localStorage.setItem(akey, JSON.stringify(list));
  const ck = 'jianzhu.sync.changes';
  localStorage.setItem(ck, JSON.stringify(JSON.parse(localStorage.getItem(ck) || '[]').filter((r) => r.synced !== false)));
});
await dlg.getByRole('button', { name: '立即同步' }).click();
await waitIdle(/日志缺失 1 条已补记/);
const delPack = newestPack();
check(
  Boolean(delPack?.changes.some((c) => c.entity === 'annotation' && c.entityId === 'remote-ann-1' && c.op === 'delete')),
  '删除日志丢了也能补一条 delete 推出去',
);

// 6.3 快照本身丢了（换机 / 清缓存）：只能按现状采信基线，不许把整库重推一遍
await page.evaluate(() => {
  const key = 'jianzhu.sync.values';
  const values = JSON.parse(localStorage.getItem(key) || '{}');
  delete values.pushed_snapshot;
  localStorage.setItem(key, JSON.stringify(values));
});
await dlg.getByRole('button', { name: '立即同步' }).click();
await waitIdle(/没有要推的/);

check(errs.length === 0, `无控制台错误${errs.length ? '：' + errs.slice(0, 3).join(' | ') : ''}`);

await browser.close();
server.close();
console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
