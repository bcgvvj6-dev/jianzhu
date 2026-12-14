/**
 * 导出冒烟：批注 Markdown / 录文 TXT。
 * 用法：先 npm run dev（5173），再 node scripts/smoke-export.mjs
 *
 * 重点看两件事：
 * 1. 文件真的落到了磁盘上（走平台层的 saveTextFile，浏览器实现是 Blob 下载）；
 * 2. 录文的**分行**是对的——文本项直接 join 会把整页粘成一条长行，
 *    这里用「最长行长度」和「行数 > 页数」把这种退化挡住。
 */
/* eslint-disable no-undef -- 页面内的 evaluate 跑在浏览器上下文 */
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (cond, label, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && extra !== undefined ? `  ← ${extra}` : ''}`);
  if (!cond) failures += 1;
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });

/* ---------- 1. 导入一本 PDF ---------- */
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([join(here, '..', 'fixtures', 'fixture-A-5pages.pdf')]);
await page.waitForSelector('.book');

/* ---------- 2. 种一条批注（选区拖拽在冒烟里不稳，直接写存储） ---------- */
const docId = await page.evaluate(() => JSON.parse(localStorage.getItem('jianzhu.documents') || '[]')[0].id);
await page.evaluate((id) => {
  const rows = [
    {
      id: 'smoke-a1',
      docId: id,
      category: 'explain',
      scope: 'text',
      anchorJson: JSON.stringify({
        kind: 'pdf',
        page: 1,
        rects: [[100, 100, 200, 120]],
        prefix: '',
        suffix: '',
        text: '學而時習之',
      }),
      quoteText: '學而時習之',
      noteMd: '**习**，鸟数飞也。\n\n> 引《说文》',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];
  localStorage.setItem('jianzhu.annotations', JSON.stringify(rows));
  const links = [
    { id: 'smoke-l1', annotationId: 'smoke-a1', label: '说文', targetKind: 'doc', targetDocId: id, targetAnchorJson: '{"kind":"page","page":3}' },
  ];
  localStorage.setItem('jianzhu.links', JSON.stringify(links));
}, docId);

await page.reload({ waitUntil: 'networkidle' });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page');
await page.waitForTimeout(700);

/* ---------- 3. 「更多」菜单里两个导出入口都在 ---------- */
await page.locator('.reader__more').click();
await page.waitForSelector('.menu');
const menuItems = await page.locator('.menu button').allInnerTexts();
check(menuItems.some((t) => t.includes('导出批注')), '菜单里有「导出批注（Markdown）」', JSON.stringify(menuItems));
check(menuItems.some((t) => t.includes('导出录文')), '菜单里有「导出录文（TXT）」', JSON.stringify(menuItems));

/* ---------- 4. 批注 Markdown ---------- */
const mdDownload = page.waitForEvent('download');
await page.locator('.menu button', { hasText: '导出批注' }).click();
const mdFile = await mdDownload;
const md = readFileSync(await mdFile.path(), 'utf8');
check(/\.md$/.test(mdFile.suggestedFilename()), '文件名以 .md 结尾', mdFile.suggestedFilename());
check(md.startsWith('# '), '有书名一级标题', md.split('\n')[0]);
check(md.includes('- 批注：1 条'), '文件头写了批注条数');
check(md.includes('## 解释（1）'), '按类别分组，标题带计数');
check(md.includes('### 第 1 页 · 字词句'), '定位写成「第 1 页 · 字词句」');
check(md.includes('> 學而時習之'), '引文在引用块里');
check(md.includes('**习**'), '笔记保留 Markdown 粗体');
check(/链接：说文 → /.test(md), '链接导出成人话描述');

/* ---------- 5. 录文 TXT ---------- */
await page.locator('.reader__more').click();
const txtDownload = page.waitForEvent('download');
await page.locator('.menu button', { hasText: '导出录文' }).click();
const txtFile = await txtDownload;
const txt = readFileSync(await txtFile.path(), 'utf8');
check(/\.txt$/.test(txtFile.suggestedFilename()), '文件名以 .txt 结尾', txtFile.suggestedFilename());
check(txt.includes('含手工补字'), '文件头写明录文边界（含补字 / 不含手绘）');
check(txt.includes('第 1 页') && txt.includes('第 5 页'), '逐页分段，5 页都在');

const lines = txt.split('\n').map((l) => l.trim()).filter((l) => l !== '');
const bodyLines = lines.filter((l) => !/^第 \d+ 页$/.test(l) && !l.startsWith('录文导出于') && !l.startsWith('说明：') && !l.startsWith('作者：') && l !== 'fixture-A-5pages');
const longest = bodyLines.reduce((max, l) => Math.max(max, [...l].length), 0);
check(bodyLines.length > 5, '正文行数多于页数（说明按行还原生效了）', `bodyLines=${bodyLines.length}`);
check(longest < 200, '最长一行不超过 200 字（不是整页粘成一条）', `longest=${longest}`);
check(!/\n{3,}/.test(txt), '没有连续空行堆在一起');

check(errs.length === 0, '无控制台错误', errs.slice(0, 3).join(' | '));

await browser.close();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
