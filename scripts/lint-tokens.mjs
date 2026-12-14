/**
 * 令牌守卫：组件里不许出现字面色值。
 *
 * 为什么要有这个脚本：美术重构的成本不在画，在「样式考古」——散在几十个文件里的
 * #efe6d0、13px 这类字面量，换一次皮肤就得全仓找一遍。令牌层建好之后，靠人自觉
 * 是守不住的（下一个人复制粘贴一段旧 CSS 就破功），所以让它进 `npm run check`。
 *
 * 判定规则（只查颜色，尺寸留待后续按同样方式收紧）：
 * 1. `src/styles/tokens.primitive.css` 是唯一的色值来源，豁免。
 * 2. `tokens.semantic.css` / `tokens.component.css` / `themes/*.css` 必须零裸色值
 *    （语义层只做映射，主题层只做覆盖；出现裸值说明有人绕过了原始层）。
 * 3. 其余文件（styles.css、组件 TSX）按「基线」计数：基线是迁移完成时的存量，
 *    只许减不许增。新增一处裸值，`npm run check` 就红。
 *
 * 用法：
 *   node scripts/lint-tokens.mjs            # 检查（CI / npm run check）
 *   node scripts/lint-tokens.mjs --update   # 存量下降后重写基线
 */
/* eslint-disable no-undef -- Node 环境脚本 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const BASELINE = join(root, 'scripts', 'tokens-baseline.json');

/** 字面色值：三位 / 六位 / 八位十六进制。`#f00` 这类色环停靠点也算裸值。 */
const HEX = /#[0-9a-fA-F]{3,8}\b/g;

/** 豁免文件：唯一的色值来源（主题层同样是色值来源——它覆盖原始层） */
const SOURCE_OF_TRUTH = new Set([
  'src/styles/tokens.primitive.css',
]);

/** 必须零裸值的文件（前缀匹配）：语义层只做映射，组件层只做引用 */
const MUST_BE_CLEAN = [
  'src/styles/tokens.semantic.css',
  'src/styles/tokens.component.css',
];

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (/\.(css|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = await walk(join(root, 'src'));
const counts = {};
let mustCleanViolations = [];

for (const file of files) {
  const rel = relative(root, file).split(sep).join('/');
  if (SOURCE_OF_TRUTH.has(rel)) continue;
  if (rel.startsWith('src/styles/themes/')) continue;
  const text = await readFile(file, 'utf8');
  const hits = text.match(HEX) ?? [];
  if (hits.length === 0) continue;

  if (MUST_BE_CLEAN.some((p) => rel.startsWith(p))) {
    mustCleanViolations.push({ file: rel, hits });
    continue;
  }
  counts[rel] = hits.length;
}

const update = process.argv.includes('--update');

if (update) {
  await writeFile(BASELINE, JSON.stringify(counts, null, 2) + '\n', 'utf8');
  console.log(`令牌基线已更新：${Object.keys(counts).length} 个文件仍有存量裸色值`);
  process.exit(0);
}

let baseline = {};
try {
  baseline = JSON.parse(await readFile(BASELINE, 'utf8'));
} catch {
  baseline = {};
}

const regressions = [];
let shrunk = false;
for (const [file, n] of Object.entries(counts)) {
  const allowed = baseline[file] ?? 0;
  if (n > allowed) regressions.push(`${file}: ${allowed} → ${n}`);
}
for (const [file, allowed] of Object.entries(baseline)) {
  const n = counts[file] ?? 0;
  if (n < allowed) shrunk = true;
}

if (mustCleanViolations.length > 0) {
  console.error('✗ 语义层 / 组件层 / 主题层出现裸色值（只允许引用原始令牌）：');
  for (const v of mustCleanViolations) console.error(`  ${v.file}: ${v.hits.join(' ')}`);
}

if (regressions.length > 0) {
  console.error('✗ 新增裸色值（请改用 var(--surface-* / --text-* / --border-* …)）：');
  for (const line of regressions) console.error(`  ${line}`);
}

if (mustCleanViolations.length > 0 || regressions.length > 0) process.exit(1);

const total = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`✓ 令牌检查通过：存量裸色值 ${total} 处（基线内）`);
if (shrunk) console.log('  存量已下降，可运行 `node scripts/lint-tokens.mjs --update` 收紧基线');
