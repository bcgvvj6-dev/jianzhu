/* eslint-disable no-undef */
// 阶段 8 OCR 冒烟：无文字层页的识别、进度、取消（真的能停）、取消后还能再认、页面上除批注不盖东西。
// 运行：需 `npm run dev` 在 5173，然后 `node scripts/smoke-ocr.mjs`。
import { chromium } from 'playwright';
import path from 'node:path';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:5173/';
const SCAN = path.resolve('fixtures/fixture-scanned-2pages.pdf');

let failed = 0;
const log = (ok, msg) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(BASE, { waitUntil: 'networkidle' });

// 导入扫描件夹具（整页只有位图，getTextContent 为空）并打开
const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([SCAN]);
await page.waitForFunction(() => document.querySelectorAll('.book').length >= 1, null, { timeout: 30000 });
await page.locator('.book').first().click();
await page.waitForSelector('.ocr-bar', { timeout: 20000 });
log(true, '扫描件判为「无文字层」，说明条出现');

const barText = () => page.locator('.ocr-bar__text').innerText().catch(() => '');
const isBusy = () => page.locator('.ocr-bar__bar').count().then((n) => n > 0);

// 1) 页面上不该有任何覆盖文档的东西（以前有纸色遮瑕片与左下角提示）
log((await page.locator('.pdf-scrub').count()) === 0, '页面没有遮瑕片');
log((await page.locator('.pdf-page__note').count()) === 0, '页面没有「无文本层」覆盖提示');

// 2) 识别本页：进度要动（本页百分比，不是全书百分比）
await page.getByRole('button', { name: '识别本页', exact: true }).click();
const seen = [];
for (let i = 0; i < 60; i++) {
  const t = (await barText()).replace(/\s+/g, ' ').trim();
  if (t && seen[seen.length - 1] !== t) seen.push(t);
  if (!(await isBusy())) break;
  await page.waitForTimeout(500);
}
console.log('--- 进度轨迹 ---');
for (const s of seen) console.log('   ', s);
const moved = seen.some((s) => {
  const m = s.match(/识别中[^0-9]*(\d+)%/);
  return m && Number(m[1]) > 0;
});
log(moved, '进度不卡在 0');
log(/本页已识别/.test(await barText()), '识别完成并给出置信度');
log(!/识别失败/.test(await page.locator('.ocr-bar, .reader__notice').innerText().catch(() => '')), '没有报错');

// 3) 识别后能选中字（识别结果已当文字层）
const layer = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.dblclick(layer.x + layer.width * 0.32, layer.y + layer.height * 0.3);
await page.waitForTimeout(600);
const menu = await page.locator('.sel-menu').count();
log(menu > 0, '识别后双击可选词并弹出批注菜单');
if (menu > 0) await page.keyboard.press('Escape');

// 3.5) 识别页键盘扩选（P1-3 / B-4）：识别页没有 DOM 文字层，键盘选择只能走应用侧光标。
//      重载后再进书 = 冷状态（光标为 null，识别结果从 IndexedDB 缓存恢复）：
//      单击落焦点后，**第一下** Shift+↓ 就该出选区——旧实现只落光标、不出选区，用户以为没反应。
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page', { timeout: 20000 });
await page.waitForTimeout(800);
const cold = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.click(cold.x + cold.width * 0.32, cold.y + cold.height * 0.3);
await page.waitForTimeout(300);
const hitsBefore = await page.locator('.pdf-hit').count();
await page.keyboard.press('Shift+ArrowDown');
await page.waitForTimeout(400);
const hitsAfter = await page.locator('.pdf-hit').count();
log(hitsBefore === 0 && hitsAfter > 0, `识别页冷状态 Shift+↓ 首按即出选区（${hitsBefore} → ${hitsAfter} 段）`);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// 4) 取消要立刻停：重做 → 马上点取消
await page.getByRole('button', { name: '重做', exact: true }).click();
await page.waitForTimeout(300);
const hasCancel = await page.getByRole('button', { name: '取消', exact: true }).count();
log(hasCancel > 0, '识别中给出「取消」');
if (hasCancel > 0) {
  const t0 = Date.now();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  const stopped = await page
    .waitForFunction(() => !document.querySelector('.ocr-bar__bar'), null, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  log(stopped, `点「取消」后 ${Date.now() - t0}ms 内停下`);

  // 5) 取消不能把队列毒死：再认一次必须能跑完（取消保留了上一次结果，故用「重做」重认）
  await page.getByRole('button', { name: '重做', exact: true }).click();
  const again = await page
    .waitForFunction(
      () => /本页已识别/.test(document.querySelector('.ocr-bar__text')?.textContent ?? ''),
      null,
      { timeout: 90000 },
    )
    .then(() => true)
    .catch(() => false);
  log(again, '取消之后再识别仍能正常完成（队列没被堵死）');
}

// 6) 识别中途离开阅读器（会 terminate worker）：回来再识别仍要能跑
await page.getByRole('button', { name: '重做', exact: true }).click();
await page.waitForTimeout(200);
await page.getByRole('button', { name: '‹ 书架', exact: false }).click();
await page.waitForSelector('.book', { timeout: 15000 });
await page.locator('.book').first().click();
await page.waitForSelector('.ocr-bar', { timeout: 20000 });
await page.getByRole('button', { name: '重做', exact: true }).click();
const afterLeaving = await page
  .waitForFunction(
    () => /本页已识别/.test(document.querySelector('.ocr-bar__text')?.textContent ?? ''),
    null,
    { timeout: 90000 },
  )
  .then(() => true)
  .catch(() => false);
log(afterLeaving, '识别中途离开阅读器后，回来仍能识别（引擎没被锁死）');

// 7) 窄屏：说明条不能「塌成一列竖排」（D-097）
//    以前 .ocr-bar__text 是 flex:1 + min-width:0 + nowrap，右侧又有一排固定宽按钮，
//    宽度不够时文字被压到 1~2 字宽，一字一行竖排三十余行，把页面整个顶到半屏以下。
//    此处按识别完成（按钮最多）的状态量三档窄屏。
const measureBar = async (w, h) => {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const bar = document.querySelector('.ocr-bar');
    const text = document.querySelector('.ocr-bar__text');
    if (!bar || !text) return null;
    const tb = text.getBoundingClientRect();
    const cs = getComputedStyle(text);
    const fs = parseFloat(cs.fontSize) || 12;
    const lh = parseFloat(cs.lineHeight) || fs * 1.45;
    const btns = [...bar.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
    const pg = document.querySelector('.pdf-page');
    return {
      textW: tb.width,
      lines: Math.round(tb.height / lh),
      overflow: btns.filter((r) => r.right > window.innerWidth + 0.5).length,
      pageTop: pg ? pg.getBoundingClientRect().top : -1,
      vh: window.innerHeight,
    };
  });
};
for (const [w, h] of [
  [520, 900],
  [390, 780],
  [360, 760],
]) {
  const m = await measureBar(w, h);
  log(!!m, `${w}px 有说明条`);
  if (!m) continue;
  log(m.textW >= 90, `${w}px 说明文字宽 ${Math.round(m.textW)}px ≥ 90（没塌成一字一列）`);
  log(m.lines <= 4, `${w}px 说明文字 ${m.lines} 行 ≤ 4`);
  log(m.overflow === 0, `${w}px 说明条按钮不越界`);
  log(m.pageTop > 0 && m.pageTop < m.vh * 0.42, `${w}px 页面顶 ${Math.round(m.pageTop)}px 未被说明条顶下去`);
}
await page.setViewportSize({ width: 1440, height: 900 });

// 8) auto 方向判定（D-122）：竖排影印页在「方向自动」下要走竖向模型
//    旧判据只看词数，竖排页横排照样能认出一堆乱码词，于是永远不重试。
const readOcrRows = (id) =>
  page.evaluate(
    (docId) =>
      new Promise((resolve) => {
        const req = indexedDB.open('jianzhu-ocr', 1);
        req.onsuccess = () => {
          const all = req.result.transaction('pages', 'readonly').objectStore('pages').getAll();
          all.onsuccess = () => resolve((all.result || []).filter((r) => r.docId === docId).map((r) => r.data));
          all.onerror = () => resolve([]);
        };
        req.onerror = () => resolve([]);
      }),
    id,
  );
const hDocId = await page.evaluate(
  () => JSON.parse(localStorage.getItem('jianzhu.documents') || '[]').find((d) => !/vertical/i.test(d.title))?.id ?? '',
);
const hRows = await readOcrRows(hDocId);
log(
  hRows.length > 0 && hRows.every((r) => !r.lang.includes('chi_sim_vert')),
  `横排扫描页在自动方向下没有误走竖向模型（lang=${hRows[0]?.lang} psm=${hRows[0]?.psm}）`,
);

const VSCAN = path.resolve('fixtures/fixture-scanned-vertical.pdf');
await page.getByRole('button', { name: '‹ 书架', exact: false }).click();
await page.waitForSelector('.book', { timeout: 15000 });
const chooser2 = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser2).setFiles([VSCAN]);
await page.waitForFunction(() => document.querySelectorAll('.book').length >= 2, null, { timeout: 30000 });
await page.locator('.book', { hasText: 'vertical' }).first().click();
await page.waitForSelector('.ocr-bar', { timeout: 20000 });
log((await page.locator('.ocr-bar__orient').inputValue()) === 'auto', '版面方向默认是「自动」');
await page.getByRole('button', { name: '识别本页', exact: true }).click();
const vDone = await page
  .waitForFunction(
    () => /本页已识别/.test(document.querySelector('.ocr-bar__text')?.textContent ?? ''),
    null,
    { timeout: 180000 },
  )
  .then(() => true)
  .catch(() => false);
log(vDone, '竖排页在自动方向下识别完成');

const vDocId = await page.evaluate(
  () => JSON.parse(localStorage.getItem('jianzhu.documents') || '[]').find((d) => /vertical/i.test(d.title))?.id ?? '',
);
const vRows = await readOcrRows(vDocId);
const vPage = vRows[0] ?? null;
log(Boolean(vPage), `识别结果已落缓存（${vRows.length} 页）`);
const vChars = vPage ? vPage.items.reduce((n, it) => n + it.str.length, 0) : 0;
log(
  Boolean(vPage && vPage.lang.includes('chi_sim_vert')),
  `自动方向走了竖向模型（lang=${vPage?.lang} psm=${vPage?.psm} 置信度=${Math.round(vPage?.confidence ?? 0)} 字数=${vChars}）`,
);
log(Boolean(vPage && vPage.psm === 5), '版面模式是竖排单块（PSM 5）');
log(vChars >= 20, `竖排页认出的字数 ${vChars} ≥ 20`);

// 8.5) 竖排三击选列（P2-3 / B-122）：竖排页的「行」是一列，三击必须走 columnRangeAt。
//      旧实现把三击挂在 onDoubleClick 上判 `e.detail >= 3` —— Chromium 的 dblclick 只在第二下
//      触发且 detail 恒为 2，那一条分支永远进不去，实测三击 0 段。现在改由 onClick 判 detail。
const vFirst = vPage?.items?.[0];
if (vFirst && vPage.width > 0 && vPage.height > 0) {
  await page.locator('.pdf-page').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const vBox = await page.locator('.pdf-page').first().boundingBox();
  const tx = vBox.x + ((vFirst.x0 + vFirst.x1) / 2 / vPage.width) * vBox.width;
  const ty = vBox.y + ((vFirst.y0 + vFirst.y1) / 2 / vPage.height) * vBox.height;
  await page.mouse.click(tx, ty, { clickCount: 3 });
  await page.waitForTimeout(500);
  const triple = await page.locator('.pdf-hit').count();
  log(triple > 0, `竖排页三击选出一列（${triple} 段高亮）`);
  const picked = await page.locator('.sel-menu__quote-text').first().innerText().catch(() => '');
  log(/[一-龥]/.test(picked), `三击选中的引文是竖排正文（${picked.replace(/\s+/g, '').slice(0, 12)}…）`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
}

// 9) 竖排整页校对（B-1 / P1-6 / P1-8）：初值按列成行；段数≠列数拒绝保存；改一字保存后列数不变
//    旧实现恒按横排聚行：校对框里是横跨多列的碎片，一保存 14 列就塌成横跨整页的 1 列且不可逆。
// 列数直接问真身（dev 下 Vite 会把 src/core/selection.ts 现编成 ESM），不在脚本里另写一份
const columnsOf = (items) =>
  page.evaluate(async (list) => {
    const mod = await import('/src/core/selection.ts');
    return mod.groupColumns(list).length;
  }, items);
const xSpan = (items) =>
  items.length === 0 ? 0 : Math.max(...items.map((it) => it.x1)) - Math.min(...items.map((it) => it.x0));

const colsBefore = vPage ? await columnsOf(vPage.items) : 0;
const spanBefore = vPage ? xSpan(vPage.items) : 0;
log(colsBefore >= 3, `竖排识别结果聚出 ${colsBefore} 列（≥ 3）`);

await page.getByRole('button', { name: '校对', exact: true }).click();
const area = page.locator('.page-text__area');
await area.waitFor({ timeout: 8000 });
const initial = await area.inputValue();
const initLines = initial.split('\n').filter((line) => line.trim() !== '');
log(initLines.length === colsBefore, `校对初值 ${initLines.length} 段 = ${colsBefore} 列（按列成行）`);

// 段数压成 1 段：竖排回写必须拒绝并说明原因，而不是静默产出垃圾几何
await area.fill(initLines.join(''));
await page.getByRole('button', { name: '保存', exact: true }).click();
await page.waitForTimeout(600);
const refused = await page.locator('.page-text__error').innerText().catch(() => '');
log(
  /列/.test(refused) && (await area.count()) > 0,
  `段数与列数不一致时拒绝保存并说明原因（${refused.replace(/\s+/g, ' ').slice(0, 36)}…）`,
);

// 改一个字（段数不变）→ 保存成功
const edited = ['甲' + (initLines[0] ?? '').slice(1), ...initLines.slice(1)].join('\n');
await area.fill(edited);
await page.getByRole('button', { name: '保存', exact: true }).click();
const saved = await page
  .waitForFunction(() => !document.querySelector('.page-text__area'), null, { timeout: 15000 })
  .then(() => true)
  .catch(() => false);
log(saved, '竖排页改一个字保存成功（对话框关闭、无报错）');

const vRows2 = await readOcrRows(vDocId);
const vPage2 = vRows2.find((r) => r.page === vPage?.page) ?? vRows2[0] ?? null;
const colsAfter = vPage2 ? await columnsOf(vPage2.items) : 0;
log(colsAfter === colsBefore, `保存后列数不变（${colsBefore} → ${colsAfter}）`);
const spanAfter = vPage2 ? xSpan(vPage2.items) : 0;
log(
  Math.abs(spanAfter - spanBefore) < (vPage2?.width ?? 1) * 0.02,
  `保存后文字层横向跨度不变（${Math.round(spanBefore)} → ${Math.round(spanAfter)} pt）`,
);
log(Boolean(vPage2 && vPage2.items.some((it) => it.str === '甲')), '改的字进了文字层');

// 10) 繁体模型（B-119）：横排认 chi_tra、竖排认 chi_tra+chi_tra_vert，不再「只带简体」
//     夹具是同一个繁体文句重绘的位图（fixtures/fixture-scanned-trad-h.pdf / -v.pdf）。
const TRA_TRUTH = [
  '說文解字敘',
  '古者庖犧氏之王天下也仰則觀象於天俯則觀法於地',
  '視鳥獸之文與地之宜近取諸身遠取諸物於是始作易八卦',
  '以垂憲象及神農氏結繩為治而統其事庶業其繁飾偽萌生',
  '黃帝之史倉頡見鳥獸蹏迒之跡知分理之可相別異也',
  '初造書契百工以乂萬品以察蓋取諸夬夬揚於王庭言文者',
];
const truthChars = [...TRA_TRUTH.join('')].filter((ch) => /[\u3400-\u9fff]/.test(ch));
const recallOf = (rows) => {
  const got = new Set(rows.flatMap((r) => r.items.map((it) => it.str)).join('').split(''));
  return truthChars.filter((ch) => got.has(ch)).length / truthChars.length;
};
const ocrOne = async (bookRe, orient, expectLang, expectPsm) => {
  await page.waitForSelector('.book', { timeout: 15000 });
  await page.locator('.book').filter({ hasText: bookRe }).first().click();
  await page.waitForSelector('.ocr-bar', { timeout: 20000 });
  await page.locator('.ocr-bar__orient').selectOption(orient);
  await page.getByRole('button', { name: '识别本页', exact: true }).click();
  const done = await page
    .waitForFunction(
      () => /本页已识别/.test(document.querySelector('.ocr-bar__text')?.textContent ?? ''),
      null,
      { timeout: 180000 },
    )
    .then(() => true)
    .catch(() => false);
  log(done, `${orient} 识别完成`);
  const docId = await page.evaluate(
    (re) => JSON.parse(localStorage.getItem('jianzhu.documents') || '[]').find((d) => new RegExp(re, 'i').test(d.title))?.id ?? '',
    `trad-${expectPsm === 5 ? 'v' : 'h'}`,
  );
  const rows = docId ? await readOcrRows(docId) : [];
  const row = rows[0] ?? null;
  log(Boolean(row && row.lang === expectLang && row.psm === expectPsm), `模型与版面按指认走（lang=${row?.lang} psm=${row?.psm}，期望 ${expectLang} / ${expectPsm}）`);
  const recall = row ? recallOf([row]) : 0;
  log(recall >= 0.6, `繁体正文召回 ${(recall * 100).toFixed(0)}% ≥ 60%（置信度 ${Math.round(row?.confidence ?? 0)}）`);
  return row;
};

for (const [file, count, re, orient] of [
  ['fixture-scanned-trad-h.pdf', 3, /trad-h/i, 'horizontal-tra'],
  ['fixture-scanned-trad-v.pdf', 4, /trad-v/i, 'vertical-tra'],
]) {
  await page.getByRole('button', { name: '‹ 书架', exact: false }).click();
  await page.waitForSelector('.book', { timeout: 15000 });
  const chooserTra = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入', exact: true }).click();
  await (await chooserTra).setFiles([path.resolve('fixtures', file)]);
  await page.waitForFunction((n) => document.querySelectorAll('.book').length >= n, count, { timeout: 30000 });
  const traRow = await ocrOne(re, orient, orient === 'vertical-tra' ? 'chi_tra+chi_tra_vert' : 'chi_tra', orient === 'vertical-tra' ? 5 : 3);
  log(
    Boolean(traRow && ['說', '黃', '觀', '繩'].some((ch) => traRow.items.some((it) => it.str.includes(ch)))),
    '认出的正文是繁体字形（說 / 黃 / 觀 / 繩 至少见一个）',
  );
}

log(errors.length === 0, `无控制台错误${errors.length ? `：${errors[0]}` : ''}`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
