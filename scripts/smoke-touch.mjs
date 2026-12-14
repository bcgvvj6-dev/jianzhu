/* eslint-disable no-undef */
// 触屏冒烟（Android 手感，D-134）：手指落在文字上也能拖动平移、长按选词、长按后拖 = 扩选、
// 长按判定期有落点圈、拖选被系统取消时不弹菜单。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/smoke-touch.mjs`。
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const PDF = path.resolve('fixtures/fixture-A-5pages.pdf');
const log = (ok, msg) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));
const client = await ctx.newCDPSession(page);

const touchSend = (type, point) =>
  client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: point ? [{ x: Math.round(point.x), y: Math.round(point.y), id: 1 }] : [],
  });

/** 单指拖动：按下 →（可选按住）→ 分步移动 → 松手 */
async function touchDrag(from, to, { steps = 8, holdMs = 0, release = true } = {}) {
  await touchSend('touchStart', from);
  if (holdMs > 0) await page.waitForTimeout(holdMs);
  for (let i = 1; i <= steps; i += 1) {
    await touchSend('touchMove', {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    });
    await page.waitForTimeout(16);
  }
  if (release) await touchSend('touchEnd', null);
}

/** 页面上一个确实压着文字的点（视口坐标） */
const textPoint = (minY = 0) =>
  page.evaluate((floor) => {
    const spans = [...document.querySelectorAll('.textLayer span')].filter(
      (el) => (el.textContent ?? '').trim().length > 0,
    );
    for (const el of spans) {
      const rect = el.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      if (y > floor && y < window.innerHeight - 120 && rect.width > 4) {
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(y), text: el.textContent ?? '' };
      }
    }
    return null;
  }, minY);

const scrollTop = () => page.evaluate(() => document.querySelector('.pdf-scroll')?.scrollTop ?? 0);

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });

const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([PDF]);
await page.waitForFunction(() => document.querySelectorAll('.book').length >= 1, null, { timeout: 20000 });
await page.locator('.book', { hasText: 'fixture-A-5pages' }).click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.waitForTimeout(1200);

// ── 1. 手指落在文字上拖动 = 平移（扫描件 / 识别页整页都是字，只认空白就整页拖不动）──
await page.evaluate(() => {
  const el = document.querySelector('.pdf-scroll');
  if (el) el.scrollTop = 0;
});
await page.waitForTimeout(300);
const panFrom = await textPoint(420);
const panBefore = await scrollTop();
await touchDrag(panFrom, { x: panFrom.x, y: panFrom.y - 200 });
await page.waitForTimeout(400);
const panAfter = await scrollTop();
log(
  panAfter > panBefore + 60,
  `手指落在文字「${panFrom.text.slice(0, 6)}」上向上拖 = 平移（scrollTop ${panBefore} → ${panAfter}）`,
);
log((await page.locator('.sel-menu').count()) === 0, '拖动平移不会误弹选区菜单');

// ── 2. 长按判定期有落点圈 ──
const press = await textPoint(300);
await touchSend('touchStart', press);
await page.waitForTimeout(200);
const ring = await page.locator('.pdf-press-ring').count();
log(ring === 1, `长按判定期出现落点圈（${ring} 个）`);

// ── 3. 长按 = 选词 ──
await page.waitForTimeout(450);
await touchSend('touchEnd', null);
await page.waitForTimeout(400);
await page.waitForSelector('.sel-menu', { timeout: 5000 });
const word = (await page.locator('.sel-menu__quote-text').innerText()).trim();
log(word.length > 0, `长按文字 = 选词：「${word.slice(0, 20)}」`);
log((await page.locator('.pdf-press-ring').count()) === 0, '长按成立后落点圈消失');
await page.locator('.sel-menu__close').click();
await page.waitForTimeout(300);

// ── 4. 长按后继续拖 = 扩选 ──
const extendFrom = await textPoint(300);
await touchSend('touchStart', extendFrom);
await page.waitForTimeout(650);
for (let i = 1; i <= 8; i += 1) {
  await touchSend('touchMove', { x: extendFrom.x + i * 22, y: extendFrom.y });
  await page.waitForTimeout(16);
}
await touchSend('touchEnd', null);
// 抬指后选区才按拖出来的矩形重算并重发：等引文真的换了再读，别读长按那一刻的旧值
await page
  .waitForFunction(
    (prev) => {
      const el = document.querySelector('.sel-menu__quote-text');
      return Boolean(el) && (el.textContent ?? '').trim() !== prev;
    },
    word,
    { timeout: 5000 },
  )
  .catch(() => undefined);
const extended = (await page.locator('.sel-menu__quote-text').innerText()).trim();
log(
  extended.length > word.length,
  `长按后继续拖 = 扩选：「${word.slice(0, 12)}」→「${extended.slice(0, 24)}」`,
);
await page.locator('.sel-menu__close').click();
await page.waitForTimeout(300);

// ── 5. 拖选被系统取消（pointercancel）= 放弃，不弹菜单 ──
const cancelPoint = await textPoint(300);
const cancelled = await page.evaluate(async ({ x, y }) => {
  const layer = document.querySelector('.pdf-drag-layer');
  if (!layer) return 'no-layer';
  const init = { clientX: x, clientY: y, pointerId: 7, pointerType: 'touch', button: 0, bubbles: true, cancelable: true };
  layer.dispatchEvent(new PointerEvent('pointerdown', init));
  await new Promise((r) => setTimeout(r, 120));
  layer.dispatchEvent(new PointerEvent('pointercancel', init));
  await new Promise((r) => setTimeout(r, 700));
  return 'ok';
}, cancelPoint);
log(cancelled === 'ok' && (await page.locator('.sel-menu').count()) === 0, 'pointercancel 放弃长按与拖选（不弹菜单）');

const cleanErrors = errors.filter((e) => !/ResizeObserver|favicon/.test(e));
log(cleanErrors.length === 0, `无控制台错误${cleanErrors.length ? '：' + cleanErrors.slice(0, 3).join(' | ') : ''}`);

await browser.close();
