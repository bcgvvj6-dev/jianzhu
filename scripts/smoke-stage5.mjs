/* eslint-disable no-undef */
// 阶段 5 浏览器冒烟：链接到词典、Shift 切横竖、Ctrl 多段选中、手绘色盘。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/smoke-stage5.mjs`。
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const A = path.resolve('fixtures/fixture-A-5pages.pdf');

const log = (ok, msg) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

const readDocs = () => page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.documents') || '[]'));
const readAnnotations = () => page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.annotations') || '[]'));
const readOverlays = () => page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.overlays') || '[]'));
const verticalMode = async () => {
  const docs = await readDocs();
  return JSON.parse(docs[0]?.settingsJson || '{}').vertical;
};

await page.goto(BASE, { waitUntil: 'networkidle' });

// 1) 导入一本
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([A]);
await page.waitForFunction(() => document.querySelectorAll('.book').length >= 1, null, { timeout: 20000 });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.waitForTimeout(600);

// 2) 单击左 Shift 切横竖（默认键位，D-052；D-121 起反转的是「当前生效方向」）
log((await verticalMode()) === 'auto', '初始为自动判定');
await page.locator('.reader__title').click();
await page.keyboard.press('Shift');
await page.waitForTimeout(400);
log((await verticalMode()) === 'on', '单击左 Shift → 竖排');
await page.keyboard.press('Shift');
await page.waitForTimeout(400);
log((await verticalMode()) === 'off', '再按一次 → 横排');

// 按住 Shift 拖选（Shift 用于扩选时）不应切换
const pageBox = await page.locator('.pdf-page').first().boundingBox();
await page.keyboard.down('Shift');
await page.mouse.move(pageBox.x + pageBox.width * 0.2, pageBox.y + pageBox.height * 0.2);
await page.mouse.down();
await page.mouse.move(pageBox.x + pageBox.width * 0.6, pageBox.y + pageBox.height * 0.3, { steps: 8 });
await page.mouse.up();
await page.keyboard.up('Shift');
await page.waitForTimeout(300);
log((await verticalMode()) === 'off', '按住 Shift 拖选不触发切换');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// 3) 建一个词典词条，供链接指向
await page.getByRole('button', { name: '词典', exact: true }).click();
await page.waitForSelector('.dict', { timeout: 8000 });
await page.getByRole('button', { name: '＋ 新增' }).click();
await page.waitForSelector('.dict-editor__body');
await page.locator('.dict-editor__body input[placeholder="一个字"]').fill('训');
await page.locator('.dict-editor__body textarea').first().fill('训，说教也。从言川声。');
await page.locator('.meta-dialog__foot .btn--primary').click();
await page.waitForSelector('.dict__term', { timeout: 5000 });
log((await page.locator('.dict__term').innerText()) === '训', '词条「训」已建立');

// 4) 回文档：建一条批注并写笔记
await page.locator('.tab').first().click();
await page.waitForSelector('.pdf-page canvas');
await page.waitForTimeout(400);
const box = await page.locator('.pdf-page').first().boundingBox();
// 默认手型（D-111）：必须从文字上起拖，页面边距会变成平移
const start = await page.evaluate(() => {
  const span = document.querySelector('.pdf-page .textLayer span');
  if (!span) return null;
  const r = span.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
const sx = start ? start.x : box.x + box.width * 0.2;
const sy = start ? start.y : box.y + box.height * 0.2;
await page.mouse.move(sx, sy);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.3, { steps: 10 });
await page.mouse.up();
await page.waitForSelector('.sel-menu', { timeout: 5000 });
await page.locator('.sel-menu__item', { hasText: '词句' }).click();
await page.waitForSelector('.sidebar .card', { timeout: 5000 });
// 多行拖选是按行取交集的，锚点文本若照搬逐行拼接，立刻就是「找不到这段文字」（D-118）
log((await page.locator('.card__health').count()) === 0, '新建的多行批注没有「原位置找不到这段文字」');
await page.locator('.card__note').first().click();
await page.waitForSelector('.card__textarea');
await page.locator('.card__textarea').fill('训诂之学，见说文。');
await page.getByRole('button', { name: '保存', exact: true }).click();
await page.waitForTimeout(300);

// 5) 选中「训诂」→ 链 → 词典词条
await page.locator('.card__note').first().click();
await page.waitForSelector('.card__textarea');
await page.evaluate(() => {
  const ta = document.querySelector('.card__textarea');
  const at = ta.value.indexOf('训诂');
  ta.focus();
  ta.setSelectionRange(at, at + 2);
});
await page.getByRole('button', { name: '链', exact: true }).click();
await page.waitForSelector('.link-panel');
log(
  (await page.locator('.link-panel [aria-label="链接目标种类"] .seg__btn').count()) === 2,
  '链接面板有「书中文档 / 词典词条」两种目标',
);
// B-018：目标之外还要选定位方式（按页 / 按节 / 按批注）
log(
  (await page.locator('.link-panel [aria-label="定位方式"] .seg__btn').count()) === 3,
  '链接定位方式有按页 / 按节 / 按批注三种',
);
await page.locator('.link-panel .seg__btn', { hasText: '词典词条' }).click();
await page.waitForSelector('.link-panel select');
await page.locator('.link-panel select').selectOption({ index: 1 });
await page.getByRole('button', { name: '保存链接' }).click();
await page.waitForSelector('.card__link-go', { timeout: 5000 });
const linkText = await page.locator('.card__link-go').first().innerText();
log(linkText.includes('词典 · 训'), `链接已建立：${linkText}`);

// 6) 点链接 → 开词典标签并闪到该词条
await page.locator('.card__link-go').first().click();
await page.waitForSelector('.dict__entry--flash', { timeout: 8000 });
log(true, '点链接打开词典并高亮词条');
log((await page.locator('.dict__term').innerText()) === '训', '定位到的正是「训」');

// 7) 回文档：Ctrl 多段选中（D-053）
await page.locator('.tab').first().click();
await page.waitForSelector('.pdf-page canvas');
await page.waitForTimeout(400);
const box2 = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.move(box2.x + box2.width * 0.15, box2.y + box2.height * 0.35);
await page.mouse.down();
await page.mouse.move(box2.x + box2.width * 0.5, box2.y + box2.height * 0.4, { steps: 10 });
await page.mouse.up();
await page.waitForSelector('.sel-menu', { timeout: 5000 });
const firstQuote = await page.locator('.sel-menu__quote').innerText();
log((await page.locator('.sel-menu__parts').count()) === 0, `首段 <${firstQuote.trim().slice(0, 12)}> 无段数标记`);

await page.keyboard.down('Control');
await page.mouse.move(box2.x + box2.width * 0.15, box2.y + box2.height * 0.55);
await page.mouse.down();
await page.mouse.move(box2.x + box2.width * 0.5, box2.y + box2.height * 0.6, { steps: 10 });
await page.mouse.up();
await page.keyboard.up('Control');
await page.waitForTimeout(400);
const parts = await page.locator('.sel-menu__parts').innerText();
log(parts.includes('2 段'), `Ctrl 追加后段数：${parts}`);
log((await page.locator('.pdf-hit').count()) >= 2, `两段都显示命中：${await page.locator('.pdf-hit').count()} 块`);

await page.locator('.sel-menu__item', { hasText: '词句' }).click();
await page.waitForTimeout(500);
const annotations = await readAnnotations();
const multi = annotations[annotations.length - 1];
const multiAnchor = JSON.parse(multi.anchorJson);
log(multiAnchor.rects.length >= 2, `多段锚点矩形：${multiAnchor.rects.length}`);
log(multi.quoteText.includes(' '), `多段引文合并：${multi.quoteText.slice(0, 24)}`);

// 8) 手绘色盘（D-054）
await page.getByRole('button', { name: '手绘', exact: true }).click();
await page.waitForSelector('.ink-panel');
const beforeHex = await page.locator('.color-wheel__hex').inputValue();
const sv = await page.locator('.color-wheel__sv').boundingBox();
await page.mouse.click(sv.x + sv.width * 0.72, sv.y + sv.height * 0.28);
await page.waitForTimeout(200);
const afterHex = await page.locator('.color-wheel__hex').inputValue();
log(beforeHex !== afterHex, `色盘取色：${beforeHex} → ${afterHex}`);
// 色环取色（D-087）：点环的右上四分之一处换色相
const ring = await page.locator('.color-ring').boundingBox();
await page.mouse.click(ring.x + ring.width * 0.88, ring.y + ring.height * 0.22);
await page.waitForTimeout(200);
const hueHex = await page.locator('.color-wheel__hex').inputValue();
log(hueHex !== afterHex, `色相环改变颜色：${afterHex} → ${hueHex}`);

// 打开手绘面板即已选中笔（B-096）；再点一次是「退出绘制」，所以只在没选中时补点
const penBtn = page.locator('.ink-panel__seg .seg__btn', { hasText: '笔' }).first();
if ((await penBtn.getAttribute('aria-pressed')) !== 'true') await penBtn.click();
await page.waitForSelector('.ink-layer--active');
await page.waitForSelector('.ink-layer--active');
const pbox = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.move(pbox.x + 70, pbox.y + 90);
await page.mouse.down();
await page.mouse.move(pbox.x + 230, pbox.y + 140, { steps: 16 });
await page.mouse.up();
await page.waitForTimeout(400);
const overlays = await readOverlays();
const ink = overlays.find((o) => o.kind === 'ink');
const stroke = ink ? JSON.parse(ink.dataJson).strokes[0] : null;
log(Boolean(stroke) && stroke.color === hueHex.toLowerCase(), `笔画颜色取色盘值：${stroke?.color}`);

log(errors.length === 0, `控制台无报错${errors.length ? `：${errors[0]}` : ''}`);
await page.screenshot({ path: 'dist/smoke-stage5-reader.png' });

await browser.close();
