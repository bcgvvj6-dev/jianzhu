/**
 * 阶段 9 冒烟：补字、手绘改版、缩放条、批注自动保存、词典菜单。
 * 用法：先 npm run dev（5173），再 node scripts/smoke-stage9.mjs
 */
/* eslint-disable no-undef -- 页面内的 evaluate 跑在浏览器上下文 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const ok = (cond, label) => console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
let failures = 0;
const check = (cond, label) => {
  ok(cond, label);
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

const chooser = page.waitForEvent('filechooser');
await page.getByRole('button', { name: '导入', exact: true }).click();
await (await chooser).setFiles([join(here, '..', 'fixtures', 'fixture-A-5pages.pdf')]);
await page.waitForSelector('.book');
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page');
await page.waitForTimeout(700);

const readStore = (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), key);

/* ---------- 1. 手绘面板：荧光并入笔，粗细是滑杆，不透明度可调 ---------- */
await page.locator('.reader__bar').getByRole('button', { name: '手绘' }).click();
await page.waitForSelector('.ink-panel');
const tools = await page.locator('.ink-panel__seg .seg__btn').allInnerTexts();
check(tools.includes('笔') && tools.includes('橡皮') && !tools.includes('荧光'), '工具只剩笔与橡皮（荧光并入笔）');
const labels = await page.locator('.ink-panel__label').allInnerTexts();
check(labels.includes('不透明度'), '侧栏有「不透明度」分组');
check((await page.locator('input[aria-label="线宽"]').count()) === 1, '粗细是调节条');
await page.locator('input[aria-label="线宽"]').fill('7.5');
check((await page.locator('.ink-panel__value').first().innerText()).includes('7.5'), '线宽可取非挡位值（7.5 点）');
await page.locator('input[aria-label="不透明度"]').fill('0.4');
check((await page.locator('.ink-panel__slider').nth(1).innerText()).includes('40%'), '不透明度可调（40%）');

// 打开手绘面板即已选中笔（B-096）；再点一次是「退出绘制」，所以只在没选中时补点
const penBtn = page.locator('.ink-panel__seg .seg__btn', { hasText: '笔' }).first();
if ((await penBtn.getAttribute('aria-pressed')) !== 'true') await penBtn.click();
await page.waitForSelector('.ink-layer--active');
const inkBox = await page.locator('.ink-layer--active').first().boundingBox();
await page.mouse.move(inkBox.x + 80, inkBox.y + 300);
await page.mouse.down();
for (let i = 1; i <= 8; i++) await page.mouse.move(inkBox.x + 80 + i * 20, inkBox.y + 300 + Math.sin(i) * 12);
await page.mouse.up();
await page.waitForTimeout(400);
const overlays = await readStore('jianzhu.overlays');
const inkRow = overlays.find((o) => o.kind === 'ink');
const inkData = inkRow ? JSON.parse(inkRow.dataJson) : { strokes: [] };
check(inkData.strokes.length === 1, '落笔后写进一条笔画');
check(inkData.strokes[0]?.alpha === 0.4, '笔画带上了 0.4 的不透明度');
check(inkData.strokes[0]?.width === 7.5, '笔画带上了滑杆选的 7.5 点线宽');

/* ---------- 2. 橡皮：扫过即擦掉（轨迹预处理不影响结果） ---------- */
await page.locator('.ink-panel__seg .seg__btn', { hasText: '橡皮' }).first().click();
await page.mouse.move(inkBox.x + 70, inkBox.y + 300);
await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(inkBox.x + 70 + i * 20, inkBox.y + 300);
await page.mouse.up();
await page.waitForTimeout(400);
const paths = await page.locator('.ink-layer path').count();
check(paths === 0, '橡皮扫过整条笔画后不留残迹');

/* ---------- 3. 补字：拖框输入 → 进文字层但不显色 → 可像原生文字一样选中 ---------- */
await page.locator('.reader__bar').getByRole('button', { name: '补字' }).click();
await page.waitForSelector('.pdf-textedit');
check(await page.locator('.textedit-bar').isVisible(), '补字模式有说明条');
const pg = await page.locator('.pdf-page').first().boundingBox();
const bx = pg.x + 90;
// 滚动模式下页面比视口高得多：补字框要落在可见区域里（视口 900 高）
const by = Math.min(pg.y + 520, 720);
await page.mouse.move(bx, by);
await page.mouse.down();
await page.mouse.move(bx + 180, by + 26, { steps: 6 });
await page.mouse.up();
await page.waitForSelector('.pdf-textedit__input');
await page.locator('.pdf-textedit__input').fill('补字试验');
await page.keyboard.press('Enter');
await page.waitForTimeout(250);
check((await page.locator('.pdf-textedit__box').count()) === 1, '拖框后输入一块字');

const offBefore = await page.locator('.pdf-textedit__item--off').count();
await page.locator('.pdf-textedit__item').first().click();
await page.waitForTimeout(150);
check((await page.locator('.pdf-textedit__item--off').count()) === offBefore + 1, '点一下即删掉误认的文字项');
await page.locator('.pdf-textedit__item--off').first().click();
await page.waitForTimeout(150);
check((await page.locator('.pdf-textedit__item--off').count()) === offBefore, '再点一下恢复该项');

await page.locator('.textedit-bar').getByRole('button', { name: '完成' }).click();
await page.waitForSelector('.pdf-patchtext');
const patchSpan = page.locator('.pdf-patchtext span').first();
check((await patchSpan.innerText()) === '补字试验', '补上的字进了文字层');
// D-093：补的是文字层，纸面上那个字本来就在，画出来就是重影 —— 只占位不显色
const patchColor = await patchSpan.evaluate((n) => getComputedStyle(n).color);
check(patchColor === 'rgba(0, 0, 0, 0)', `补上的字不显色：${patchColor}`);

// D-106 / B-079：补字真值落 glyph（归一化坐标 + 五态 + rev），不再是 IndexedDB 补丁
const docId = (await readStore('jianzhu.documents'))[0]?.id;
const glyphRows = ((await readStore('jianzhu.glyphs'))[docId] ?? []);
check(glyphRows.length === 1, '补字落成一条 glyph 记录');
check(glyphRows[0]?.state === 'confirmed', '人工补字的状态是 confirmed');
check(
  glyphRows[0]?.x >= 0 && glyphRows[0]?.x <= 1 && glyphRows[0]?.w > 0 && glyphRows[0]?.w <= 1,
  'glyph 坐标是 0~1 归一化（跨设备可同步）',
);
check(glyphRows[0]?.rev === 0, '新增 glyph 从 rev 0 起');
const legacyRows = await page.evaluate(async () => {
  const db = await new Promise((resolve) => {
    const req = indexedDB.open('jianzhu-text', 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  if (!db) return 0;
  return new Promise((resolve) => {
    const req = db.transaction('pages', 'readonly').objectStore('pages').getAll();
    req.onsuccess = () => resolve(req.result.length);
    req.onerror = () => resolve(0);
  });
});
check(legacyRows === 0, '不再写旧补丁缓存（jianzhu-text）');

// 手型语义（D-111）下必须从文字上起拖；从框外起拖会被当成平移
await page.mouse.move(bx + 8, by + 8);
await page.mouse.down();
await page.mouse.move(bx + 190, by + 34, { steps: 8 });
await page.mouse.up();
await page.waitForSelector('.sel-menu', { timeout: 4000 });
const quote = await page.locator('.sel-menu__quote').innerText();
check(quote.includes('补字试验'), '补上的字可以像原生文字一样选中并批注');
await page.keyboard.press('Escape');

/* ---------- 4. 缩放条 ---------- */
const zoomBefore = await page.locator('.zoom-bar__value').innerText();
await page.locator('.zoom-bar__step').last().click();
await page.waitForTimeout(200);
const zoomAfter = await page.locator('.zoom-bar__value').innerText();
check(zoomAfter !== zoomBefore, `缩放条能改缩放（${zoomBefore} → ${zoomAfter}）`);
const docs = await readStore('jianzhu.documents');
check((JSON.parse(docs[0].settingsJson || '{}').zoom ?? 100) > 100, '缩放值写进了本书设置');

// 乘法步进与桌面快捷键（P1-5）：一格 ×1.1，不是固定 5%；Ctrl+0 / Ctrl+= / Ctrl+- 同效
await page.keyboard.press('Control+0');
await page.waitForTimeout(200);
const zoomReset = await page.locator('.zoom-bar__value').innerText();
check(zoomReset === '100%', `Ctrl+0 回到适宽（实测 ${zoomReset}）`);
await page.locator('.zoom-bar__step').last().click();
await page.waitForTimeout(150);
await page.locator('.zoom-bar__step').last().click();
await page.waitForTimeout(150);
const zoomTwo = await page.locator('.zoom-bar__value').innerText();
check(zoomTwo === '121%', `＋ 连点两格是乘法步进（100 → 110 → 121，实测 ${zoomTwo}）`);
await page.keyboard.press('Control+=');
await page.waitForTimeout(200);
const zoomKeyUp = await page.locator('.zoom-bar__value').innerText();
check(zoomKeyUp === '133%', `Ctrl+= 放大一格（121 → 133，实测 ${zoomKeyUp}）`);
await page.keyboard.press('Control+-');
await page.waitForTimeout(200);
const zoomKeyDown = await page.locator('.zoom-bar__value').innerText();
check(zoomKeyDown === '121%', `Ctrl+- 缩小一格（133 → 121，实测 ${zoomKeyDown}）`);
// 收尾归位：后面几段用固定坐标找空白 / 拖框，缩放不一致会让它们量错地方
await page.keyboard.press('Control+0');
await page.waitForTimeout(200);

/* ---------- 5. 批注自动保存 ---------- */
await page.locator('.reader__bar').getByRole('button', { name: '批注' }).click();
// 手型语义（D-111）：必须从文字上起拖，空白处会变成平移
const pg2 = await page.locator('.pdf-page').first().boundingBox();
const textPt = await page.evaluate(() => {
  const span = document.querySelector('.pdf-page .textLayer span');
  if (!span) return null;
  const r = span.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
const sx = textPt ? textPt.x : pg2.x + 70;
const sy = textPt ? textPt.y : pg2.y + 80;
await page.mouse.move(sx, sy);
await page.mouse.down();
await page.mouse.move(pg2.x + pg2.width - 70, sy + 24, { steps: 8 });
await page.mouse.up();
await page.waitForSelector('.sel-menu');
await page.locator('.sel-menu__cat', { hasText: '解释' }).click();
await page.locator('.sel-menu__item', { hasText: '词句' }).click();
await page.waitForSelector('.sidebar .card__note');
await page.locator('.sidebar .card__note').first().click();
await page.locator('.card__textarea').fill('自动保存测试');
await page.waitForTimeout(900);
let anns = await readStore('jianzhu.annotations');
check(anns.some((a) => a.noteMd === '自动保存测试'), '停手 0.6 秒后笔记自动落库');

await page.locator('.card__textarea').fill('切页签也不丢');
await page.locator('.sidebar__tab').nth(1).click();
await page.waitForTimeout(400);
anns = await readStore('jianzhu.annotations');
check(anns.some((a) => a.noteMd === '切页签也不丢'), '切页签前会先把草稿冲掉（误触不丢字）');

/* ---------- 6. 词典 ⋯ 菜单 ---------- */
await page.locator('.reader__bar').getByRole('button', { name: '词典' }).click();
await page.waitForSelector('.dict');
await page.locator('.dict__more').click();
const menuItems = await page.locator('.menu__item').allInnerTexts();
check(!menuItems.some((t) => t.includes('主题')), '⋯ 菜单里不再有主题切换');
check(menuItems.length === 3, '⋯ 菜单只剩导入 / 导出三项');
await page.locator('.menu__item').first().click();
await page.waitForSelector('.dict__notice-bar', { timeout: 4000 });
check((await page.locator('.dict__notice-bar').innerText()).includes('已导出'), '⋯ 菜单项点得动（不再被 pointerdown 关掉）');

/* ---------- 7. 老宋字体与木尺缩放条（D-093） ---------- */
// 先切回 PDF 标签页：词典页没有缩放条，也没有 PDF 顶栏
await page.locator('.tabbar .tab:not(.tab--dict)').first().click();
await page.waitForSelector('.pdf-page');
await page.waitForTimeout(600);
await page.evaluate(() => document.fonts.ready);
const fontState = await page.evaluate(() => ({
  check: document.fonts.check('16px "Jianzhu OldSong"'),
  body: getComputedStyle(document.body).fontFamily.slice(0, 24),
}));
check(fontState.check, '老宋字体已加载（京華老宋体）');
check(fontState.body.includes('Jianzhu OldSong'), `正文用的是老宋：${fontState.body}`);

const ruler = await page.evaluate(() => {
  const bar = document.querySelector('.zoom-bar');
  const slider = document.querySelector('.zoom-bar__slider');
  const thumbRule = [...document.styleSheets]
    .flatMap((s) => {
      try {
        return [...s.cssRules];
      } catch {
        return [];
      }
    })
    .some((r) => r.cssText?.includes('::-webkit-slider-thumb') && r.cssText.includes('linear-gradient'));
  const cs = slider ? getComputedStyle(slider) : null;
  return {
    exists: Boolean(bar),
    height: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
    appearance: cs?.webkitAppearance ?? cs?.appearance ?? '',
    thumbRule,
  };
});
check(ruler.exists && ruler.height >= 28, `缩放条是木尺高度：${ruler.height}px`);
check(ruler.thumbRule, '缩放条有自绘的铜游标（不是原生 range）');

/* ---------- 8. 窄屏：顶栏不横滚、页面吃满宽度（D-093） ---------- */
// 侧栏开着会占掉 300px，窄屏下页面自然被挤没；先收起面板再量
if (await page.locator('.sidebar').count()) {
  await page.locator('.reader__bar').getByRole('button', { name: '批注' }).click();
  await page.waitForTimeout(300);
}
await page.setViewportSize({ width: 360, height: 760 });
await page.waitForTimeout(900);
const narrow = await page.evaluate(() => {
  const bar = document.querySelector('.reader__bar');
  const pg = document.querySelector('.pdf-page')?.getBoundingClientRect();
  return {
    scrollW: bar.scrollWidth,
    clientW: bar.clientWidth,
    pageW: pg ? Math.round(pg.width) : 0,
    vw: window.innerWidth,
  };
});
check(narrow.scrollW <= narrow.clientW + 1, `360px 顶栏不溢出（${narrow.scrollW}/${narrow.clientW}）`);
check(narrow.pageW / narrow.vw > 0.85, `360px 页面吃满宽度（${narrow.pageW}/${narrow.vw}）`);

/* ---------- 9. 旧补丁一次性迁移（D-106）：老用户的补字不能丢 ---------- */
await page.evaluate((id) => {
  localStorage.setItem('jianzhu.glyphs', JSON.stringify({}));
  return new Promise((resolve) => {
    const req = indexedDB.open('jianzhu-text', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pages')) {
        const store = db.createObjectStore('pages', { keyPath: ['docId', 'page'] });
        store.createIndex('docId', 'docId', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('pages', 'readwrite');
      tx.objectStore('pages').put({
        docId: id,
        page: 1,
        patch: {
          added: [{ id: 'legacy-1', text: '古', x0: 20, y0: 30, x1: 80, y1: 70 }],
          removed: [],
        },
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    };
    req.onerror = () => resolve();
  });
}, docId);
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.book').first().click();
await page.waitForSelector('.pdf-page');
await page.waitForTimeout(800);
const migrated = ((await readStore('jianzhu.glyphs'))[docId] ?? []);
check(migrated.length === 1 && migrated[0]?.text === '古', '旧 jianzhu-text 补丁迁入 glyph（补字不丢）');
check(migrated[0]?.x > 0 && migrated[0]?.x < 1, '迁移时按页尺寸归一化到 0~1');
const legacyAfter = await page.evaluate(async () => {
  const db = await new Promise((resolve) => {
    const req = indexedDB.open('jianzhu-text', 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  if (!db) return 0;
  return new Promise((resolve) => {
    const req = db.transaction('pages', 'readonly').objectStore('pages').getAll();
    req.onsuccess = () => resolve(req.result.length);
    req.onerror = () => resolve(0);
  });
});
check(legacyAfter === 0, '迁移成功后旧补丁缓存被清空（不会反复迁）');

/* ---------- 8. 输入工具（D-111）：默认手型、空白拖动平移、命中文字选中、框选建框 ---------- */
// 上一段把视口压到 360px 验窄屏；这一段的工具按钮在窄屏被收进「更多」，先恢复桌面宽度
await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(300);
const bar = page.locator('.reader__bar');
for (const name of ['手绘', '批注', '目录']) {
  const btn = bar.getByRole('button', { name, exact: true });
  if ((await btn.count()) > 0 && ((await btn.getAttribute('class')) ?? '').includes('btn--on')) await btn.click();
}
const textEditBtn = bar.getByRole('button', { name: '补字', exact: true });
if ((await textEditBtn.getAttribute('class') ?? '').includes('btn--on')) await textEditBtn.click();
await page.waitForTimeout(200);

const toolBtn = page.locator('.reader__bar button[title^="输入工具"]:visible').first();
check((await toolBtn.innerText()).trim() === '手型', '输入工具默认是手型（方案 §7.1）');
check((await page.locator('.pdf-drag-layer--hand').count()) > 0, '文本层挂上了手型语义');

// 找一个「不压任何文字」的点与第一个文字点
const pts = await page.evaluate(() => {
  const pageEl = document.querySelector('.pdf-page');
  if (!pageEl) return { blank: null, text: null };
  const box = pageEl.getBoundingClientRect();
  const spans = [...pageEl.querySelectorAll('.textLayer span')]
    .map((s) => s.getBoundingClientRect())
    .filter((r) => r.width > 1 && r.height > 1);
  const inSpan = (x, y) => spans.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  let blank = null;
  for (let gy = 0.04; gy < 0.96 && !blank; gy += 0.04) {
    for (let gx = 0.04; gx < 0.96 && !blank; gx += 0.04) {
      const x = box.left + box.width * gx;
      const y = box.top + box.height * gy;
      if (!inSpan(x, y)) blank = { x, y };
    }
  }
  const first = spans[0];
  return { blank, text: first ? { x: first.left + first.width / 2, y: first.top + first.height / 2 } : null };
});

if (pts.blank) {
  const before = await page.evaluate(() => {
    const s = document.querySelector('.pdf-scroll');
    if (!s) return { t: 0, l: 0, maxT: 0, maxL: 0 };
    s.scrollLeft = 0;
    // 向下拖 = 内容跟手下移 = scrollTop 减小，故先滚到中段留出余量
    s.scrollTop = Math.min(400, s.scrollHeight - s.clientHeight);
    return { t: s.scrollTop, l: s.scrollLeft, maxT: s.scrollHeight - s.clientHeight, maxL: s.scrollWidth - s.clientWidth };
  });
  await page.mouse.move(pts.blank.x, pts.blank.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(pts.blank.x, pts.blank.y + i * 18);
  await page.mouse.up();
  await page.waitForTimeout(260);
  const after = await page.evaluate(() => {
    const s = document.querySelector('.pdf-scroll');
    return s ? { t: s.scrollTop, l: s.scrollLeft } : { t: 0, l: 0 };
  });
  check(
    after.t !== before.t || after.l !== before.l,
    `手型下空白拖动平移画布（t ${before.t}→${after.t} / l ${before.l}→${after.l} / 可滚 ${before.maxT}x${before.maxL}）`,
  );
} else {
  check(false, '找不到空白点用于平移断言');
}

if (pts.text) {
  // 上一段平移把容器滚走了；复位后 pts 才是当前坐标
  await page.evaluate(() => {
    const s = document.querySelector('.pdf-scroll');
    if (s) s.scrollTop = 0;
  });
  await page.waitForTimeout(250);
  await page.mouse.move(pts.text.x, pts.text.y);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(pts.text.x + i * 12, pts.text.y);
  await page.waitForTimeout(120);
  const hits = await page.locator('.pdf-hit').count();
  await page.mouse.up();
  check(hits > 0, '手型下鼠标划在文字上仍能选中');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
} else {
  check(false, '找不到文字点用于选中断言');
}

await toolBtn.click();
check((await toolBtn.innerText()).trim() === '框选', '点按输入工具循环到「框选」');
await page.evaluate(() => {
  const s = document.querySelector('.pdf-scroll');
  if (s) s.scrollTop = 0;
});
await page.waitForTimeout(250);
const pageBox = await page.locator('.pdf-page').first().boundingBox();
await page.mouse.move(pageBox.x + 36, pageBox.y + 36);
await page.mouse.down();
await page.mouse.move(pageBox.x + 170, pageBox.y + 110);
await page.mouse.up();
await page.waitForTimeout(400);
check((await page.locator('.pdf-textedit').count()) > 0, '框选拖框自动进入补字模式');
check((await page.locator('.pdf-textedit__input').count()) > 0, '框选后直接弹出补字输入框（不必再拖一次）');
// 退出补字，工具应回到手型，避免下次误触
await page.keyboard.press('Escape');
await textEditBtn.click();
await page.waitForTimeout(200);

check(errs.length === 0, `无控制台错误${errs.length ? '：' + errs.slice(0, 3).join(' | ') : ''}`);

await browser.close();
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
