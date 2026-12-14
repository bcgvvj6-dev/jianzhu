/* eslint-disable no-undef */
// 体验走查：按正常使用顺序把主要界面走一遍，每步留一张截图供报告引用。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/shots-report.mjs`。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const OUT = path.resolve('docs/report-shots');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

let n = 0;
async function shot(name, fn) {
  n += 1;
  const file = path.join(OUT, `${String(n).padStart(2, '0')}-${name}.png`);
  try {
    await fn();
    await page.waitForTimeout(500);
    await page.screenshot({ path: file });
    console.log(`SHOT ok   ${path.basename(file)}`);
  } catch (err) {
    await page.screenshot({ path: file }).catch(() => undefined);
    console.log(`SHOT fail ${path.basename(file)} — ${String(err).split('\n')[0]}`);
  }
}

async function importFile(file) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入', exact: true }).click();
  await (await chooser).setFiles([file]);
  await page.waitForTimeout(2600);
}

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });

for (const f of ['fixture-A-5pages.pdf', 'fixture-D-headings.docx', 'fixture-scanned-2pages.pdf']) {
  await importFile(path.resolve('fixtures', f)).catch(() => undefined);
}

await shot('书架-网格', async () => {
  await page.waitForSelector('.book', { timeout: 15000 });
  await page.waitForTimeout(400);
});

await shot('书架-分类与列表', async () => {
  await page.locator('.book', { hasText: 'fixture-A-5pages' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '书籍信息' }).click();
  const box = page.locator('.meta-dialog input').nth(4);
  await box.fill('经部');
  await page.getByRole('button', { name: '保存' }).click();
  await page.waitForTimeout(600);
});

await page.locator('.book', { hasText: 'fixture-A-5pages' }).click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.waitForTimeout(1200);

await shot('阅读器-PDF', async () => {});

await shot('选区浮动菜单', async () => {
  const box = await page.locator('.pdf-page').first().boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.22);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.3, { steps: 10 });
  await page.mouse.up();
  await page.waitForSelector('.sel-menu', { timeout: 6000 });
});

await shot('批注卡片与笔记', async () => {
  await page.locator('.sel-menu__cat', { hasText: '解释' }).click();
  await page.locator('.sel-menu__item', { hasText: '词句' }).click();
  await page.waitForSelector('.sidebar', { timeout: 6000 });
  await page.locator('.card__note').first().click();
  const area = page.locator('.card__textarea').first();
  await area.fill('《释诂》为训诂总纲：先释常用字，再及名物。');
  await page.waitForTimeout(700);
});

await shot('手绘面板', async () => {
  await page.getByRole('button', { name: '手绘' }).click();
  await page.waitForSelector('.ink-panel', { timeout: 6000 });
  // 必须先把工具切成「笔」，否则按住拖动什么都不发生（面板上那句「选好工具…」就是提示）
  await page.locator('.ink-panel__seg .seg__btn', { hasText: '笔' }).first().click();
  await page.waitForSelector('.ink-layer--active', { timeout: 6000 });
  const box = await page.locator('.pdf-page').first().boundingBox();
  await page.mouse.move(box.x + 70, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + 250, box.y + 168, { steps: 18 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  // 第二笔：绕一个弧，证明连续笔迹也能存
  await page.mouse.move(box.x + 90, box.y + 250);
  await page.mouse.down();
  for (let i = 1; i <= 14; i += 1) {
    await page.mouse.move(box.x + 90 + i * 12, box.y + 250 + Math.sin(i / 2.2) * 26, { steps: 2 });
  }
  await page.mouse.up();
  await page.waitForTimeout(900);
});

await shot('夜读主题', async () => {
  await page.getByRole('button', { name: '手绘' }).click();
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByText('夜读', { exact: true }).first().click();
  await page.waitForTimeout(900);
});

await shot('DOCX-目录', async () => {
  await page.getByRole('button', { name: '夜读', exact: false }).first().click().catch(() => undefined);
  await page.getByRole('button', { name: '‹ 书架' }).click();
  await page.waitForSelector('.book', { timeout: 15000 });
  await page.locator('.book', { hasText: 'fixture-D-headings' }).click();
  await page.waitForSelector('.docx-view__host', { timeout: 25000 });
  await page.waitForTimeout(3200);
  await page.getByRole('button', { name: '目录', exact: true }).click();
  await page.waitForSelector('.toc', { timeout: 8000 });
});

await shot('词典', async () => {
  await page.getByRole('button', { name: '‹ 书架' }).click();
  await page.waitForSelector('.book', { timeout: 15000 });
  await page.getByRole('button', { name: /词典/ }).first().click();
  await page.waitForTimeout(900);
  const add = page.getByRole('button', { name: /新增/ }).first();
  if (await add.count()) {
    await add.click();
    // 「字」类只能一个字符：用「训」，拼音与释义各归其位
    await page.locator('.dict-editor__body input[placeholder="一个字"]').fill('训');
    const inputs = page.locator('.dict-editor__body input, .dict-editor__body textarea');
    await inputs.nth(1).fill('xùn');
    await inputs.nth(2).fill('训，说教也。从言川声。');
    await page.locator('.meta-dialog__foot .btn--primary').click();
    await page.waitForTimeout(900);
  }
});

await shot('同步设置', async () => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const back = page.getByRole('button', { name: '返回书架' }).first();
  if (await back.count()) await back.click();
  await page.waitForSelector('.book', { timeout: 15000 });
  await page.getByRole('button', { name: '同步', exact: true }).click();
  await page.waitForTimeout(900);
});

await shot('OCR-扫描件', async () => {
  await page.getByRole('button', { name: '关闭' }).last().click();
  await page.waitForTimeout(600);
  const book = page.locator('.book', { hasText: 'fixture-scanned' });
  await book.waitFor({ timeout: 15000 });
  await book.click();
  await page.waitForSelector('.pdf-page canvas', { timeout: 30000 });
  await page.waitForTimeout(2500);
});

const clean = errors.filter((e) => !/ResizeObserver|favicon|Download the React DevTools/.test(e));
console.log(`\n${n} 张截图，控制台错误 ${clean.length}${clean[0] ? '：' + clean[0].slice(0, 120) : ''}`);
await browser.close();
