/* eslint-disable no-undef */
// 阶段 4 冒烟：自输词典（新增 → 拼音分组 → 句式类型顺序 → 搜索 → 编辑 → 删除 → 标签与持久化）
// 前置：npm run dev（5173）、npm i -D playwright --no-save、npx playwright install chromium
// 用法：node scripts/smoke-stage4-dict.mjs
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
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

async function openDict() {
  await page.locator('.home__bar').getByRole('button', { name: '词典', exact: true }).click();
  await page.waitForSelector('.dict', { timeout: 10000 });
}

/** kind: char | word | pattern */
async function addEntry({ kind, term, pinyin = '', pattern = 'judge', note = '', example = '' }) {
  await page.locator('.dict__bar .btn--primary').click();
  await page.waitForSelector('.meta-dialog');
  const selects = page.locator('.meta-dialog__field select');
  await selects.nth(0).selectOption(kind);
  if (kind === 'pattern') await selects.nth(1).selectOption(pattern);
  await page.locator('.meta-dialog__field input').first().fill(term);
  if (pinyin) await page.getByPlaceholder('可留空，按首字自动归组').fill(pinyin);
  const areas = page.locator('.meta-dialog__body textarea');
  if (note) await areas.nth(0).fill(note);
  if (example) await areas.nth(1).fill(example);
  await page.locator('.meta-dialog__foot .btn--primary').click();
  await page.waitForSelector('.meta-dialog', { state: 'detached', timeout: 8000 });
}

await page.goto(URL_BASE);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector('.home');

// 1. 书架入口 → 词典页
await openDict();
check('书架可打开词典页', await page.locator('.dict').isVisible());
check('词典标签出现在标签栏', (await page.locator('.tab--dict .tab__title').innerText()) === '词典');

// 2. 新增三个「字」，验证 A–Z 分组与顺序
await addEntry({ kind: 'char', term: '说', note: '释也，告也。' });
await addEntry({ kind: 'char', term: '阿', note: '大陵也。' });
await addEntry({ kind: 'char', term: '字', note: '乳也，爱也。', example: '《说文》' });
await page.waitForTimeout(600); // 等 pinyin-pro 到位后重排

const charHeads = await page.locator('.dict__group-head').allInnerTexts();
check('字按首字母分三组', charHeads.length === 3, JSON.stringify(charHeads));
check('分组顺序 A→S→Z', charHeads.join('') === 'ASZ', JSON.stringify(charHeads));

await page.locator('.dict__seg-btn').filter({ hasText: /^字/ }).click();
const firstChar = await page.locator('.dict__group-head').first().innerText();
check('默认类别为「字」且首组为 A', firstChar === 'A', firstChar);

// 3. 词：拼音归组
await page.locator('.dict__seg-btn').filter({ hasText: /^词/ }).click();
await addEntry({ kind: 'word', term: '训诂', pinyin: 'xun gu', note: '解释古书文义。' });
const wordHeads = await page.locator('.dict__group-head').allInnerTexts();
check('词按填写拼音归入 X 组', wordHeads.join('') === 'X', JSON.stringify(wordHeads));
check('词条内容可见', (await page.locator('.dict__term').allInnerTexts()).includes('训诂'));

// 4. 句式：类型顺序 判断 → 疑问 → 特殊固定 → 其他
await page.locator('.dict__seg-btn').filter({ hasText: /^句式/ }).click();
await addEntry({ kind: 'pattern', term: '……者……也', pattern: 'judge', note: '判断句。' });
await addEntry({ kind: 'pattern', term: '何……之有', pattern: 'question', note: '疑问句。' });
await addEntry({ kind: 'pattern', term: '不亦……乎', pattern: 'fixed', note: '固定句式。' });
const patternHeads = await page.locator('.dict__group-head').allInnerTexts();
check(
  '句式按类型顺序分组',
  patternHeads.join('|') === '判断句|疑问句|特殊固定句式',
  JSON.stringify(patternHeads),
);

// 5. 搜索（跨类别）
await page.locator('.dict__search').fill('训诂');
await page.waitForTimeout(200);
check('搜索命中跨类别词条', (await page.locator('.dict__term').allInnerTexts()).includes('训诂'));
check(
  '搜索时组头带类别前缀',
  (await page.locator('.dict__group-head').allInnerTexts()).some((t) => t.startsWith('词 ·')),
  JSON.stringify(await page.locator('.dict__group-head').allInnerTexts()),
);
await page.locator('.dict__search').fill('何');
const heHeads = await page.locator('.dict__group-head').allInnerTexts();
check(
  '搜索「何」只剩疑问句条目',
  heHeads.length === 1 && heHeads[0].includes('疑问句'),
  JSON.stringify(heHeads),
);
await page.locator('.dict__search').fill('');
check('清空搜索恢复三组', (await page.locator('.dict__group-head').count()) === 3);

// 6. 编辑
await page.locator('.dict__entry', { hasText: '不亦……乎' }).click();
await page.waitForSelector('.meta-dialog');
await page.locator('.meta-dialog__body textarea').first().fill('反问，语气委婉。');
await page.locator('.meta-dialog__foot .btn--primary').click();
await page.waitForSelector('.meta-dialog', { state: 'detached' });
check(
  '编辑后释义已更新',
  (await page.locator('.dict__entry', { hasText: '不亦……乎' }).innerText()).includes('反问'),
);

// 7. 校验：字类在输入这一层就只收一个字（B-103：报错不再后置到按保存那一刻）
await page.locator('.dict__bar .btn--primary').click();
await page.waitForSelector('.meta-dialog');
await page.locator('.meta-dialog__field select').first().selectOption('char');
const charInput = page.locator('.meta-dialog__field input').first();
await charInput.fill('两字');
check('「字」输入框只收一个字', (await charInput.inputValue()) === '两');
check('当场说明只收一个字', (await page.locator('.field__hint').innerText()).includes('一个字'));
await page.locator('.meta-dialog__foot .btn').first().click();
await page.waitForSelector('.meta-dialog', { state: 'detached' });

// 8. 删除（二次确认）
await page.locator('.dict__seg-btn').filter({ hasText: /^字/ }).click();
await page.locator('.dict__entry', { hasText: '阿' }).click();
await page.waitForSelector('.meta-dialog');
await page.locator('.dict-editor__del').click();
check('首次点删除不立即执行', (await page.locator('.dict-editor__del').innerText()).includes('确认'));
await page.locator('.dict-editor__del').click();
await page.waitForSelector('.meta-dialog', { state: 'detached' });
await page.locator('.dict__seg-btn').filter({ hasText: /^字/ }).click();
check('删除后条目消失', !(await page.locator('.dict__term').allInnerTexts()).includes('阿'));

// 9. 词典标签与文档标签共存、可来回切换
await page.getByRole('button', { name: '返回书架' }).click();
await page.waitForSelector('.home');
const chooserPromise = page.waitForEvent('filechooser');
await page.locator('.home__bar .btn--primary').click();
await (await chooserPromise).setFiles(join(here, '..', 'fixtures', 'fixture-D-headings.docx'));
await page.waitForSelector('.book', { timeout: 20000 });
await page.locator('.book').first().click();
await page.waitForSelector('.docx-view', { timeout: 20000 });
await page.locator('.tab--dict').click();
await page.waitForSelector('.dict');
check('文档标签与词典标签共存', (await page.locator('.tab').count()) === 2);
await page.locator('.tab:not(.tab--dict)').click();
await page.waitForSelector('.docx-view', { timeout: 15000 });
check('点文档标签回到阅读器', await page.locator('.docx-view').isVisible());
await page.locator('.tab--dict').click();
await page.waitForSelector('.dict');
check('点词典标签回到词典', await page.locator('.dict').isVisible());

// 10. 持久化：刷新后词条仍在
await page.reload();
await page.waitForSelector('.home');
await openDict();
check('刷新后词条保留', (await page.locator('.dict__term').allInnerTexts()).length >= 1);
const countAfterReload = await page.locator('.dict__seg-btn').first().innerText();
check('刷新后类别计数正确', countAfterReload.includes('2'), countAfterReload);

// 11. B-027 / B-028：导入导出入口与主题切换
await page.getByRole('button', { name: '更多操作' }).click();
await page.waitForSelector('.menu', { timeout: 5000 });
const menuItems = await page.locator('.menu__item').allInnerTexts();
check(
  '词典提供 JSON / CSV 导入导出',
  menuItems.some((t) => t.includes('导出 JSON')) && menuItems.some((t) => t.includes('导入')),
  menuItems.join(' | '),
);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
check('词典主题按钮在（跟随阅读 / 夜读 / 纸白）', (await page.locator('.dict__theme').count()) === 1);

check('无运行时报错', errors.length === 0, errors.slice(0, 2).join(' / '));

await page.screenshot({ path: 'dist/smoke-stage4-dict.png', fullPage: false });
await browser.close();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
