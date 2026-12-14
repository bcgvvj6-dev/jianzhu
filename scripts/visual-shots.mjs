/* eslint-disable no-undef */
// 视觉截图：书架空态 / 书架有书 / 阅读器 / 侧栏 / 夜读，落在 dist/shots/。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/visual-shots.mjs [前缀]`。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const tag = process.argv[2] ?? 'now';
const OUT = path.resolve('dist/shots');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
// 2 倍像素比：细节图（朱印、书口线、金珠）要放大才看得清
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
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
const openPdf = async () => {
  await page.locator('.book', { hasText: 'fixture-A-5pages' }).first().click();
  await page.waitForSelector('.pdf-page canvas', { timeout: 30000 });
  await page.waitForTimeout(1200);
};

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForSelector('.empty', { timeout: 10000 });
await page.waitForTimeout(800);
await shot('home-empty');

await importAll([
  path.resolve('fixtures/fixture-A-5pages.pdf'),
  path.resolve('fixtures/fixture-B-12pages.pdf'),
  path.resolve('fixtures/fixture-C-30pages.pdf'),
  path.resolve('fixtures/fixture-vertical-3pages.pdf'),
  path.resolve('fixtures/fixture-D-headings.docx'),
]);
await page.waitForTimeout(900);
await shot('home-grid');
await shot('home-grid-detail', { x: 0, y: 0, width: 520, height: 320 });
await page.getByTitle('列表').click();
await page.waitForTimeout(300);
await shot('home-list', { x: 0, y: 0, width: 900, height: 400 });
await page.getByTitle('网格').click();
await page.waitForTimeout(300);

await openPdf();
await shot('reader');
await shot('reader-left-detail', { x: 0, y: 0, width: 120, height: 660 });
await shot('reader-right-detail', { x: 1320, y: 0, width: 120, height: 660 });
await shot('tabbar-detail', { x: 0, y: 760, width: 720, height: 140 });
await page.getByRole('button', { name: '批注', exact: true }).click();
await page.waitForTimeout(500);
await shot('reader-sidebar');
await page.getByRole('button', { name: '阅读设置', exact: true }).first().click();
await page.waitForTimeout(400);
await shot('reader-settings');
// 夜读
await page.getByRole('button', { name: '夜读', exact: true }).first().click();
await page.waitForTimeout(500);
await shot('reader-night');
await page.getByRole('button', { name: '宣纸', exact: true }).first().click();
await page.waitForTimeout(300);
await page.keyboard.press('Escape');

// 书架右键 → 书籍信息弹层
await page.goto(BASE, { waitUntil: 'networkidle' });
await page.locator('.book', { hasText: 'fixture-A-5pages' }).first().click({ button: 'right' });
await page.waitForSelector('.menu', { timeout: 5000 });
await shot('home-menu');
await page.getByRole('menuitem', { name: '书籍信息' }).click();
await page.waitForSelector('.meta-dialog__box', { timeout: 5000 });
await page.waitForTimeout(400);
await shot('dialog-meta');
await page.getByRole('button', { name: '关闭', exact: true }).click();
await page.waitForSelector('.meta-dialog', { state: 'detached', timeout: 5000 });

// 窄屏
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(500);
await shot('home-narrow');
await openPdf();
await shot('reader-narrow');

console.log(errors.length === 0 ? 'console: clean' : `console errors:\n${errors.join('\n')}`);
await browser.close();
