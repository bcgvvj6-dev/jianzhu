/* eslint-disable no-undef */
// 细节复核截图：缩放条与正文的关系、夜读页边界、批注引文、DOCX 顶栏。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/shots-detail.mjs [前缀]`。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const tag = process.argv[2] ?? 'now';
const OUT = path.resolve('dist/shots');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

const shot = async (name, clip) => page.screenshot({ path: path.join(OUT, `${tag}-${name}.png`), ...(clip ? { clip } : {}) });
const importAll = async (files) => {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入', exact: true }).click();
  await (await chooser).setFiles(files);
  await page.waitForFunction((n) => document.querySelectorAll('.book').length >= n, files.length, { timeout: 60000 });
};
await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForSelector('.empty', { timeout: 10000 });
await importAll([
  path.resolve('fixtures/fixture-A-5pages.pdf'),
  path.resolve('fixtures/fixture-scanned-2pages.pdf'),
  path.resolve('fixtures/fixture-D-headings.docx'),
]);
await page.waitForTimeout(600);

// 1) 阅读器：缩放条压住正文最后一行？滚到底再看一次
await page.locator('.book', { hasText: 'fixture-A-5pages' }).first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 30000 });
await page.waitForTimeout(1200);
await shot('reader-zoombar-mid');
await shot('reader-zoombar-mid-detail', { x: 0, y: 700, width: 420, height: 200 });
await page.evaluate(() => {
  const scroller = document.querySelector('.pdf-scroll') ?? document.querySelector('.pdf-stage');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
});
await page.waitForTimeout(600);
await shot('reader-zoombar-bottom', { x: 0, y: 700, width: 420, height: 200 });

// 2) 批注引文：从正文第一行拖几行建一条批注，看侧栏引文字号（先滚回页首）
await page.evaluate(() => {
  const scroller = document.querySelector('.pdf-scroll') ?? document.querySelector('.pdf-stage');
  if (scroller) scroller.scrollTop = 0;
});
await page.waitForTimeout(500);
const box = await page.locator('.pdf-page').first().boundingBox();
const start = await page.evaluate(() => {
  // 从正文第一行起拖（标题是单独一个文本项，跨行拖选要落在正文行上）
  const span = document.querySelectorAll('.pdf-page .textLayer span')[1];
  if (!span) return null;
  const r = span.getBoundingClientRect();
  return { x: r.left + r.width * 0.3, y: r.top + r.height / 2, line: r.height };
});
if (box && start) {
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, start.y + start.line * 3, { steps: 12 });
  await page.mouse.up();
  await page.waitForSelector('.sel-menu', { timeout: 5000 });
  await page.locator('.sel-menu__item', { hasText: '词句' }).click();
  // 新建批注会自动打开批注侧栏（不必再点顶栏，点了反而关掉）
  await page.waitForSelector('.sidebar .card__quote', { timeout: 8000 });
  await page.waitForTimeout(600);
  await shot('sidebar-quote');
  await shot('sidebar-quote-detail', { x: 1020, y: 40, width: 340, height: 300 });
  await page.getByRole('button', { name: '批注', exact: true }).click();
  await page.waitForTimeout(300);
}

// 3) 夜读：页边界
await page.getByRole('button', { name: '阅读设置', exact: true }).first().click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: '夜读', exact: true }).first().click();
await page.waitForTimeout(600);
await page.getByRole('button', { name: '阅读设置', exact: true }).first().click();
await page.waitForTimeout(300);
await shot('night-page');
await shot('night-page-detail', { x: 80, y: 380, width: 520, height: 380 });
await page.getByRole('button', { name: '阅读设置', exact: true }).first().click();
await page.waitForTimeout(200);
await page.getByRole('button', { name: '宣纸', exact: true }).first().click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: '阅读设置', exact: true }).first().click();

// 4) DOCX 顶栏
await page.getByRole('button', { name: '‹ 书架', exact: true }).click();
await page.waitForTimeout(500);
await page.locator('.book', { hasText: 'fixture-D-headings' }).first().click();
await page.waitForSelector('.docx-view__host', { timeout: 30000 });
await page.waitForTimeout(1500);
await shot('docx-topbar', { x: 0, y: 0, width: 1360, height: 120 });

console.log(errors.length === 0 ? 'console: clean' : `console errors:\n${errors.join('\n')}`);
await browser.close();
