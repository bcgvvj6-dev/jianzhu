/**
 * 阶段 1 技术验证：拿真实生成的竖排 PDF，跑通「列聚类 → 右起阅读 → 文本拼接」。
 * 这里用 pdf.js 在 Node 里取文本项，喂给 src/core/selection.ts 的纯函数，
 * 证明算法对真实文本层成立（坐标系为 scale=1 归一化页坐标）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { groupColumns, selectVertical, type TextItemLike } from './selection';

const FIXTURE = join(process.cwd(), 'fixtures', 'fixture-vertical-3pages.pdf');
const COLUMNS = 10;
const CHARS = 18;
const V_TEXT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz';

interface PageItems {
  page: number;
  items: TextItemLike[];
  width: number;
  height: number;
}

async function extractPage(pageNumber: number, doc: pdfjs.PDFDocumentProxy): Promise<PageItems> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items: TextItemLike[] = [];
  for (const raw of content.items) {
    if (!('str' in raw) || raw.str.trim() === '') continue;
    const tx = pdfjs.Util.transform(viewport.transform, raw.transform);
    const fontHeight = Math.hypot(tx[2]!, tx[3]!);
    const x0 = tx[4]!;
    const y1 = tx[5]!;
    items.push({
      str: raw.str,
      x0,
      y0: y1 - fontHeight,
      x1: x0 + raw.width * viewport.scale,
      y1,
    });
  }
  return { page: pageNumber, items, width: viewport.width, height: viewport.height };
}

describe('竖排 PDF 列聚类（真实文本层）', () => {
  it('三页都能从文本层聚出 10 列，且列按右起排序', async () => {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(FIXTURE)) }).promise;
    try {
      for (let p = 1; p <= 3; p++) {
        const { items } = await extractPage(p, doc);
        expect(items.length).toBe(COLUMNS * CHARS);
        const columns = groupColumns(items);
        expect(columns).toHaveLength(COLUMNS);
        // 右起：列的 x1 依次递减
        for (let i = 1; i < columns.length; i++) {
          expect(columns[i]!.x1).toBeLessThan(columns[i - 1]!.x1);
        }
        // 列内自上而下：y0 递增
        for (const col of columns) {
          const ys = col.items.map((it) => it.y0);
          expect(ys).toEqual([...ys].sort((a, b) => a - b));
        }
      }
    } finally {
      await doc.destroy();
    }
  });

  it('整页拖拽按右列优先拼出完整文本', async () => {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(FIXTURE)) }).promise;
    try {
      const page1 = await extractPage(1, doc);
      const sel = selectVertical(page1.items, { x0: 0, y0: 0, x1: page1.width, y1: page1.height });
      const expected = Array.from({ length: COLUMNS }, (_, col) =>
        Array.from({ length: CHARS }, (_, row) => V_TEXT[(1 * 7 + col * CHARS + row) % V_TEXT.length]).join(''),
      ).join('');
      expect(sel.text).toBe(expected);
      expect(sel.columns).toHaveLength(COLUMNS);
    } finally {
      await doc.destroy();
    }
  });

  it('只拖右起第一列的中段，得到该列前 6 个字（含换列时不串字）', async () => {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(FIXTURE)) }).promise;
    try {
      const page1 = await extractPage(1, doc);
      const firstCol = groupColumns(page1.items)[0]!;
      const sel = selectVertical(page1.items, {
        x0: firstCol.x0 + 1,
        y0: firstCol.items[0]!.y0 + 1,
        x1: firstCol.x1 - 1,
        y1: firstCol.items[5]!.y1 - 1,
      });
      const head = V_TEXT.slice(7, 13);
      expect(sel.text).toBe(head);
      expect(sel.columns).toHaveLength(1);
    } finally {
      await doc.destroy();
    }
  });
});
