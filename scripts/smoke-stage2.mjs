/* eslint-disable no-undef */
// 阶段 2 浏览器冒烟：链接、手绘、贴图、失效态。运行前需 `npm i -D playwright --no-save` 并 `npx playwright install chromium`。
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = 'http://localhost:5173';
const A = path.resolve('fixtures/fixture-A-5pages.pdf');
const B = path.resolve('fixtures/fixture-B-12pages.pdf');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVQoU2P8z8Dwn4GBgYGJgYGBgYEBAA4eAQFz0h2yAAAAAElFTkSuQmCC',
  'base64',
);

const log = (ok, msg) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);

/** 读原件 SHA-256 前 8 字节：验证「批注后有源文件不变」 */
const originalHashes = (page) =>
  page.evaluate(async () => {
    const docs = JSON.parse(localStorage.getItem('jianzhu.documents') || '[]');
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('jianzhu', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const out = {};
    for (const doc of docs) {
      const key = doc.filePath.replace(/^idb:/, '').replace(/\.[^.]+$/, '');
      const bytes = await new Promise((resolve, reject) => {
        const request = db.transaction('files', 'readonly').objectStore('files').get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      out[doc.title] = Array.from(new Uint8Array(digest))
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    return out;
  });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(BASE, { waitUntil: 'networkidle' });

// 1) 导入两本
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([A, B]);
await page.waitForFunction(() => document.querySelectorAll('.book').length >= 2, null, { timeout: 20000 });
log(true, `导入两本：${await page.locator('.book__title').allInnerTexts()}`);
const hashesBefore = await originalHashes(page);

// 2) 打开第一本
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.waitForTimeout(600);

// 3) 拖选 → 词句
const box = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.45, { steps: 12 });
await page.mouse.up();
await page.waitForSelector('.sel-menu', { timeout: 5000 });
const picked = await page.locator('.sel-menu__quote').innerText();
log(picked.trim().length > 0, `选区命中：${picked.slice(0, 24)}`);
await page.locator('.sel-menu__item', { hasText: '词句' }).click();
await page.waitForSelector('.sidebar .card', { timeout: 5000 });
log(true, '词句批注已建立');

// 3.5) 全书批注：不再是「书笺」独立概念，入口在侧栏底部
await page.getByRole('button', { name: '＋ 全书批注' }).click();
await page.waitForTimeout(400);
const bookCard = page.locator('.card', { hasText: '全书' }).first();
const bookScope = await bookCard.locator('.card__scope').innerText();
log(bookScope === '全书', `全书批注入口可用，范围标签：${bookScope}`);
log((await page.locator('.tab__title').count()) === 1, '建全书批注不会切换标签');
await bookCard.locator('.card__del').click();
await page.waitForTimeout(300);

// 4) 写笔记
await page.locator('.card__note').first().click();
await page.waitForSelector('.card__textarea');
await page.locator('.card__textarea').fill('此可与正名篇互证，荀子所论尤详。');
await page.getByRole('button', { name: '保存', exact: true }).click();
await page.waitForTimeout(300);
log(true, '笔记已保存');

// 5) 选中「正名篇」→ 设为链接 → 目标第二本第 3 页
await page.locator('.card__note').first().click();
await page.waitForSelector('.card__textarea');
await page.evaluate(() => {
  const ta = document.querySelector('.card__textarea');
  const at = ta.value.indexOf('正名篇');
  ta.focus();
  ta.setSelectionRange(at, at + 3);
});
await page.getByRole('button', { name: '链', exact: true }).click();
await page.waitForSelector('.link-panel');
const options = await page.locator('.link-panel select').first().locator('option').allInnerTexts();
// D-068 起同书内链接开放：候选取「全部文档」，本书排在最后并标注「（本书）」
log(
  options.length === 2 && options[1].includes('（本书）') && !options[0].includes('（本书）'),
  `链接目标候选（跨书在前、本书在后）：${options.join(' / ')}`,
);
await page.locator('.link-panel select').first().selectOption({ index: 0 });
await page.locator('.link-panel .input--page').fill('3');
await page.getByRole('button', { name: '保存链接' }).click();
await page.waitForSelector('.card__link-go', { timeout: 5000 });
log(true, `链接已建立：${await page.locator('.card__link-go').first().innerText()}`);

// 6) 手绘一笔（侧栏 + 色盘 + 粗细，D-042）
await page.getByRole('button', { name: '手绘', exact: true }).click();
await page.waitForSelector('.ink-panel');
log(await page.locator('.ink-panel__color').count() === 6, `色盘 6 色：${await page.locator('.ink-panel__color').count()}`);
log(await page.locator('.ink-panel__chip').filter({ hasText: '中' }).count() === 1, '粗细挡位含「中」');
log((await page.locator('.ink-panel__seg .seg__btn').allInnerTexts()).includes('线') === false, '不再有与笔重复的「线」工具');
// 打开手绘面板即已选中笔（B-096）；再点一次是「退出绘制」，所以只在没选中时补点
const penBtn = page.locator('.ink-panel__seg .seg__btn', { hasText: '笔' }).first();
if ((await penBtn.getAttribute('aria-pressed')) !== 'true') await penBtn.click();
await page.waitForSelector('.ink-layer--active');
// 选朱色 + 粗，验证颜色与线宽写进笔画
await page.locator('.ink-panel__color[aria-label="朱"]').click();
await page.locator('.ink-panel__chip', { hasText: '粗' }).click();
const pbox = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.move(pbox.x + 60, pbox.y + 80);
await page.mouse.down();
await page.mouse.move(pbox.x + 240, pbox.y + 150, { steps: 20 });
await page.mouse.up();
await page.waitForTimeout(400);
let overlays = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.overlays') || '[]'));
const ink = overlays.find((o) => o.kind === 'ink');
log(Boolean(ink) && JSON.parse(ink.dataJson).strokes.length === 1, `笔迹落库：${ink ? JSON.parse(ink.dataJson).strokes.length : 0} 笔`);
log(Boolean(ink) && ink.pageIndex === 1, `笔迹页码：${ink?.pageIndex}`);
const firstStroke = ink ? JSON.parse(ink.dataJson).strokes[0] : null;
log(firstStroke?.color === '#b23a2e' && firstStroke?.width === 3.6, `笔画记下颜色与粗细：${firstStroke?.color} / ${firstStroke?.width}`);

// 7) 贴图
const imgChooser = page.waitForEvent('filechooser');
await page.locator('.ink-panel__wide', { hasText: '贴一张图' }).click();
await (await imgChooser).setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
await page.waitForSelector('.image-overlay', { timeout: 8000 });
overlays = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.overlays') || '[]'));
const image = overlays.find((o) => o.kind === 'image');
log(Boolean(image) && Boolean(image.filePath), `贴图落库：${image?.filePath}`);
await page.screenshot({ path: 'dist/smoke-stage2-reader.png' });

// 8) 橡皮按点擦：只擦中间 → 一笔裂成两段，而不是整笔消失（D-043）
await page.locator('.ink-panel__seg .seg__btn', { hasText: '橡皮' }).click();
await page.waitForSelector('.ink-layer--eraser');
await page.mouse.move(pbox.x + 120, pbox.y + 100);
await page.mouse.down();
await page.mouse.move(pbox.x + 180, pbox.y + 130, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(500);
overlays = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.overlays') || '[]'));
const inkAfter = overlays.find((o) => o.kind === 'ink');
const afterStrokes = inkAfter ? JSON.parse(inkAfter.dataJson).strokes : [];
log(afterStrokes.length >= 2, `橡皮把一笔擦成多段：${afterStrokes.length} 段`);
log(afterStrokes.every((s) => s.color === '#b23a2e'), '擦除后仍保留原色');

// 8b) 沿原笔迹擦一遍 → 记录删除
await page.mouse.move(pbox.x + 55, pbox.y + 76);
await page.mouse.down();
await page.mouse.move(pbox.x + 245, pbox.y + 154, { steps: 60 });
await page.mouse.up();
await page.mouse.move(pbox.x + 245, pbox.y + 154);
await page.mouse.down();
await page.mouse.move(pbox.x + 55, pbox.y + 76, { steps: 60 });
await page.mouse.up();
await page.waitForTimeout(500);
overlays = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.overlays') || '[]'));
log(!overlays.find((o) => o.kind === 'ink'), `全擦后笔迹记录已清：${overlays.find((o) => o.kind === 'ink') ? '仍存在' : '已删除'}`);

// 9) 退出绘制 → 贴图可拖动 → 点链接跳转
await page.locator('.ink-panel__foot .btn', { hasText: '退出绘制' }).click();
await page.waitForTimeout(200);
const overlayEl = page.locator('.image-overlay').first();
const leftBefore = await overlayEl.evaluate((el) => el.style.left);
const ibox = await overlayEl.boundingBox();
await page.mouse.move(ibox.x + ibox.width / 2, ibox.y + ibox.height / 2);
await page.mouse.down();
await page.mouse.move(ibox.x + ibox.width / 2 + 70, ibox.y + ibox.height / 2 + 50, { steps: 10 });
await page.mouse.up();
const leftAfter = await overlayEl.evaluate((el) => el.style.left);
log(leftBefore !== leftAfter, `贴图可拖动：${leftBefore} → ${leftAfter}`);

// 面板互斥（D-058）：手绘面板会收起批注侧栏，跳转前要重新打开
await page.getByRole('button', { name: '批注', exact: true }).click();
await page.waitForSelector('.card__link-go', { timeout: 5000 });
await page.locator('.card__link-go').first().click();
await page.waitForSelector('.pdf-pulse', { timeout: 8000 });
log(true, '跳转后出现闪烁定位');
const tabs = await page.locator('.tab__title').allInnerTexts();
log(tabs.length === 2, `标签数：${tabs.length}（${tabs.join(' / ')}）`);
const activeTab = await page.locator('.tab--active .tab__title').innerText();
log(true, `当前主标签：${activeTab}`);

// 10) 刷新后仍在
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const overlaysAfterReload = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.overlays') || '[]'));
log(overlaysAfterReload.some((o) => o.kind === 'image'), '刷新后贴图仍在');

const hashesAfter = await originalHashes(page);
log(
  JSON.stringify(hashesBefore) === JSON.stringify(hashesAfter),
  `源文件 SHA-256 未变：${JSON.stringify(hashesAfter)}`,
);

// 11) 回归：开目录后切竖向，目录不能被清空（D-045 的根因）
await page.locator('.book', { hasText: 'fixture-A' }).first().click();
await page.waitForSelector('.pdf-page', { timeout: 20000 });
await page.waitForTimeout(600);
await page.getByRole('button', { name: '目录' }).click();
await page.waitForTimeout(600);
const tocBefore = await page.locator('.toc__item').count();
await page.getByRole('button', { name: '设置' }).click();
await page.waitForSelector('.settings');
// 文字方向是三态分段按钮（D-121），点「竖排」再点回「自动」
await page.locator('.settings .seg__btn', { hasText: '竖排' }).first().click();
await page.waitForTimeout(800);
await page.keyboard.press('Escape');
await page.waitForTimeout(800);
const tocAfter = await page.locator('.toc__item').count();
log(tocAfter === tocBefore && tocBefore > 0, `切竖向后目录仍在：${tocBefore} → ${tocAfter}`);
await page.getByRole('button', { name: '设置' }).click();
await page.waitForSelector('.settings');
await page.locator('.settings .seg__btn', { hasText: '自动' }).first().click();
await page.keyboard.press('Escape');
await page.waitForTimeout(300);

// 12) 目标文档被删 → 链接灰显失效（删除入口在阶段 3，这里直接改数据模拟）
await page.evaluate(() => {
  const docs = JSON.parse(localStorage.getItem('jianzhu.documents') || '[]');
  localStorage.setItem('jianzhu.documents', JSON.stringify(docs.filter((d) => d.title !== 'fixture-A-5pages')));
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.getByRole('button', { name: '批注', exact: true }).click();
await page.waitForSelector('.card', { timeout: 5000 });
const orphan = page.locator('.card__link--orphan').first();
log((await orphan.count()) === 1, '目标文档删除后链接呈失效态');
log(await orphan.locator('.card__link-go').isDisabled(), '失效链接不可点击');

await page.screenshot({ path: 'dist/smoke-stage2.png' });
console.log('CONSOLE ERRORS:', errors.length ? errors.slice(0, 6) : 'none');
await browser.close();
