/**
 * 编辑与分类冒烟（D-048 / D-049）：
 * 阅读器改书名、PDF 手动目录（添加/导入/优先级）、书架分类筛选、刷新持久化。
 * 用法：先 npm run dev（5173），再 node scripts/smoke-edit.mjs
 */
/* eslint-disable no-undef -- 页面内的 evaluate 跑在浏览器上下文 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const FIX = (name) => join(here, '..', 'fixtures', name);

let pass = 0;
let fail = 0;
const ok = (cond, label) => {
  if (cond) {
    pass += 1;
    console.log(`PASS  ${label}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${label}`);
  }
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });

// 导入两本：A 有 3 条内嵌书签，C 没有
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([FIX('fixture-A-5pages.pdf'), FIX('fixture-C-30pages.pdf')]);
await page.waitForFunction(() => document.querySelectorAll('.book').length === 2);

const openBook = async (name) => {
  await page.locator('.book', { hasText: name }).first().click();
  await page.waitForSelector('.pdf-page', { timeout: 20000 });
  await page.waitForTimeout(700);
};

// 1) 阅读器顶栏「编辑」改书名 + 分类
await openBook('fixture-A');
ok((await page.locator('.reader__title').innerText()).includes('fixture-A'), '打开的是 A');
await page.locator('.reader__bar').getByRole('button', { name: '书籍信息', exact: true }).click();
await page.waitForSelector('.meta-dialog');
const fields = page.locator('.meta-dialog__field input');
await fields.nth(0).fill('荀子集解');
await fields.nth(1).fill('王先谦');
await fields.nth(4).fill('经部');
await page.locator('.meta-dialog__foot .btn--primary').click();
await page.waitForTimeout(300);
ok((await page.locator('.reader__title').innerText()) === '荀子集解', '阅读器标题即时更新');
ok((await page.locator('.tab__title').allInnerTexts()).includes('荀子集解'), '标签栏标题同步更新');

// 2) 目录：内嵌 3 条
await page.locator('.reader__bar').getByRole('button', { name: '目录', exact: true }).click();
await page.waitForTimeout(700);
ok((await page.locator('.toc__item').count()) === 3, `PDF 内嵌书签 3 条：${await page.locator('.toc__item').count()}`);

// 3) 手动目录：加一条 → 顶掉内嵌（自定义优先）
await page.locator('.toc__bar').getByRole('button', { name: '编辑目录', exact: true }).click();
await page.waitForSelector('.toc-editor');
await page.getByRole('button', { name: '添加当前页', exact: true }).click();
await page.locator('.toc-editor__row .toc-editor__title').first().fill('劝学篇');
await page.locator('.toc-editor .btn--primary').click();
await page.waitForTimeout(500);
ok((await page.locator('.toc__item').count()) === 1, `自定义目录覆盖内嵌：${await page.locator('.toc__item').count()} 条`);
ok((await page.locator('.toc__item').first().innerText()).includes('劝学篇'), '自定义条目显示正确');

// 4) 从内嵌书签导入（去重后应有 4 条）
await page.locator('.toc__bar').getByRole('button', { name: '编辑目录', exact: true }).click();
await page.waitForSelector('.toc-editor');
await page.getByRole('button', { name: '从内嵌书签导入', exact: true }).click();
await page.waitForTimeout(200);
await page.locator('.toc-editor .btn--primary').click();
await page.waitForTimeout(500);
const afterImport = await page.locator('.toc__item').count();
ok(afterImport === 4, `导入内嵌书签后 4 条：${afterImport}`);

// 5) 无书签的 C：手动加两条并按页码跳转
await page.locator('.reader__bar').getByRole('button', { name: '‹ 书架', exact: false }).click();
await page.waitForSelector('.book');
await openBook('fixture-C');
await page.locator('.reader__bar').getByRole('button', { name: '目录', exact: true }).click();
await page.waitForTimeout(500);
ok((await page.locator('.toc__item').count()) === 0, 'C 没有目录');
ok(
  (await page.locator('.toc__empty').first().innerText()).includes('编辑目录'),
  '空目录提示引导去编辑',
);
await page.locator('.toc__bar').getByRole('button', { name: '编辑目录', exact: true }).click();
await page.waitForSelector('.toc-editor');
await page.getByRole('button', { name: '添加当前页', exact: true }).click();
await page.locator('.toc-editor__row .toc-editor__title').first().fill('开篇');
await page.getByRole('button', { name: '添加当前页', exact: true }).click();
await page.locator('.toc-editor__row .toc-editor__page').nth(1).fill('5');
await page.locator('.toc-editor__row .toc-editor__title').nth(1).fill('卷中');
await page.locator('.toc-editor .btn--primary').click();
await page.waitForTimeout(500);
ok((await page.locator('.toc__item').count()) === 2, 'C 手动目录 2 条');
await page.locator('.toc__item', { hasText: '卷中' }).click();
await page.waitForTimeout(600);
ok((await page.locator('.input--page').inputValue()) === '5', `点目录项跳到第 5 页：${await page.locator('.input--page').inputValue()}`);

// 6) 书架分类筛选
await page.locator('.reader__bar').getByRole('button', { name: '‹ 书架', exact: false }).click();
await page.waitForSelector('.book');
ok((await page.locator('.book', { hasText: '荀子集解' }).count()) === 1, '书架显示改后的书名');
ok((await page.locator('.book__cat').allInnerTexts()).includes('经部'), '封面显示分类角标');
const chips = await page.locator('.shelf-cats .chip').allInnerTexts();
ok(chips.some((t) => t.includes('经部')) && chips.some((t) => t.includes('未分类')), `分类筛选条：${chips.join(' / ')}`);
await page.locator('.shelf-cats .chip', { hasText: '经部' }).click();
await page.waitForTimeout(200);
ok((await page.locator('.book').count()) === 1 && (await page.locator('.book').innerText()).includes('荀子集解'), '按「经部」筛选只剩 A');
await page.locator('.shelf-cats .chip', { hasText: '未分类' }).click();
await page.waitForTimeout(200);
ok((await page.locator('.book').count()) === 1 && (await page.locator('.book').innerText()).includes('fixture-C'), '按「未分类」筛选只剩 C');
await page.locator('.shelf-cats .chip', { hasText: '全部' }).click();
await page.waitForTimeout(200);
ok((await page.locator('.book').count()) === 2, '「全部」恢复两本');

// 7) 刷新持久化：书名、分类、手动目录都还在
await page.reload({ waitUntil: 'networkidle' });
await page.waitForSelector('.book');
ok((await page.locator('.book', { hasText: '荀子集解' }).count()) === 1, '刷新后书名仍在');
await openBook('fixture-C');
await page.locator('.reader__bar').getByRole('button', { name: '目录', exact: true }).click();
await page.waitForTimeout(600);
ok((await page.locator('.toc__item').count()) === 2, '刷新后手动目录仍在');

// 8) 搜索命中分类名
await page.locator('.reader__bar').getByRole('button', { name: '‹ 书架', exact: false }).click();
await page.waitForSelector('.book');
await page.locator('.home__search').fill('经部');
await page.waitForTimeout(250);
ok((await page.locator('.book').count()) === 1, '搜索「经部」按分类命中');

await page.screenshot({ path: join(here, '..', 'dist', 'smoke-edit.png') });
console.log(`\n${pass} PASS / ${fail} FAIL`);
console.log('CONSOLE ERRORS:', errs.length ? errs.join(' | ') : 'none');
await browser.close();
process.exit(fail > 0 ? 1 : 0);
