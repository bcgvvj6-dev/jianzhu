/* eslint-disable no-undef */
// 阶段 6 浏览器冒烟：乱码字形清洗、侧栏宽度可调、选区文本干净。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/smoke-stage6.mjs`。
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const DOCX = path.resolve('fixtures/fixture-F-pua.docx');
const PDF = path.resolve('fixtures/fixture-A-5pages.pdf');

const log = (ok, msg) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

const importOne = async (file) => {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入', exact: true }).click();
  await (await chooser).setFiles([file]);
  await page.waitForFunction(() => document.querySelectorAll('.book').length >= 1, null, { timeout: 30000 });
};

await page.goto(BASE, { waitUntil: 'networkidle' });

// 1) 含私用区字符的 DOCX：正文里不能再出现 U+E000–F8FF
await importOne(DOCX);
await page.locator('.book').first().click();
await page.waitForSelector('.docx-view', { timeout: 20000 });
await page.waitForTimeout(2500);
// foliate 把正文放在 blob: iframe 里，主文档查不到，得走 frame 列表
let docText = '';
for (const frame of page.frames()) {
  if (!frame.url().startsWith('blob:')) continue;
  const text = await frame.evaluate(() => document.body?.innerText ?? '').catch(() => '');
  if (text.length > docText.length) docText = text;
}
const pua = [...docText].filter((ch) => ch.codePointAt(0) >= 0xe000 && ch.codePointAt(0) <= 0xf8ff).length;
log(docText.length > 0, `DOCX 正文已渲染（${docText.length} 字）`);
log(pua === 0, `私用区乱码已清除：剩 ${pua} 个`);
log(docText.includes('封面') && docText.includes('美学研究的对象'), '清理后正文完整可读');
log(!/[\uE000-\uF8FF]/.test(docText), '正文无豆腐块字符');

// 2) 侧栏宽度可拖、可记住
await page.getByRole('button', { name: '批注', exact: true }).click();
await page.waitForSelector('.sidebar', { timeout: 5000 });
// 侧栏有 0.22s 的入场位移，等它停稳再量手柄，否则会差 12px 抓空
await page.waitForTimeout(400);
const widthBefore = await page.locator('.sidebar').evaluate((el) => Math.round(el.getBoundingClientRect().width));
const grip = await page.locator('.sidebar__grip').boundingBox();
await page.mouse.move(grip.x + 5, grip.y + 240);
await page.mouse.down();
await page.mouse.move(grip.x - 120, grip.y + 240, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(300);
const widthAfter = await page.locator('.sidebar').evaluate((el) => Math.round(el.getBoundingClientRect().width));
log(widthAfter > widthBefore + 60, `拖动加宽侧栏：${widthBefore} → ${widthAfter}`);
const stored = await page.evaluate(() => Number(localStorage.getItem('jianzhu.sidebar.width')));
log(stored === widthAfter, `宽度落库：${stored}`);
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.book').first().click();
await page.waitForSelector('.docx-view', { timeout: 20000 });
await page.getByRole('button', { name: '批注', exact: true }).click();
await page.waitForTimeout(400);
const widthRestored = await page.locator('.sidebar').evaluate((el) => Math.round(el.getBoundingClientRect().width));
log(Math.abs(widthRestored - widthAfter) <= 2, `刷新后宽度保持：${widthRestored}`);
// 方向键也能调（键盘可达）
await page.locator('.sidebar__grip').focus();
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(200);
const widthKey = await page.locator('.sidebar').evaluate((el) => Math.round(el.getBoundingClientRect().width));
log(widthKey === widthRestored - 12, `方向键微调：${widthRestored} → ${widthKey}`);
await page.keyboard.press('ArrowLeft');

// 3) 选区文本：汉字之间不夹空格（PDF 的分散对齐会被折叠）
await page.locator('.reader__bar .btn', { hasText: '书架' }).click();
await page.waitForSelector('.home', { timeout: 5000 });
await importOne(PDF);
await page.locator('.book', { hasText: 'fixture-A' }).first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.waitForTimeout(1200);
const box = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.move(box.x + box.width * 0.18, box.y + box.height * 0.22);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.4, { steps: 12 });
await page.mouse.up();
await page.waitForSelector('.sel-menu', { timeout: 5000 });
const quote = await page.locator('.sel-menu__quote').innerText();
log(quote.trim().length > 0, `选区命中：${quote.slice(0, 20)}`);
log(!/[\u4e00-\u9fff] [\u4e00-\u9fff]/.test(quote), '汉字之间没有被塞进空格');
log(!/[\uE000-\uF8FF\uFFFD]/.test(quote), '选区不含乱码字形');

log(errors.length === 0, `控制台无报错${errors.length ? `：${errors[0].slice(0, 80)}` : ''}`);

await browser.close();
