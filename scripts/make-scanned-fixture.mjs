/* eslint-disable no-undef */
/**
 * 生成「扫描件」夹具：整页只有一张位图，没有任何文字层（getTextContent 为空）。
 * OCR 的验收与冒烟都靠它——真实扫描 PDF 不好带进仓库，重绘一张效果一样。
 * 用法：node scripts/make-scanned-fixture.mjs → fixtures/fixture-scanned-2pages.pdf
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'fixtures');
mkdirSync(outDir, { recursive: true });

const W = 900;
const H = 1200;
const PAGES = 2;
const PAGE_W = 595;
const PAGE_H = 842;

const LINES = [
  '说文解字叙',
  '古者庖牺氏之王天下也仰则观象于天俯则观法于地',
  '视鸟兽之文与地之宜近取诸身远取诸物于是始作易八卦',
  '以垂宪象及神农氏结绳为治而统其事庶业其繁饰伪萌生',
  '黄帝之史仓颉见鸟兽蹏迒之迹知分理之可相别异也',
  '初造书契百工以乂万品以察盖取诸夬夬扬于王庭言文者',
  '宣教明化于王者朝庭君子所以施禄及下居德则忌也',
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H } });
const shots = [];
for (let p = 0; p < PAGES; p++) {
  const dataUrl = await page.evaluate(
    ({ w, h, lines, pageNo }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f6f1e4';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#1d1a17';
      ctx.textBaseline = 'top';
      let y = 90;
      ctx.font = '600 44px "Songti SC", "SimSun", serif';
      ctx.fillText(lines[0], 90, y);
      y += 90;
      ctx.font = '400 30px "Songti SC", "SimSun", serif';
      for (const line of lines.slice(1)) {
        ctx.fillText(line, 90, y);
        y += 56;
      }
      ctx.font = '400 22px "Songti SC", "SimSun", serif';
      ctx.fillText(`第 ${pageNo} 页`, 90, h - 70);
      return canvas.toDataURL('image/jpeg', 0.86);
    },
    { w: W, h: H, lines: LINES, pageNo: p + 1 },
  );
  shots.push(Buffer.from(dataUrl.split(',')[1], 'base64'));
}
await browser.close();

/** 手工拼 PDF：每页一个整幅 JPEG（/DCTDecode），不写任何文字指令 */
function buildPdf(jpegs) {
  const parts = [];
  let length = 0;
  /** 对象号 → 字节偏移 */
  const offsets = new Map();
  const push = (buf) => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'latin1');
    parts.push(b);
    length += b.length;
  };
  const begin = (num) => {
    offsets.set(num, length);
    push(`${num} 0 obj\n`);
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const n = jpegs.length;
  // 1 = Catalog，2 = Pages，之后每页三个对象：Page / Image / Contents
  const pageNum = (i) => 3 + i * 3;
  const imgNum = (i) => 4 + i * 3;
  const contentNum = (i) => 5 + i * 3;

  begin(1);
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2);
  push(`<< /Type /Pages /Kids [${jpegs.map((_, i) => `${pageNum(i)} 0 R`).join(' ')}] /Count ${n} >>\nendobj\n`);

  jpegs.forEach((jpeg, i) => {
    begin(pageNum(i));
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] `
      + `/Resources << /XObject << /Im0 ${imgNum(i)} 0 R >> >> /Contents ${contentNum(i)} 0 R >>\nendobj\n`,
    );
    begin(imgNum(i));
    push(
      `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB `
      + `/BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    );
    push(jpeg);
    push('\nendstream\nendobj\n');
    const content = `q ${PAGE_W} 0 0 ${PAGE_H} 0 0 cm /Im0 Do Q\n`;
    begin(contentNum(i));
    push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream\nendobj\n`);
  });

  const total = 3 + jpegs.length * 3 - 1;
  const xrefStart = length;
  push(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
  for (let num = 1; num <= total; num++) {
    push(`${String(offsets.get(num) ?? 0).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);
  return Buffer.concat(parts);
}

const pdf = buildPdf(shots);
const file = join(outDir, 'fixture-scanned-2pages.pdf');
writeFileSync(file, pdf);
console.log(`fixture-scanned-2pages.pdf  ${PAGES} pages  ${pdf.length} bytes`);

/* ---------- 竖排扫描件：验证 auto 方向判定（D-122） ---------- */

const browser2 = await chromium.launch();
const page2 = await browser2.newPage({ viewport: { width: W, height: H } });
const verticalShot = await page2.evaluate(
  ({ w, h, lines }) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f6f1e4';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#1d1a17';
    ctx.textBaseline = 'top';
    ctx.font = '400 38px "Songti SC", "SimSun", serif';
    // 右起竖排：每一行文字是一列，列从右往左排
    let x = w - 110;
    for (const line of lines) {
      let y = 90;
      for (const ch of line) {
        ctx.fillText(ch, x, y);
        y += 46;
      }
      x -= 66;
    }
    return canvas.toDataURL('image/jpeg', 0.86);
  },
  { w: W, h: H, lines: LINES.slice(0, 6) },
);
await browser2.close();
const verticalPdf = buildPdf([Buffer.from(verticalShot.split(',')[1], 'base64')]);
const verticalFile = join(outDir, 'fixture-scanned-vertical.pdf');
writeFileSync(verticalFile, verticalPdf);
console.log(`fixture-scanned-vertical.pdf  1 page  ${verticalPdf.length} bytes`);

/* ---------- 繁体扫描件：横排一页 + 竖排一页，验证 chi_tra / chi_tra_vert（B-119） ---------- */

const TRA_LINES = [
  '說文解字敘',
  '古者庖犧氏之王天下也仰則觀象於天俯則觀法於地',
  '視鳥獸之文與地之宜近取諸身遠取諸物於是始作易八卦',
  '以垂憲象及神農氏結繩為治而統其事庶業其繁飾偽萌生',
  '黃帝之史倉頡見鳥獸蹏迒之跡知分理之可相別異也',
  '初造書契百工以乂萬品以察蓋取諸夬夬揚於王庭言文者',
  '宣教明化於王者朝庭君子所以施祿及下居德則忌也',
];

const browser3 = await chromium.launch();
const page3 = await browser3.newPage({ viewport: { width: W, height: H } });
const traShots = await page3.evaluate(
  ({ w, h, lines }) => {
    const draw = (vertical) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f6f1e4';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#1d1a17';
      ctx.textBaseline = 'top';
      if (vertical) {
        ctx.font = '400 38px "Songti SC", "SimSun", serif';
        let x = w - 110;
        for (const line of lines.slice(0, 6)) {
          let y = 90;
          for (const ch of line) {
            ctx.fillText(ch, x, y);
            y += 46;
          }
          x -= 66;
        }
      } else {
        let y = 90;
        ctx.font = '600 44px "Songti SC", "SimSun", serif';
        ctx.fillText(lines[0], 90, y);
        y += 90;
        ctx.font = '400 30px "Songti SC", "SimSun", serif';
        for (const line of lines.slice(1)) {
          ctx.fillText(line, 90, y);
          y += 56;
        }
      }
      return canvas.toDataURL('image/jpeg', 0.86);
    };
    return [draw(false), draw(true)];
  },
  { w: W, h: H, lines: TRA_LINES },
);
await browser3.close();
const traJpegs = traShots.map((url) => Buffer.from(url.split(',')[1], 'base64'));
const traHFile = join(outDir, 'fixture-scanned-trad-h.pdf');
writeFileSync(traHFile, buildPdf([traJpegs[0]]));
console.log(`fixture-scanned-trad-h.pdf  1 page`);
const traVFile = join(outDir, 'fixture-scanned-trad-v.pdf');
writeFileSync(traVFile, buildPdf([traJpegs[1]]));
console.log(`fixture-scanned-trad-v.pdf  1 page`);
