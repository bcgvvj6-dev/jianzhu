/**
 * 同步 OCR 运行时资源到 public/ocr（不入版本库，dev/build 前自动执行）。
 *
 * 为什么不用 CDN：OCR 是「打开一本书就能用」的基础能力，不该依赖当时的网络。
 *
 * 体积账（B-056）：默认只带 SIMD 版 core（约 6.8MB），非 SIMD 的两个文件
 * （tesseract-core-lstm.wasm + .wasm.js，约 6.8MB）不再同步——它们只是给
 * 不支持 SIMD 的老 WebView 兜底，而目标是 WebView2 与 Android WebView 7+，
 * 两者都支持 SIMD。确实要支持老设备时用 `OCR_LEGACY_CORE=1` 重新同步。
 * 语言模型四个（简/繁 × 横/竖，best_int）：简体两个 3.3MB + 繁体两个 3.3MB（B-119）。
 * 现在的合计：worker 124KB + core 6.8MB + 四个语言模型 6.6MB ≈ 13.6MB（原 17MB）。
 */
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** 从包的 package.json 定位根目录，避免依赖 node_modules 的层叠结构 */
function pkgDir(name) {
  return dirname(require.resolve(`${name}/package.json`));
}

/** 大小相同即视为已同步：避免每次 dev 都重写 12MB，也避开删除保护 */
async function changed(from, to) {
  try {
    const [a, b] = await Promise.all([stat(from), stat(to)]);
    return a.size !== b.size;
  } catch {
    return true;
  }
}

async function put(from, to) {
  if (!(await changed(from, to))) return;
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, to);
}

async function main() {
  const root = resolve(process.cwd());
  const out = join(root, 'public', 'ocr');

  const tess = pkgDir('tesseract.js');
  const core = pkgDir('tesseract.js-core');

  const legacyCore = process.env.OCR_LEGACY_CORE === '1';
  const jobs = [
    [join(tess, 'dist', 'worker.min.js'), join(out, 'worker.min.js')],
    [join(core, 'tesseract-core-simd-lstm.wasm'), join(out, 'core', 'tesseract-core-simd-lstm.wasm')],
    [join(core, 'tesseract-core-simd-lstm.wasm.js'), join(out, 'core', 'tesseract-core-simd-lstm.wasm.js')],
  ];
  if (legacyCore) {
    // 老设备兜底：不支持 SIMD 的 WebView 会落到这一套
    jobs.push([join(core, 'tesseract-core-lstm.wasm'), join(out, 'core', 'tesseract-core-lstm.wasm')]);
    jobs.push([join(core, 'tesseract-core-lstm.wasm.js'), join(out, 'core', 'tesseract-core-lstm.wasm.js')]);
  }

  // 语言模型：优先 best_int（体积小、精度高），缺失时退回标准包
  const langs = [
    ['@tesseract.js-data/chi_sim', 'chi_sim'],
    ['@tesseract.js-data/chi_sim_vert', 'chi_sim_vert'],
    ['@tesseract.js-data/chi_tra', 'chi_tra'],
    ['@tesseract.js-data/chi_tra_vert', 'chi_tra_vert'],
  ];
  for (const [pkg, lang] of langs) {
    const base = pkgDir(pkg);
    const candidates = [
      join(base, '4.0.0_best_int', `${lang}.traineddata.gz`),
      join(base, '4.0.0', `${lang}.traineddata.gz`),
    ];
    let picked = null;
    for (const c of candidates) {
      if (await exists(c)) {
        picked = c;
        break;
      }
    }
    if (!picked) {
      console.warn(`[ocr] 缺少 ${lang} 模型，跳过（识别会不可用）`);
      continue;
    }
    jobs.push([picked, join(out, 'lang', `${lang}.traineddata.gz`)]);
  }

  for (const [from, to] of jobs) {
    if (!(await exists(from))) {
      console.warn(`[ocr] 源文件缺失：${from}`);
      continue;
    }
    await put(from, to);
  }
  console.log(
    `[ocr] 资源已同步到 public/ocr（${jobs.length} 个文件${legacyCore ? '，含非 SIMD 兜底' : '，仅 SIMD'}）`,
  );
}

await main();
