/* eslint-disable no-undef */
/**
 * 页面排布冒烟：单页 / 对开双页 × 上下滚动 / 左右翻页（D-057）。
 * 前置：npm run dev 在 5173，fixtures 里有 fixture-C-30pages.pdf。
 */
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const FILE = path.resolve('fixtures/fixture-C-30pages.pdf');
const errors = [];
let passed = 0;
let failed = 0;

function log(ok, label) {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${label}`);
  }
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 920 } });
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`));

await page.goto(BASE, { waitUntil: 'networkidle' });
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([FILE]);
await page.waitForFunction(() => document.querySelectorAll('.book').length >= 1, null, { timeout: 60000 });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 60000 });
await page.waitForTimeout(800);

const openSettings = async () => {
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.waitForSelector('.settings');
};
const closeSettings = async () => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
};

await openSettings();
log((await page.locator('.settings__label', { hasText: '页面排布' }).count()) === 1, '设置里有「页面排布」');
log((await page.locator('.settings__title').innerText()).includes('阅读设置'), '面板标题为「阅读设置」');

// 单页滚动：每折一页
await page.locator('.settings .seg__btn', { hasText: '上下滚动' }).click();
await closeSettings();
await page.waitForTimeout(500);
const singlePerSheet = await page.evaluate(() =>
  Math.max(...[...document.querySelectorAll('.pdf-slot')].map((s) => s.querySelectorAll('.pdf-page').length)));
log(singlePerSheet === 1, `单页滚动每折 1 页（实测 ${singlePerSheet}）`);

// 对开滚动：正文两页并排
await openSettings();
await page.locator('.settings .seg__btn', { hasText: '对开双页' }).click();
await closeSettings();
await page.waitForTimeout(700);
const spreadPerSheet = await page.evaluate(() =>
  Math.max(...[...document.querySelectorAll('.pdf-slot')].map((s) => s.querySelectorAll('.pdf-page').length)));
log(spreadPerSheet === 2, `对开滚动每折 2 页（实测 ${spreadPerSheet}）`);
const sheetCount = await page.locator('.pdf-slot').count();
log(sheetCount === 16, `30 页对开共 16 折（实测 ${sheetCount}）`);

// 滚到第 2 页：两页同高对齐
await page.locator('.pdf-scroll').evaluate((el) => { el.scrollTop = 1700; });
await page.waitForTimeout(900);
const tops = await page.evaluate(() => {
  // 第 1 折是封面（单页），取第 2 折的两页
  const slot = [...document.querySelectorAll('.pdf-slot')].find((s) => s.querySelectorAll('.pdf-page').length === 2);
  return [...(slot?.querySelectorAll('.pdf-page') ?? [])].map((el) => Math.round(el.getBoundingClientRect().top));
});
log(tops.length === 2 && tops[0] === tops[1], `对开两页顶边对齐（${tops.join(' / ')}）`);

// 翻页 + 对开：一次两页
await openSettings();
await page.locator('.settings .seg__btn', { hasText: '左右翻页' }).click();
await closeSettings();
await page.waitForTimeout(600);
const firstPage = await page.locator('.input--page').inputValue();
await page.locator('.pdf-nav--next').click();
await page.waitForTimeout(600);
const afterOne = await page.locator('.input--page').inputValue();
log(Number(afterOne) - Number(firstPage) === 2, `对开翻页一次跳 2 页（${firstPage} → ${afterOne}）`);
log((await page.locator('.pdf-page').count()) === 2, '翻页对开显示两页');

// 页面完整落在视口内（高度适配）
const fits = await page.evaluate(() => {
  const pages = [...document.querySelectorAll('.pdf-page')];
  const stage = document.querySelector('.pdf-stage');
  return pages.length > 0 && pages.every((p) => p.getBoundingClientRect().height <= stage.clientHeight + 1);
});
log(fits, '翻页时整页高度不超过视口');

// 右起：偶数页仍在左
await openSettings();
await page.locator('.settings .seg__btn', { hasText: '右起' }).click();
await closeSettings();
await page.waitForTimeout(600);
const order = await page.evaluate(() =>
  [...document.querySelectorAll('.pdf-page')].map((el) => Math.round(el.getBoundingClientRect().left)));
const numbers = await page.evaluate(() =>
  [...document.querySelectorAll('.pdf-page')].map((el) => el.getAttribute('data-page') ?? ''));
// DOM 里 pages 已按阅读顺序排列：右起时第一项是右页，物理位置应在右侧
log(order.length === 2 && order[0] > order[1], `右起时先读页落在右侧（${order.join(' / ')}）`);
void numbers;

// 关闭对开：回到单页
await openSettings();
await page.locator('.settings .seg__btn', { hasText: '左起' }).click();
await page.locator('.settings .seg__btn', { hasText: '单页' }).click();
await closeSettings();
await page.waitForTimeout(600);
log((await page.locator('.pdf-page').count()) === 1, '关掉对开后翻页回到单页');

log(errors.length === 0, `无控制台报错${errors.length ? `：${errors[0]}` : ''}`);
await page.screenshot({ path: 'dist/smoke-spread.png' });
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
