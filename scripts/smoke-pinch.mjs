/* eslint-disable no-undef */
// 手势缩放冒烟：触控板捏合（ctrl+wheel 小 delta）、鼠标 Ctrl+滚轮、DOCX 双指触摸。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/smoke-pinch.mjs`。
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const PDF = path.resolve('fixtures/fixture-A-5pages.pdf');
const DOCX = path.resolve('fixtures/fixture-D-headings.docx');

const log = (ok, msg) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

const settingsOf = (title) =>
  page.evaluate((t) => {
    const docs = JSON.parse(localStorage.getItem('jianzhu.documents') || '[]');
    const hit = docs.find((d) => d.title === t);
    return JSON.parse(hit?.settingsJson || '{}');
  }, title);

async function importAll() {
  for (const file of [PDF, DOCX]) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '导入', exact: true }).click();
    await (await chooser).setFiles([file]);
    await page.waitForTimeout(2600);
  }
}

/**
 * 在正文上派发 wheel。触控板在浏览器里就是「ctrlKey + 极小 deltaY + 高频」，
 * 鼠标 Ctrl+滚轮则是「ctrlKey + deltaY 100 左右」。
 */
async function wheelBurst(deltas) {
  const box = await page.locator('.pdf-scroll, .pdf-page, .docx-view__host').first().boundingBox();
  const x = Math.round(box.x + box.width / 2);
  // 页可能比视口高：落到视口外 elementFromPoint 返回 null，事件会被静默丢掉
  const y = Math.round(Math.min(box.y + box.height / 2, 900 - 80));
  const frame = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith('blob:'));
  // 整串必须在**一次** evaluate 里发完：逐条 await 的话每次往返 30–70ms，
  // 设备判据（间隔 ≤60ms 才算触控板）会把其中几条当成鼠标滚轮，一记 deltaY=120 就 +17%，
  // 结果比真机「一帧到底」还夸张——那是脚本自己制造的假象，不是手感问题。
  if (frame) {
    await frame
      .evaluate((list) => {
        for (const dy of list) {
          document.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, ctrlKey: true, bubbles: true, cancelable: true }));
        }
      }, deltas)
      .catch(() => undefined);
  } else {
    await page.evaluate(
      ([list, cx, cy]) => {
        const el = document.elementFromPoint(cx, cy);
        for (const dy of list) {
          // clientX/Y 必须给：缩放以指针为锚，合成事件默认 0,0 会把锚点甩到容器外
          el?.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: dy,
              ctrlKey: true,
              clientX: cx,
              clientY: cy,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      },
      [deltas, x, y],
    );
  }
  await page.waitForTimeout(500);
}

const wheel = (deltaY, frames) => wheelBurst(Array.from({ length: frames }, () => deltaY));

/** 双指捏合（CDP 触摸）：两指从 d0 拉开到 d1 */
async function touchPinch(from, to, steps = 10) {
  const box = await page.locator('.pdf-scroll, .pdf-page, .docx-view__host').first().boundingBox();
  const cx = Math.round(box.x + box.width / 2);
  const cy = Math.round(Math.min(box.y + box.height / 2, 900 - 80));
  const client = await ctx.newCDPSession(page);
  const points = (d) => [
    { x: cx - d / 2, y: cy, id: 1 },
    { x: cx + d / 2, y: cy, id: 2 },
  ];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) });
  for (let i = 1; i <= steps; i += 1) {
    const d = from + ((to - from) * i) / steps;
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(d) });
    await page.waitForTimeout(20);
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(600);
  await client.detach();
}

const docxText = async () => {
  const frame = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith('blob:'));
  if (!frame) return '';
  return frame.evaluate(() => (document.body?.innerText ?? '').slice(0, 60));
};

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await importAll();

// ── PDF ────────────────────────────────────────────────
await page.locator('.book', { hasText: 'fixture-A-5pages' }).click();
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
await page.waitForTimeout(900);

const pdf0 = (await settingsOf('fixture-A-5pages')).zoom;
log(pdf0 === 100, `PDF 初始适宽 100%（实际 ${pdf0}）`);

const scroll0 = await page.evaluate(() => document.querySelector('.pdf-scroll')?.scrollTop ?? 0);
await wheel(-2, 20);
const pdf1 = (await settingsOf('fixture-A-5pages')).zoom;
log(pdf1 >= 130 && pdf1 <= 165, `触控板 20 帧：100% → ${pdf1}%（旧手感只有 113%，要求 130–165）`);

const scroll1 = await page.evaluate(() => document.querySelector('.pdf-scroll')?.scrollTop ?? 0);
log(scroll1 > scroll0, `以指针为锚：缩放后 scrollTop ${scroll0} → ${scroll1}（内容不往左上跑）`);

await wheel(-100, 1);
const pdf2 = (await settingsOf('fixture-A-5pages')).zoom;
const ratio = pdf2 / pdf1;
log(ratio > 1.05 && ratio < 1.25, `鼠标一格：${pdf1}% → ${pdf2}%（×${ratio.toFixed(2)}，1.05–1.25）`);

await wheel(100, 1);
const pdf3 = (await settingsOf('fixture-A-5pages')).zoom;
log(Math.abs(pdf3 - pdf1) <= 2, `反向一格回到 ${pdf3}%（接近 ${pdf1}%，方向对称）`);

// 幅度跳变的触控板（真机常态：1～150px 无梯度）：结果必须与匀速串几乎一致
const beforeJumpy = (await settingsOf('fixture-A-5pages')).zoom;
const pattern = [-1, -90, -3, -120, -2, -80, -1, -60];
// 必须一次性连发：逐条调用的话中间那 500ms 停顿会把每一帧都切成独立手势，
// 真机不会这样（触控板是 60Hz 连发）
await wheelBurst(Array.from({ length: 16 }, (_, i) => pattern[i % pattern.length]));
const jumpy = (await settingsOf('fixture-A-5pages')).zoom;
const expectJumpy = beforeJumpy * 1.018 ** 16;
log(
  Math.abs(jumpy - expectJumpy) <= beforeJumpy * 0.12,
  `deltaY 在 1～120 之间跳变 16 帧：${beforeJumpy}% → ${jumpy}%（按帧步进应约 ${expectJumpy.toFixed(0)}%，旧算法会一帧到底）`,
);

// 一次手势狂捏：限幅 5×，不会一捏到底
await wheel(-240, 40);
const pdf4 = (await settingsOf('fixture-A-5pages')).zoom;
log(pdf4 <= 500, `狂捏 40 帧后 ${pdf4}% ≤ 500%（一次手势最多 5 倍）`);

// ── D-134：掉帧不翻转判据、预览不重渲染画布 ──────────────
await page.keyboard.press('Control+0');
await page.waitForTimeout(1200);
const resetZoom = (await settingsOf('fixture-A-5pages')).zoom;
log(resetZoom === 100, `Ctrl+0 回到适宽（实际 ${resetZoom}%）`);
await page.evaluate(() => {
  const el = document.querySelector('.pdf-scroll');
  if (el) el.scrollTop = 0;
});
await page.waitForTimeout(600);

const preview = await page.evaluate(async () => {
  const target = document.querySelector('.pdf-scroll');
  const canvas = document.querySelector('.pdf-page canvas');
  const slot = document.querySelector('.pdf-slot');
  const size = () => ({ w: canvas?.width ?? 0, h: canvas?.height ?? 0 });
  const before = size();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rect = target?.getBoundingClientRect();
  const cx = Math.round((rect?.left ?? 0) + (rect?.width ?? 0) / 2);
  const cy = Math.round((rect?.top ?? 0) + (rect?.height ?? 0) / 2);
  const fire = (dy) =>
    target?.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: dy,
        ctrlKey: true,
        clientX: cx,
        clientY: cy,
        bubbles: true,
        cancelable: true,
      }),
    );
  // 三帧高频后掉一帧（间隔 120ms）且幅度很大：旧判据会把这一帧当鼠标滚轮，一帧 +19%
  fire(-40);
  await sleep(16);
  fire(-50);
  await sleep(16);
  fire(-45);
  await sleep(120);
  fire(-140);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const mid = size();
  const slotZoom = slot ? getComputedStyle(slot).zoom : '';
  let ink = -1;
  try {
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    ink = 0;
    for (let i = 0; i < data.length; i += 4 * 37) {
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) ink += 1;
    }
  } catch {
    ink = -1;
  }
  return { before, mid, slotZoom, ink };
});
await page.waitForTimeout(900);
const afterDrop = (await settingsOf('fixture-A-5pages')).zoom;
const expectDrop = 100 * 1.018 ** 4;
log(
  afterDrop / 100 > 1.02 && afterDrop / 100 < 1.12,
  `掉一帧（-140，间隔 120ms）不翻转成鼠标：100% → ${afterDrop}%（按帧步进应约 ${expectDrop.toFixed(1)}%）`,
);
log(
  preview.mid.w === preview.before.w && preview.mid.h === preview.before.h,
  `预览期间画布不重渲染（${preview.before.w}×${preview.before.h} → ${preview.mid.w}×${preview.mid.h}）`,
);
log(Number(preview.slotZoom) > 1, `预览走 CSS zoom（.pdf-slot zoom = ${preview.slotZoom}）`);
log(preview.ink !== 0, `预览期间画布不是空白（采样到 ${preview.ink} 个非白像素）`);

const afterCommit = await page.evaluate(() => {
  const canvas = document.querySelector('.pdf-page canvas');
  return { w: canvas?.width ?? 0, h: canvas?.height ?? 0 };
});
log(
  afterCommit.w > preview.before.w,
  `提交后才按新缩放重渲染画布（宽 ${preview.before.w} → ${afterCommit.w}）`,
);

// 快捏的第一帧就是大 delta：按住等第二帧判设备，不能开场就 +19%
await page.keyboard.press('Control+0');
await page.waitForTimeout(1200);
const firstBig = await page.evaluate(async () => {
  const target = document.querySelector('.pdf-scroll');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const dy of [-140, -120, -90]) {
    target?.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, ctrlKey: true, bubbles: true, cancelable: true }));
    await sleep(16);
  }
  return true;
});
await page.waitForTimeout(900);
const afterFirstBig = (await settingsOf('fixture-A-5pages')).zoom;
log(
  firstBig && afterFirstBig / 100 < 1.1,
  `快捏第一帧就是 -140：100% → ${afterFirstBig}%（三帧按帧步进应约 ${(100 * 1.018 ** 3).toFixed(1)}%，旧判据开场 +19%）`,
);

await page.getByRole('button', { name: /书架/ }).first().click();
await page.waitForTimeout(900);

// ── DOCX ───────────────────────────────────────────────
await page.locator('.book', { hasText: 'fixture-D-headings' }).click();
await page.waitForSelector('.docx-view__host', { timeout: 25000 });
await page.waitForTimeout(3200);

const docx0 = (await settingsOf('fixture-D-headings')).fontSize;
const text0 = await docxText();
log(docx0 === 18, `DOCX 初始 18 磅（实际 ${docx0}）`);

await wheel(-2, 20);
const docx1 = (await settingsOf('fixture-D-headings')).fontSize;
log(docx1 > docx0 + 4, `触控板 20 帧：${docx0} 磅 → ${docx1} 磅（原来这一下是翻页）`);

const text1 = await docxText();
log(text0 === text1, '触控板捏合没有翻页（首屏文字未变）');

await wheel(-100, 1);
const docx2 = (await settingsOf('fixture-D-headings')).fontSize;
log(docx2 > docx1, `鼠标一格：${docx1} 磅 → ${docx2} 磅`);

// 捏合后草稿必须让位，否则拖动左下角缩放条会「拖了没反应」（D-117）
await page.getByRole('button', { name: '放大' }).first().click();
await page.waitForTimeout(700);
const docxPlus = (await settingsOf('fixture-D-headings')).fontSize;
log(docxPlus > docx2, `捏合之后按缩放条「＋」仍生效：${docx2} 磅 → ${docxPlus} 磅`);

const beforeTouch = docxPlus;
await touchPinch(80, 240);
const docx3 = (await settingsOf('fixture-D-headings')).fontSize;
log(docx3 > beforeTouch, `双指触摸：${beforeTouch} 磅 → ${docx3} 磅`);

const cleanErrors = errors.filter((e) => !/ResizeObserver|favicon/.test(e));
log(cleanErrors.length === 0, `无控制台错误${cleanErrors.length ? '：' + cleanErrors.slice(0, 3).join(' | ') : ''}`);

await browser.close();
