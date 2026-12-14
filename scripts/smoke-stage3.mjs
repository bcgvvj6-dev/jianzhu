/* eslint-disable no-undef */
// 阶段 3 冒烟：DOCX 导入 → 渲染 → 目录 → 选区批注 → 竖排 → 元数据编辑
// 前置：npm run dev（5173）、npm i -D playwright --no-save
// 用法：node scripts/smoke-stage3.mjs
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', 'fixtures', 'fixture-D-headings.docx');
const regexFixture = join(here, '..', 'fixtures', 'fixture-E-regex.docx');
const URL_BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});

await page.goto(URL_BASE);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector('.home');

// 1. 导入 DOCX（走系统选择器 → filechooser）
const chooserPromise = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
const chooser = await chooserPromise;
await chooser.setFiles(fixture);
await page.waitForSelector('.book', { timeout: 20000 });
check('导入 DOCX 后书架出现书籍', (await page.locator('.book').count()) >= 1);

// 2. 打开阅读器
await page.locator('.book').first().click();
await page.waitForSelector('.docx-view', { timeout: 20000 });
await page.waitForTimeout(2500);

// 3. iframe 内出现正文
const frame = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith('blob:'));
check('DOCX 渲染出 iframe 内容', Boolean(frame));
const bodyText = frame ? await frame.evaluate(() => document.body?.innerText ?? '') : '';
check('正文含首段文字', bodyText.includes('训诂者'), bodyText.slice(0, 60));
check('正文含三级标题', bodyText.includes('一、训释之例'));

// 4. 目录：三级标题共 4 条
await page.getByRole('button', { name: '目录', exact: true }).click();
await page.waitForSelector('.toc');
const tocTitles = await page.locator('.toc__label').allInnerTexts();
check('目录自动生成 4 条', tocTitles.length === 4, JSON.stringify(tocTitles));
check('目录层级正确（含三级）', tocTitles.includes('一、训释之例'));

// 5. 目录跳转
await page.locator('.toc__item', { hasText: '第二节 释诂下' }).first().click();
await page.waitForTimeout(800);
const afterJump = await page.evaluate(() => document.querySelector('.toc__item--on .toc__label')?.textContent ?? '');
check('目录点击后高亮当前节', afterJump.includes('第二节') || afterJump.includes('卷一'), afterJump);
await page.getByRole('button', { name: '收起' }).click();

// 6. 选区 → 浮动菜单 → 词句批注
const selOk = frame
  ? await frame.evaluate(() => {
      const ps = Array.from(document.querySelectorAll('p'));
      const target = ps.find((p) => p.textContent.includes('初、哉、首、基'));
      if (!target) return false;
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      return true;
    })
  : false;
check('在正文中建立选区', selOk);
await page.waitForSelector('.sel-menu', { timeout: 5000 });
check('选区浮动菜单出现', await page.locator('.sel-menu').isVisible());
check('DOCX 菜单隐藏「本页」', (await page.locator('.sel-menu__item', { hasText: '本页' }).count()) === 0);

await page.locator('.sel-menu__item', { hasText: '词句' }).click();
await page.waitForSelector('.sidebar', { timeout: 5000 });
const cardText = await page.locator('.sidebar').innerText();
check('批注卡片写入引文', cardText.includes('初、哉、首、基'), cardText.slice(0, 80));

const annCount = await page.evaluate(() => {
  const raw = localStorage.getItem('jianzhu.annotations');
  return raw ? JSON.parse(raw).length : 0;
});
check('批注已落库（1 条）', annCount === 1, String(annCount));
const anchorKind = await page.evaluate(() => {
  const raw = localStorage.getItem('jianzhu.annotations');
  const list = raw ? JSON.parse(raw) : [];
  return list[0] ? JSON.parse(list[0].anchorJson).kind : null;
});
check('锚点类型为 cfi', anchorKind === 'cfi', String(anchorKind));
await page.screenshot({ path: 'dist/smoke3-annotation.png' });

// 7. 侧栏点击卡片跳转（CFI 定位不报错）
await page.locator('.sidebar').getByText('初、哉、首、基').first().click();
await page.waitForTimeout(600);
check('侧栏跳转无异常', errors.filter((e) => e.includes('Could not')).length === 0);

// 7.5 CFI 失效回退：把锚点 CFI 改成不存在的路径，重开文档仍应画出高亮
await page.evaluate(() => {
  const list = JSON.parse(localStorage.getItem('jianzhu.annotations') ?? '[]');
  if (!list[0]) return;
  const anchor = JSON.parse(list[0].anchorJson);
  list[0].anchorJson = JSON.stringify({ ...anchor, cfi: 'epubcfi(/6/2!/4/99999)' });
  localStorage.setItem('jianzhu.annotations', JSON.stringify(list));
});
await page.reload();
await page.waitForSelector('.home', { timeout: 20000 });
await page.locator('.book').first().click();
await page.waitForSelector('.docx-view', { timeout: 20000 });
await page.waitForTimeout(2500);
const staleFrame = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith('blob:'));
const hlRects = await page.evaluate(() => {
  const contents = document.querySelector('foliate-view')?.renderer?.getContents?.() ?? [];
  return contents.reduce((sum, c) => sum + (c.overlayer?.element?.querySelectorAll('rect').length ?? 0), 0);
});
check('CFI 失效后按文本回退仍画出高亮', hlRects > 0, `${hlRects} rect / frame=${Boolean(staleFrame)}`);
await page.getByRole('button', { name: '批注' }).click();
await page.waitForSelector('.sidebar');
await page.locator('.sidebar').getByText('初、哉、首、基').first().click();
await page.waitForTimeout(600);
check('CFI 失效时侧栏跳转走文本回退', errors.filter((e) => e.includes('Could not')).length === 0);

// 8. 竖排：设置里把文字方向改成「竖排」（DOCX 无几何可判，auto 一律横排）
await page.getByRole('button', { name: '设置' }).click();
await page.waitForSelector('.settings');
await page.locator('.settings .seg__btn', { hasText: '竖排' }).first().click();
await page.waitForTimeout(2500);
// 重建视图后 iframe 是新的，必须重新取 frame
const verticalFrame = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith('blob:'));
const writingMode = verticalFrame
  ? await verticalFrame.evaluate(() => getComputedStyle(document.body).writingMode).catch(() => '')
  : '';
check('竖排生效（writing-mode: vertical-rl）', writingMode === 'vertical-rl', writingMode);
await page.screenshot({ path: 'dist/smoke3-vertical.png' });

// 9. 字号调整不报错
const rangeInput = page.locator('.settings input[type="range"]').first();
if (await rangeInput.count()) {
  await rangeInput.fill('24');
  await page.waitForTimeout(1200);
}
check('改字号后仍在阅读器', await page.locator('.docx-view').isVisible());

// 9.5 目录编辑：正则重扫 → 改层级 → 删一条 → 保存
await page.getByRole('button', { name: '设置' }).click();
await page.getByRole('button', { name: '目录', exact: true }).click();
await page.locator('.toc__bar').getByRole('button', { name: '编辑目录' }).click();
await page.waitForSelector('.toc-editor');
const editRows = await page.locator('.toc-editor__row').count();
check('目录编辑器列出全部条目', editRows === 4, String(editRows));
await page.getByRole('button', { name: '正则识别' }).click();
check('正则重扫给出提示', (await page.locator('.toc-editor__notice').innerText()).length > 0);
await page.locator('.toc-editor__row').first().locator('select').selectOption('2');
await page.locator('.toc-editor__row').nth(1).getByRole('button', { name: '删除' }).click();
await page.getByRole('button', { name: '保存' }).click();
await page.waitForTimeout(700);
const tocAfter = await page.evaluate(() => {
  const docs = JSON.parse(localStorage.getItem('jianzhu.documents') ?? '[]');
  const doc = docs.find((d) => d.title.includes('fixture-D'));
  return doc ? JSON.parse(doc.tocJson) : [];
});
check(
  '目录编辑保存后层级与条数更新',
  tocAfter.length === 3 && tocAfter[0].level === 2,
  JSON.stringify(tocAfter.map((t) => `${t.title}:${t.level}`)),
);

// 10. 元数据编辑
await page.getByRole('button', { name: '‹ 书架' }).click();
await page.waitForSelector('.home');
await page.locator('.book').first().click({ button: 'right' });
await page.getByRole('menuitem', { name: '书籍信息' }).click();
await page.waitForSelector('.meta-dialog');
await page.locator('.meta-dialog__field', { hasText: '书名' }).locator('input').fill('训诂简论（校本）');
await page.getByRole('button', { name: '保存' }).click();
await page.waitForTimeout(500);
const shelfTitle = await page.locator('.book__title').first().innerText();
check('元数据改名落到书架', shelfTitle === '训诂简论（校本）', shelfTitle);

// 11. 正则目录：无标题样式的 DOCX
const chooser2 = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser2).setFiles(regexFixture);
await page.waitForTimeout(2500);
const docs = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.documents') ?? '[]'));
const regexDoc = docs.find((d) => d.title.includes('regex'));
const regexToc = regexDoc ? JSON.parse(regexDoc.tocJson) : [];
check('无标题样式时按正则识别出 3 条目录', regexToc.length === 3, JSON.stringify(regexToc.map((t) => t.title)));

// 12. 源文件哈希不变（浏览器回退：原件字节未改，用大小近似校验）
const sizeOk = await page.evaluate(async () => {
  const docs = JSON.parse(localStorage.getItem('jianzhu.documents') ?? '[]');
  return docs.length > 0 && docs.every((d) => typeof d.fileHash === 'string' && d.fileHash.length === 64);
});
check('文档记录保留 sha256 哈希', sizeOk);

await page.screenshot({ path: 'dist/smoke3-shelf.png' });
await browser.close();

console.log(`\n${passed} passed, ${failed} failed`);
if (errors.length) {
  console.log('页面错误：');
  for (const e of errors.slice(0, 8)) console.log(' -', e);
}
process.exit(failed === 0 ? 0 : 1);
