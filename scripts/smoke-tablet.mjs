/**
 * 数位板接入冒烟（D-047）：压感写入、轻按变细、悬停光标、掌托过滤、侧键橡皮、压感开关持久化。
 * 全部用合成的 pen / touch 指针事件，不需要真的有数位板。
 * 用法：先 npm run dev（5173），再 node scripts/smoke-tablet.mjs
 */
/* eslint-disable no-undef -- 页面内的 evaluate 跑在浏览器上下文 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

const ok = (cond, label) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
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
await page.waitForTimeout(600);

await page.locator('.reader__bar').getByRole('button', { name: '手绘' }).click();
await page.waitForSelector('.ink-panel');
ok((await page.locator('.ink-panel__label').allInnerTexts()).includes('压感'), '侧栏有「压感」分组');
// 打开手绘面板即已选中笔（B-096）；再点一次是「退出绘制」，所以只在没选中时补点
const penBtn = page.locator('.ink-panel__seg .seg__btn', { hasText: '笔' }).first();
if ((await penBtn.getAttribute('aria-pressed')) !== 'true') await penBtn.click();
await page.waitForSelector('.ink-layer--active');
await page.waitForSelector('.ink-layer--active');

const box = await page.locator('.ink-layer--active').first().boundingBox();

/** 在页面坐标上派发一条合成笔迹；kind: 'pen' | 'touch'，button: 0 正常 / 5 笔尾 */
await page.evaluate(({ box, kind, pressureSeq, button, buttons }) => {
  const el = document.querySelector('.ink-layer--active');
  const ev = (type, dx, dy, pressure) =>
    new PointerEvent(type, {
      pointerId: 7,
      pointerType: kind,
      isPrimary: true,
      pressure,
      button: type === 'pointerdown' ? button : -1,
      buttons: type === 'pointerup' ? 0 : buttons,
      clientX: box.x + dx,
      clientY: box.y + dy,
      bubbles: true,
      cancelable: true,
    });
  const path = pressureSeq.map((p, i) => [60 + i * 22, 340, p]);
  el.dispatchEvent(ev('pointerdown', path[0][0], path[0][1], path[0][2]));
  for (const [x, y, p] of path.slice(1)) el.dispatchEvent(ev('pointermove', x, y, p));
  const last = path[path.length - 1];
  el.dispatchEvent(ev('pointerup', last[0], last[1], last[2]));
}, { box, kind: 'pen', pressureSeq: [0.15, 0.3, 0.55, 0.8, 0.95, 0.6, 0.35, 0.2], button: 0, buttons: 1 });
await page.waitForTimeout(500);

const readStrokes = () =>
  page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('jianzhu.overlays') || '[]');
    const ink = list.find((o) => o.kind === 'ink' && o.pageIndex === 1);
    return ink ? JSON.parse(ink.dataJson).strokes : [];
  });

let strokes = await readStrokes();
ok(strokes.length === 1, `笔迹已落库：${strokes.length} 笔`);
const ps = strokes[0]?.points.map((p) => p.p) ?? [];
ok(Math.max(...ps) > 0.8 && Math.min(...ps) < 0.2, `压感有起伏：${Math.min(...ps).toFixed(2)}–${Math.max(...ps).toFixed(2)}`);
ok(ps.every((p) => p > 0 && p <= 1), '所有压感值在 (0,1] 内');
// 曲线：轻按 0.15 → 0.08 左右（比线性更细）
ok(ps[0] < 0.12, `轻按被压细（0.15 → ${ps[0].toFixed(3)}）`);

// 悬停光标：不按键移动应出现笔宽圈
await page.evaluate(({ box }) => {
  const el = document.querySelector('.ink-layer--active');
  el.dispatchEvent(new PointerEvent('pointermove', {
    pointerId: 8, pointerType: 'pen', isPrimary: true, pressure: 0, button: -1, buttons: 0,
    clientX: box.x + 300, clientY: box.y + 280, bubbles: true,
  }));
}, { box });
await page.waitForTimeout(200);
ok((await page.locator('.ink-cursor--pen').count()) === 1, '悬停显示笔宽圈');
const rAttr = await page.locator('.ink-cursor--pen').getAttribute('r');
ok(Math.abs(Number(rAttr) - 3.3) < 0.01, `笔宽圈半径对应「中」号：${rAttr}`);

// 掌托：见过笔之后，手指按下不该落笔
await page.evaluate(({ box }) => {
  const el = document.querySelector('.ink-layer--active');
  const ev = (t, x, y, b) => el.dispatchEvent(new PointerEvent(t, {
    pointerId: 9, pointerType: 'touch', isPrimary: true, pressure: 0.7, button: b, buttons: 1,
    clientX: box.x + x, clientY: box.y + y, bubbles: true, cancelable: true,
  }));
  ev('pointerdown', 120, 400, 0);
  ev('pointermove', 240, 430, -1);
  ev('pointerup', 240, 430, -1);
}, { box });
await page.waitForTimeout(400);
ok((await readStrokes()).length === 1, '掌托（touch）被忽略，未新增笔迹');

// 侧键当橡皮：button 5 划过笔迹应擦掉
await page.evaluate(({ box }) => {
  const el = document.querySelector('.ink-layer--active');
  const ev = (t, x, y, b) => el.dispatchEvent(new PointerEvent(t, {
    pointerId: 10, pointerType: 'pen', isPrimary: true, pressure: 0.5, button: b, buttons: b === 5 ? 32 : 1,
    clientX: box.x + x, clientY: box.y + y, bubbles: true, cancelable: true,
  }));
  ev('pointerdown', 150, 300, 5);
  for (let i = 1; i <= 16; i++) ev('pointermove', 150, 300 + i * 6, -1);
  ev('pointerup', 150, 396, -1);
}, { box });
await page.waitForTimeout(500);
strokes = await readStrokes();
const segXs = strokes.map((s) => s.points.map((p) => p.x));
console.log('  段 x 范围:', segXs.map((xs) => `${Math.min(...xs).toFixed(1)}–${Math.max(...xs).toFixed(1)}`).join(' | '));
// 擦除点 clientX=150 在 PDF 点空间约 89（页面宽 595 点铺在 1000px 上）
const leftSeg = segXs.some((xs) => Math.max(...xs) < 85);
const rightSeg = segXs.some((xs) => Math.min(...xs) > 95);
ok(strokes.length === 2 && leftSeg && rightSeg, `侧键橡皮把一笔擦成两段：${strokes.length} 段`);

// 关闭压感：新笔等宽 0.5
await page.locator('.ink-panel__seg .seg__btn', { hasText: '关' }).click();
await page.waitForTimeout(150);
ok((await page.evaluate(() => localStorage.getItem('jianzhu.ink.pressure'))) === '0', '压感关已持久化');
await page.evaluate(({ box }) => {
  const el = document.querySelector('.ink-layer--active');
  const ev = (t, x, y, p, b) => el.dispatchEvent(new PointerEvent(t, {
    pointerId: 11, pointerType: 'pen', isPrimary: true, pressure: p, button: b, buttons: 1,
    clientX: box.x + x, clientY: box.y + y, bubbles: true, cancelable: true,
  }));
  ev('pointerdown', 80, 440, 0.2, 0);
  for (let i = 1; i <= 6; i++) ev('pointermove', 80 + i * 20, 440, i % 2 ? 0.95 : 0.1, -1);
  ev('pointerup', 200, 440, 0.5, -1);
}, { box });
await page.waitForTimeout(400);
strokes = await readStrokes();
const flat = strokes[strokes.length - 1]?.points.map((p) => p.p) ?? [];
ok(flat.length > 0 && flat.every((p) => p === 0.5), `关闭压感后等宽：${flat.join(',')}`);

await page.screenshot({ path: join(here, '..', 'dist', 'smoke-tablet.png') });
console.log('CONSOLE ERRORS:', errs.length ? errs.join(' | ') : '无');
await browser.close();
