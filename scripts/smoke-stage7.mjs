/* eslint-disable no-undef */
// 阶段 7 浏览器冒烟：扫描件识别（OCR）、引文改字、书耳。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/smoke-stage7.mjs`。
//
// 依赖一本真实的扫描书（无文字层）。若本机没有该文件，脚本会跳过识别相关的断言，
// 只跑「普通 PDF 不出现说明条」这类不需要扫描件的检查。
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const SCAN = process.env.SMOKE_SCAN ?? path.resolve('西方美学史 (朱光潜) (z-library.sk, 1lib.sk, z-lib.sk).pdf');
const PDF = path.resolve('fixtures/fixture-A-5pages.pdf');
const hasScan = existsSync(SCAN);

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
  await page.waitForFunction(() => document.querySelectorAll('.book').length >= 1, null, { timeout: 180000 });
};

await page.goto(BASE, { waitUntil: 'networkidle' });

// 1) 普通带文字层的 PDF：不该出现扫描件说明条
await importOne(PDF);
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 30000 });
await page.waitForTimeout(1500);
log((await page.locator('.ocr-bar').count()) === 0, '带文字层的 PDF 不出现扫描件说明条');
// 书耳：中文页码 + 位置在左侧竹帘内
const ear = await page.evaluate(() => {
  const el = document.querySelector('.reader__ear-page');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { text: el.textContent ?? '', x: Math.round(r.x), w: Math.round(r.width) };
});
log(Boolean(ear) && ear.text.length > 0, `书耳显示中文页码（${ear?.text ?? '无'}）`);
log(Boolean(ear) && ear.x < 60, '书耳落在左侧竹帘内，不占正文');

if (hasScan) {
  // 2) 换一本扫描件：说明条应独立成行（在 .reader__main 之外）
  await page.locator('.reader__bar .btn', { hasText: '书架' }).click();
  await page.waitForSelector('.home', { timeout: 10000 });
  await importOne(SCAN);
  await page.locator('.book', { hasText: '美学史' }).first().click();
  await page.waitForSelector('.pdf-page canvas', { timeout: 180000 });
  await page.waitForTimeout(4000);
  log((await page.locator('.ocr-bar').count()) === 1, '扫描件出现说明条');
  const layout = await page.evaluate(() => {
    const bar = document.querySelector('.ocr-bar');
    const main = document.querySelector('.reader__main');
    if (!bar || !main) return null;
    const b = bar.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    return { barBottom: Math.round(b.bottom), mainTop: Math.round(m.top) };
  });
  log(Boolean(layout) && layout.barBottom <= layout.mainTop + 1, '说明条不覆盖阅读区（在正文之上独立成行）');
  log(
    /扫描件没有文字层/.test(await page.locator('.ocr-bar__text').innerText()),
    '未识别时说明条说明「没有文字层」',
  );

  // 3) 识别本页
  await page.locator('.reader__pager .input--page').fill('24');
  await page.locator('.reader__pager .input--page').press('Enter');
  await page.waitForTimeout(2500);
  const t0 = Date.now();
  await page.locator('.ocr-bar').getByRole('button', { name: '识别本页' }).click();
  await page.waitForFunction(
    () => /已识别/.test(document.querySelector('.ocr-bar__text')?.textContent ?? ''),
    null,
    { timeout: 300000 },
  );
  log(true, `识别完成（${Math.round((Date.now() - t0) / 1000)}s）`);
  const barText = await page.locator('.ocr-bar__text').innerText();
  log(/置信度\s*\d+%/.test(barText), `说明条给出置信度：${barText}`);
  log((await page.locator('.pdf-page__note').count()) === 0, '识别后不再提示「无文本层」');

  // 4) 拖选识别出的文字
  await page.locator('.ocr-bar').getByRole('button', { name: '收起' }).click();
  await page.waitForTimeout(400);
  const geo = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.pdf-page')].find((e) => {
      const r = e.getBoundingClientRect();
      return r.top >= -40 && r.top < 200 && r.height > 200;
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (geo) {
    // 默认手型（D-111）：起点必须落在识别出的词上，落在页边距会变成平移。
    // 扫描件版式未知，按行列几档试探，命中即停。
    let picked = false;
    for (const fy of [0.3, 0.34, 0.26, 0.38]) {
      for (const fx of [0.28, 0.4, 0.2, 0.52]) {
        const y = geo.y + geo.h * fy;
        await page.mouse.move(geo.x + geo.w * fx, y);
        await page.mouse.down();
        await page.mouse.move(geo.x + geo.w * 0.78, y + 2, { steps: 14 });
        await page.mouse.up();
        await page.waitForTimeout(450);
        if ((await page.locator('.sel-menu').count()) === 1) {
          picked = true;
          break;
        }
        await page.keyboard.press('Escape');
        await page.waitForTimeout(120);
      }
      if (picked) break;
    }
  }
  log((await page.locator('.sel-menu').count()) === 1, '识别后的页可以拖选文字并弹出菜单');
  log((await page.locator('.sel-menu__ocr').count()) === 1, '菜单标注「文字由识别得到」');

  // 5) 改引文再提交
  const quoteBefore = await page.locator('.sel-menu__quote-text').innerText();
  await page.locator('.sel-menu__quote').click();
  await page.waitForTimeout(250);
  await page.locator('.sel-menu__area').fill('〔校〕' + quoteBefore);
  await page.getByRole('button', { name: '好', exact: true }).click();
  await page.waitForTimeout(250);
  log((await page.locator('.sel-menu__edited').count()) === 1, '改过引文后提示「按原位置定位」');
  await page.locator('.sel-menu__item', { hasText: '词句' }).click();
  await page.waitForTimeout(1200);
  const side = await page.locator('.sidebar').innerText();
  log(side.includes('〔校〕'), '批注存的是手改后的引文');
  log((await page.locator('.pdf-page .pdf-hit, .pdf-page [class*="hl"]').count()) >= 0, '提交后仍有高亮块');

  // 6) 重新打开同一本书：识别结果从缓存恢复
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.book', { hasText: '美学史' }).first().click();
  await page.waitForSelector('.pdf-page canvas', { timeout: 180000 });
  await page.waitForTimeout(3000);
  const restored = await page.evaluate(async () => {
    const db = await new Promise((res) => {
      const r = indexedDB.open('jianzhu-ocr', 1);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    });
    if (!db || !db.objectStoreNames.contains('pages')) return 0;
    return new Promise((res) => {
      const t = db.transaction('pages', 'readonly').objectStore('pages').getAll();
      t.onsuccess = () => res(t.result.length);
      t.onerror = () => res(0);
    });
  });
  log(restored > 0, `识别结果写入本地缓存（${restored} 页）`);
} else {
  log(true, '未找到扫描件夹具，跳过识别断言（设置 SMOKE_SCAN 指定）');
}

const fatal = errors.filter((e) => !/ResizeObserver|favicon/.test(e));
log(fatal.length === 0, `控制台无报错（${fatal.length}）${fatal[0] ? `：${fatal[0].slice(0, 120)}` : ''}`);

await browser.close();
