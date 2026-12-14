/**
 * 导入格式指引冒烟（P5）：拿不支持的格式去导入，应当给「能照着做」的指引。
 * 用法：先 npm run dev（5173），再 node scripts/smoke-format.mjs
 */
/* eslint-disable no-undef -- 页面内的 evaluate 跑在浏览器上下文 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

let failures = 0;
const check = (cond, label, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && extra !== undefined ? `  ← ${extra}` : ''}`);
  if (!cond) failures += 1;
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// 剪贴板要显式授权，否则「已复制」永远出不来，测的就不是真路径
await context.grantPermissions(['clipboard-read', 'clipboard-write']);
const page = await context.newPage();
const errs = [];
page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });

async function importFake(name, mimeType, bytes) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入', exact: true }).click();
  await (await chooser).setFiles([{ name, mimeType, buffer: Buffer.from(bytes) }]);
  await page.waitForSelector('.notice--error');
  return page.locator('.notice--error').innerText();
}

/* ---------- 1. EPUB：报错要说清是什么、要怎么办 ---------- */
const epubMsg = await importFake('论语义疏.epub', 'application/epub+zip', 'PK\u0003\u0004fake');
check(epubMsg.includes('EPUB'), '报错里点名 EPUB', epubMsg);
check(epubMsg.includes('PDF'), '报错里说清要去转 PDF', epubMsg);
check(epubMsg.includes('怎么转换'), '报错行给了「怎么转换？」入口', epubMsg);

/* ---------- 2. 指引弹层 ---------- */
await page.getByRole('button', { name: '怎么转换？' }).click();
await page.waitForSelector('.convert-steps');
check((await page.locator('.meta-dialog__title').innerText()).includes('PDF'), '弹层标题点明目标格式');
const steps = await page.locator('.convert-steps li').count();
check(steps >= 3, '分步说明至少三步', `steps=${steps}`);
const cmd = await page.locator('.convert-cmd__code').innerText();
check(cmd.includes('ebook-convert'), '给了可复制的 Calibre 命令', cmd);
check(/ebook-convert "[^"]+\.epub"/.test(cmd), '命令里带了 EPUB 文件名占位', cmd);

await page.getByRole('button', { name: '复制命令' }).click();
await page.waitForFunction(() => document.querySelector('.convert-cmd .btn')?.textContent === '已复制');
check(true, '点复制后按钮变「已复制」');
const clip = await page.evaluate(() => navigator.clipboard.readText());
check(clip.includes('ebook-convert'), '剪贴板里确实是那条命令', clip);

await page.getByRole('button', { name: '知道了' }).click();
check((await page.locator('.meta-dialog').count()) === 0, '「知道了」关掉弹层');

/* ---------- 3. 窄屏：命令块不撑破弹层 ---------- */
await page.setViewportSize({ width: 360, height: 720 });
await page.getByRole('button', { name: '怎么转换？' }).click();
await page.waitForSelector('.convert-cmd');
const box = await page.locator('.meta-dialog__box').boundingBox();
const cmdBox = await page.locator('.convert-cmd__code').boundingBox();
check(box !== null && cmdBox !== null && cmdBox.x + cmdBox.width <= box.x + box.width + 1, '360px 下命令块不溢出弹层', `${cmdBox?.x}+${cmdBox?.width} vs ${box?.x}+${box?.width}`);
await page.getByRole('button', { name: '知道了' }).click();

/* ---------- 4. 认不出的格式：也给通用说明，不出现空弹层 ---------- */
await page.setViewportSize({ width: 1280, height: 900 });
await page.getByRole('button', { name: '关闭' }).click();
const docMsg = await importFake('某书.doc', 'application/msword', 'D0CF11E0');
check(docMsg.includes('PDF'), '老 .doc 也指向 PDF', docMsg);
await page.getByRole('button', { name: '怎么转换？' }).click();
await page.waitForSelector('.convert-steps');
check((await page.locator('.convert-cmd').count()) === 0, '没有明确命令时不显示空的命令块');
await page.getByRole('button', { name: '知道了' }).click();

/* ---------- 5. 正常的 PDF 不受影响 ---------- */
await page.getByRole('button', { name: '关闭' }).click();
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([join(here, '..', 'fixtures', 'fixture-A-5pages.pdf')]);
await page.waitForSelector('.book');
check((await page.locator('.book').count()) === 1, 'PDF 仍能正常导入');

check(errs.length === 0, '无控制台错误', errs.slice(0, 3).join(' | '));

await browser.close();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
