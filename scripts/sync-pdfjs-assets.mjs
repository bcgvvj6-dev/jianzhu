/**
 * 把 pdf.js 的 cMap 与标准字体复制到 public/pdfjs/（D-060）。
 *
 * 为什么必须自带：不提供 cMapUrl 时，用预定义 CMap 编码的中文 PDF
 * 会「能翻页但取不到字」；不提供 standardFontDataUrl 时，没有内嵌字体的
 * 那几页（封面、页眉、图表标签）会渲染成空白方块。
 * 这两份资源由 npm 包提供，复制到 public 下即随构建产物一起进 dist，
 * 桌面端（Tauri）与浏览器回退都能用相对路径取到。
 *
 * 逐文件比对而不是整目录 cp：整目录覆盖会先删后写，在有删除保护的环境里
 * 会被拦下（一次运行要删 185 个文件），而这两份资源其实从不变化。
 */
/* eslint-disable no-undef -- Node 环境脚本：URL 由 node:url 提供 */
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const from = join(root, 'node_modules', 'pdfjs-dist');
const to = join(root, 'public', 'pdfjs');

async function sameSize(a, b) {
  try {
    const [sa, sb] = await Promise.all([stat(a), stat(b)]);
    return sa.size === sb.size;
  } catch {
    return false;
  }
}

async function copyDir(src, dst) {
  await mkdir(dst, { recursive: true });
  const entries = await readdir(src, { withFileTypes: true });
  let n = 0;
  for (const entry of entries) {
    const s = join(src, entry.name);
    const d = join(dst, entry.name);
    if (entry.isDirectory()) {
      n += await copyDir(s, d);
      continue;
    }
    if (await sameSize(s, d)) {
      n++;
      continue;
    }
    await copyFile(s, d);
    n++;
  }
  return n;
}

await mkdir(to, { recursive: true });
const cmaps = await copyDir(join(from, 'cmaps'), join(to, 'cmaps'));
const fonts = await copyDir(join(from, 'standard_fonts'), join(to, 'standard_fonts'));
console.log(`pdf.js 资源就绪：cmaps ${cmaps} 个、standard_fonts ${fonts} 个 → public/pdfjs`);
