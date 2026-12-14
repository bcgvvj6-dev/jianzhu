/**
 * 同步正文字体到 public/fonts（不入版本库，dev/build 前自动执行）。
 *
 * 为什么随包：古籍阅读的正文用系统宋体，在 Windows 上是 SimSun（点阵感重）、
 * 在 Android 上是 Noto Serif CJK（现代宋），两端不一致，而且都不是「老宋」。
 * 京華老宋体是复古铅字风貌的宋体，横细竖粗、三角顿角明显，正合本项目的气质（D-093）。
 *
 * 为什么转 WOFF2：原 TTF 34.89MB，WOFF2 后约 20.3MB，字形一个不动（只换容器）。
 * 转换用 wawoff2（WASM，纯 Node，不需要 Python / fonttools）。
 *
 * 授权：作者声明「免费商用，可嵌入电子产品、软件应用之中，不可单独作为字体文件出售，
 * 请勿修改字形、勿传播改版文件」。本项目只做原样嵌入，不做子集化、不改字形，
 * 许可声明随包放在 public/fonts/LICENSE-kinghwa-oldsong.txt。
 */
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { compress } from 'wawoff2';

const require = createRequire(import.meta.url);
const PKG = '@fontpkg/king-hwa-old-song';
const OUT_NAME = 'kinghwa-oldsong.woff2';

const LICENSE = `京華老宋体 / KingHwa OldSong
Copyright 2022 TerryWang. All rights reserved.
字体版本：Version 2.002

作者授权声明（原样引用）：
  本字体免费商用，可随意用于各类平面、包装、宣传、影视、网页等美术设计中，
  也可以嵌入电子产品、软件应用之中。本字体可随意复制传播，但不可单独作为
  字体文件出售、盈利。请勿随意修改本字体字形，更不许传播改版文件。
  本字体字形不符合任何地区的现有文字规范，切勿将本字体用于教育或其他用字
  讲究的正规场合。

本应用的使用方式：
  仅将字体文件原样嵌入并作为界面与正文字体使用；未做子集化、未改动任何字形、
  未单独分发或售卖字体文件。为减小体积，仅将 TTF 容器转为 WOFF2（无损压缩，
  字形数据不变）。

如不接受上述条件，删除 public/fonts/ 下的字体文件即可，界面会回落到系统宋体
（styles.css 的 --font-serif 里已按顺序写好兜底）。
`;

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const root = resolve(process.cwd());
  const outDir = join(root, 'public', 'fonts');
  const outFile = join(outDir, OUT_NAME);

  if (await exists(outFile)) {
    console.log(`[font] 已就绪：public/fonts/${OUT_NAME}`);
    return;
  }

  let pkgRoot;
  try {
    pkgRoot = dirname(require.resolve(`${PKG}/package.json`));
  } catch {
    console.warn(`[font] 未安装 ${PKG}，跳过（界面会回落到系统宋体）`);
    return;
  }

  // 包里的文件名带版本号（京華老宋体v2.002.ttf），所以按扩展名找而不是写死
  const ttfName = (await readdir(pkgRoot)).find((n) => n.toLowerCase().endsWith('.ttf'));
  if (!ttfName) {
    console.warn(`[font] ${PKG} 里没有 .ttf，跳过`);
    return;
  }

  const ttf = await readFile(join(pkgRoot, ttfName));
  const woff2 = await compress(ttf);
  await mkdir(outDir, { recursive: true });
  await writeFile(outFile, woff2);
  await writeFile(join(outDir, 'LICENSE-kinghwa-oldsong.txt'), LICENSE, 'utf8');
  console.log(
    `[font] ${ttfName} → public/fonts/${OUT_NAME}（${(ttf.length / 1048576).toFixed(1)}MB → ${(woff2.length / 1048576).toFixed(1)}MB）`,
  );
}

await main();
