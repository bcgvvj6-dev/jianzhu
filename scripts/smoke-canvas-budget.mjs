/**
 * 画布预算冒烟：400% 缩放时单页画布不得超过 16MP（见 core/canvasBudget.ts）。
 * 用法：先 npm run dev（5173），再 node scripts/smoke-canvas-budget.mjs
 *
 * 为什么值得单独测：超预算的表现不是「慢」，是 Android 上直接 OOM 白屏，
 * 而且平时看不出来——只有在真机上放大到 400% 才会踩到。
 */
/* eslint-disable no-undef -- 页面内的 evaluate 跑在浏览器上下文 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const MAX_PIXELS = 16 * 1024 * 1024;
let failures = 0;
const check = (cond, label, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && extra !== undefined ? `  ← ${extra}` : ''}`);
  if (!cond) failures += 1;
};

const browser = await chromium.launch();
// dpr 固定成 2：默认 1 的话预算根本不会触发，测不到真机（高分屏）的情形
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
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

/* ---------- 1. 先把缩放写成 400%，再打开书 ---------- */
await page.evaluate(() => {
  const docs = JSON.parse(localStorage.getItem('jianzhu.documents') || '[]');
  docs[0].settingsJson = JSON.stringify({ ...JSON.parse(docs[0].settingsJson || '{}'), zoom: 400 });
  localStorage.setItem('jianzhu.documents', JSON.stringify(docs));
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas');
await page.waitForTimeout(1200);

const first = await page.evaluate(() => {
  const canvas = document.querySelector('.pdf-page canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  return { w: canvas.width, h: canvas.height, cssW: Math.round(rect.width), cssH: Math.round(rect.height) };
});
check(first !== null, '画布已渲染');
const pixels = first.w * first.h;
check(pixels <= MAX_PIXELS, `400% 下单页画布在预算内（${pixels.toLocaleString()} ≤ ${MAX_PIXELS.toLocaleString()} 像素）`, `${first.w}×${first.h}`);
// 被预算压过之后位图可以比 CSS 尺寸小（这是设计），但不能糊到看不清：至少是 CSS 的一半
check(first.w >= first.cssW * 0.5, '后备像素不低于 CSS 尺寸的一半（压过头就糊了）', `${first.w} vs ${first.cssW}`);
check(first.cssW > 1200, '页面确实被放大到 400%（CSS 宽度大于 1200px）', `cssW=${first.cssW}`);

/* ---------- 2. 缩回适宽：预算不再生效，画布回到 dpr 倍 ---------- */
await page.evaluate(() => {
  const docs = JSON.parse(localStorage.getItem('jianzhu.documents') || '[]');
  docs[0].settingsJson = JSON.stringify({ ...JSON.parse(docs[0].settingsJson || '{}'), zoom: 100 });
  localStorage.setItem('jianzhu.documents', JSON.stringify(docs));
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas');
await page.waitForTimeout(1000);
const fit = await page.evaluate(() => {
  const canvas = document.querySelector('.pdf-page canvas');
  const rect = canvas.getBoundingClientRect();
  return { w: canvas.width, cssW: Math.round(rect.width) };
});
check(fit.w >= fit.cssW * 1.9, '100% 时按 dpr=2 放大画布（清晰度没被预算吃掉）', `${fit.w} vs ${fit.cssW}`);
check(first.w > fit.w * 1.3, '放大后重画的位图比适宽更大（受预算限制不会到 4 倍）', `${first.w} vs ${fit.w}`);

/* ---------- 3. 翻页仍然正常 ---------- */
await page.locator('.input--page').fill('3');
await page.locator('.input--page').press('Enter');
await page.waitForTimeout(700);
const pager = await page.locator('.input--page').inputValue();
check(pager === '3', '翻页后页码输入框停在 3', pager);
const stillRendered = await page.evaluate(() => document.querySelectorAll('.pdf-page canvas').length > 0);
check(stillRendered, '翻页后画布仍然渲染');

check(errs.length === 0, '无控制台错误', errs.slice(0, 3).join(' | '));

await browser.close();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
