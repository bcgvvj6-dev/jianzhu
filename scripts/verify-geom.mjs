/* eslint-disable no-undef */
// P1-1（B-2）几何校正的量化验证：高亮矩形（应用侧字框）与 DOM 字形（pdf.js TextLayer span）差多少。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/verify-geom.mjs`。
//
// 为什么用「高亮矩形 vs DOM span」而不是读内部几何：两者都是页面上的真实 DOM，
// 同一个坐标系（.pdf-page 左上为原点），不依赖任何调试出口。
// 高亮矩形来自锚点 rects（= 文本项字框），span 的 top 由 pdf.js 按 ascent 摆；
// 于是 Δtop 就是「应用字框比字形高多少」，P1-1 实测是 -0.22em。
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const A = path.resolve('fixtures/fixture-A-5pages.pdf');

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto(BASE, { waitUntil: 'networkidle' });

const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([A]);
await page.waitForFunction(() => document.querySelectorAll('.book').length >= 1, null, { timeout: 30000 });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.waitForTimeout(700);

// 拖选一段文字 → 建「词句」批注（高亮矩形由锚点 rects 画出来）
const box = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.45, { steps: 12 });
await page.mouse.up();
await page.waitForSelector('.sel-menu', { timeout: 5000 });
await page.locator('.sel-menu__item', { hasText: '词句' }).click();
await page.waitForSelector('.highlight__rect', { timeout: 5000 });
await page.waitForTimeout(300);

const rows = await page.evaluate(() => {
  const pageEl = document.querySelector('.pdf-page');
  if (!pageEl) return null;
  const origin = pageEl.getBoundingClientRect();
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x0: r.left - origin.left, y0: r.top - origin.top, x1: r.right - origin.left, y1: r.bottom - origin.top };
  };
  const spans = [...pageEl.querySelectorAll('.textLayer span')]
    .filter((s) => (s.textContent ?? '').trim() !== '')
    .map((s) => ({ text: s.textContent ?? '', ...rect(s) }));
  const marks = [...pageEl.querySelectorAll('.highlight__rect')].map(rect);
  const out = [];
  for (const m of marks) {
    // 先按「纵向最近」找同一行的 span（一个 span 可能是一整行），再要求横向有重叠
    const my = (m.y0 + m.y1) / 2;
    let best = null;
    let bestDy = Infinity;
    for (const s of spans) {
      const ox = Math.min(m.x1, s.x1) - Math.max(m.x0, s.x0);
      if (ox <= 0) continue;
      const dy = Math.abs((s.y0 + s.y1) / 2 - my);
      if (dy < bestDy) {
        bestDy = dy;
        best = s;
      }
    }
    if (!best) continue;
    out.push({
      text: best.text,
      spanH: best.y1 - best.y0,
      dTop: m.y0 - best.y0,
      dHeight: m.y1 - m.y0 - (best.y1 - best.y0),
      dy: bestDy,
    });
  }
  return { rows: out, spans: spans.length };
});

if (!rows || rows.rows.length === 0) {
  console.log('FAIL  没有量到高亮矩形与字形');
  await browser.close();
  process.exit(1);
}
const list = rows.rows;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const em = (v, h) => v / h;
const tops = list.map((r) => em(r.dTop, r.spanH));
const heights = list.map((r) => em(r.dHeight, r.spanH));

console.log(`量到 ${list.length} 个高亮矩形（本页 ${rows.spans} 个字形 span，字形高 ${list[0].spanH.toFixed(1)}px）`);
console.log(`  Δtop/字高  中位数 ${median(tops).toFixed(3)} em（范围 ${Math.min(...tops).toFixed(3)} … ${Math.max(...tops).toFixed(3)}）`);
console.log(`  Δ高/字高   中位数 ${median(heights).toFixed(3)} em`);
console.log(`  样例：${list.slice(0, 4).map((r) => `${JSON.stringify(r.text.slice(0, 6))} Δtop=${r.dTop.toFixed(1)}px`).join('  ')}`);
const pass = Math.abs(median(tops)) <= 0.03;
console.log(`${pass ? 'PASS' : 'FAIL'}  |Δtop| ≤ 0.03em（约 0.5pt / 19pt 字）`);

await browser.close();
process.exit(pass ? 0 : 1);
