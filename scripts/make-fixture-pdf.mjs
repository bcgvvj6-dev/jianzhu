// 生成验收用的小型 PDF（标准字体、无压缩），供阶段 0 验收「导入 3 本 PDF」使用。
// 用法：node scripts/make-fixture-pdf.mjs   → 输出到 fixtures/
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'fixtures');
mkdirSync(outDir, { recursive: true });

const BOOKS = [
  { name: 'fixture-A-5pages.pdf', pages: 5, title: 'Fixture A', outline: true },
  { name: 'fixture-B-12pages.pdf', pages: 12, title: 'Fixture B', outline: false },
  { name: 'fixture-C-30pages.pdf', pages: 30, title: 'Fixture C', outline: false },
];

/** 竖排夹具：用于阶段 1 的列聚类选择验证（每字一个 Tj，列从右往左） */
const VERTICAL = { name: 'fixture-vertical-3pages.pdf', pages: 3 };

const V_PAGE_W = 595;
const V_PAGE_H = 842;
const V_COLUMNS = 10;
const V_CHARS = 18;
const V_COL_W = 26;
const V_LEFT_MARGIN = 60;
const V_TOP = 80;
const V_CHAR_H = 20;
// 用无空白的字符序列，保证 pdf.js 文本项与源码一一对应
const V_TEXT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz';

const PAGE_W = 595;
const PAGE_H = 842;
const LINES_PER_PAGE = 24;

function escapePdfString(s) {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/** 中文标题用 UTF-16BE 十六进制字符串（带 BOM），避免 PDFDocEncoding 乱码 */
function pdfTextString(s) {
  const swapped = Buffer.from(Buffer.from(s, 'utf16le')).swap16();
  return `<FEFF${swapped.toString('hex')}>`;
}

function contentStream(title, page, pages) {
  const lines = [`${title}  page ${page} / ${pages}`, ''];
  for (let i = 1; i < LINES_PER_PAGE; i++) {
    lines.push(`Line ${String(i).padStart(2, '0')}  The quick brown fox jumps over the lazy dog. 0123456789`);
  }
  let ops = 'BT\n/F1 18 Tf\n72 770 Td\n';
  ops += `(${escapePdfString(lines[0])}) Tj\n`;
  ops += '/F1 11 Tf\n0 -30 Td\n';
  for (const line of lines.slice(1)) {
    ops += `(${escapePdfString(line)}) Tj\n0 -28 Td\n`;
  }
  ops += 'ET\n';
  return ops;
}

function buildPdf({ pages, width = PAGE_W, height = PAGE_H, streamFor, outline = false }) {
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length; // 1-based object number
  };

  const catalogNum = add('<< /Type /Catalog /Pages 2 0 R >>');
  const pagesNum = add('');
  const fontNum = add('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>');
  const pageNums = [];
  for (let p = 1; p <= pages; p++) {
    const stream = streamFor(p);
    const contentNum = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`);
    pageNums.push(add(
      `<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 ${width} ${height}] `
      + `/Resources << /Font << /F1 ${fontNum} 0 R >> >> /Contents ${contentNum} 0 R >>`,
    ));
  }
  objects[pagesNum - 1] = `<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages} >>`;

  // 目录（outline）：两级、指向第 1 与第 3 页，供目录面板与节批注验收
  if (outline) {
    const rootNum = add('');
    const titles = [
      ['卷一 起始', pageNums[0], 0],
      ['卷一 次节', pageNums[Math.min(1, pages - 1)], 1],
      ['卷二 起始', pageNums[Math.min(2, pages - 1)], 0],
    ];
    const itemNums = titles.map(([title, pageRef], i) => {
      const prev = i > 0 ? ` /Prev ${rootNum + i} 0 R` : '';
      const next = i < titles.length - 1 ? ` /Next ${rootNum + i + 2} 0 R` : '';
      return add(
        `<< /Title ${pdfTextString(title)} /Parent ${rootNum} 0 R${prev}${next} `
        + `/Dest [${pageRef} 0 R /XYZ 0 ${height} 0] >>`,
      );
    });
    objects[rootNum - 1] = `<< /Type /Outlines /First ${itemNums[0]} 0 R /Last ${itemNums[itemNums.length - 1]} 0 R /Count ${itemNums.length} >>`;
    objects[catalogNum - 1] = `<< /Type /Catalog /Pages ${pagesNum} 0 R /Outlines ${rootNum} 0 R >>`;
  }

  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogNum} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** 竖排页：10 列 × 18 字，每字单独一个 Tj 定位（模拟 pdf.js 的逐字文本项） */
function verticalStream(page) {
  let ops = 'BT\n/F1 14 Tf\n';
  for (let col = 0; col < V_COLUMNS; col++) {
    const x = V_PAGE_W - V_LEFT_MARGIN - (col + 1) * V_COL_W + 6;
    for (let row = 0; row < V_CHARS; row++) {
      const ch = V_TEXT[(page * 7 + col * V_CHARS + row) % V_TEXT.length];
      const y = V_PAGE_H - V_TOP - row * V_CHAR_H;
      ops += `1 0 0 1 ${x} ${y} Tm (${escapePdfString(ch)}) Tj\n`;
    }
  }
  ops += 'ET\n';
  return ops;
}

for (const book of BOOKS) {
  const file = join(outDir, book.name);
  const buf = buildPdf({
    pages: book.pages,
    outline: book.outline,
    streamFor: (p) => contentStream(book.title, p, book.pages),
  });
  writeFileSync(file, buf);
  console.log(`${book.name}  ${book.pages} pages  ${buf.length} bytes`);
}

const vertical = buildPdf({ pages: VERTICAL.pages, streamFor: verticalStream });
writeFileSync(join(outDir, VERTICAL.name), vertical);
console.log(`${VERTICAL.name}  ${VERTICAL.pages} pages  ${vertical.length} bytes`);
