import { describe, expect, it } from 'vitest';
import type { TextItemLike } from '../core/selection';
import {
  averageConfidence,
  buildOcrPage,
  dedupeWords,
  dropOrphanPunctuation,
  flattenWords,
  groupWordColumns,
  pageTextOf,
  reflowPageText,
  ReflowRefusedError,
  unifyCjkPunctuation,
  unifyPagePunctuation,
  type RawBlock,
} from './postprocess';
import type { OcrPage, OcrWord } from './types';

const word = (text: string, x0: number, y0: number, conf = 90) => ({
  text,
  confidence: conf,
  bbox: { x0, y0, x1: x0 + 20, y1: y0 + 20 },
});

describe('识别结果压平', () => {
  const blocks: RawBlock[] = [
    {
      paragraphs: [
        {
          lines: [
            { words: [word('上', 0, 0), word('层', 20, 0), { text: '  ', confidence: 90, bbox: { x0: 40, y0: 0, x1: 60, y1: 20 } }] },
          ],
        },
      ],
    },
  ];

  it('只留有字的词，空白与低置信碎片被丢掉', () => {
    const words = flattenWords(blocks);
    expect(words.map((w) => w.text)).toEqual(['上', '层']);
  });

  it('置信度极低的碎片不进结果', () => {
    const bad: RawBlock[] = [{ paragraphs: [{ lines: [{ words: [word('上', 0, 0, 5)] }] }] }];
    expect(flattenWords(bad)).toHaveLength(0);
  });

  it('宽高比离谱的框不是字', () => {
    const line: RawBlock[] = [
      { paragraphs: [{ lines: [{ words: [{ text: '—', confidence: 80, bbox: { x0: 0, y0: 0, x1: 400, y1: 2 } }] }] }] },
    ];
    expect(flattenWords(line)).toHaveLength(0);
  });
});

describe('去重与孤立标点', () => {
  it('同一处两遍识别只留置信度高的', () => {
    const words = [
      { text: '学', x0: 0, y0: 0, x1: 20, y1: 20, conf: 60 },
      { text: '学', x0: 1, y0: 1, x1: 21, y1: 21, conf: 95 },
    ];
    expect(dedupeWords(words)).toHaveLength(1);
    expect(dedupeWords(words)[0]!.conf).toBe(95);
  });

  it('孤立的低置信句点被当成噪点丢掉，行内标点保留', () => {
    const words = [
      { text: '上', x0: 0, y0: 0, x1: 20, y1: 20, conf: 90 },
      { text: '.', x0: 40, y0: 0, x1: 44, y1: 20, conf: 40 },
      { text: '层', x0: 60, y0: 0, x1: 80, y1: 20, conf: 90 },
      { text: '·', x0: 0, y0: 200, x1: 6, y1: 206, conf: 40 },
    ];
    expect(dropOrphanPunctuation(words).map((w) => w.text)).toEqual(['上', '.', '层']);
  });
});

describe('标点统一', () => {
  it('中文旁的半角标点转全角', () => {
    expect(unifyCjkPunctuation('学,科')).toBe('学，科');
    expect(unifyCjkPunctuation('a,b')).toBe('a,b');
  });

  it('中文页里单独成词的半角标点也转全角', () => {
    const items: TextItemLike[] = [
      { str: '其', x0: 0, y0: 0, x1: 20, y1: 20 },
      { str: ',', x0: 20, y0: 0, x1: 30, y1: 20 },
      { str: '实', x0: 30, y0: 0, x1: 50, y1: 20 },
    ];
    expect(unifyPagePunctuation(items)[1]!.str).toBe('，');
  });

  it('英文页不动标点', () => {
    const items: TextItemLike[] = [
      { str: 'the', x0: 0, y0: 0, x1: 40, y1: 20 },
      { str: ',', x0: 40, y0: 0, x1: 48, y1: 20 },
      { str: 'and', x0: 48, y0: 0, x1: 88, y1: 20 },
    ];
    expect(unifyPagePunctuation(items)[1]!.str).toBe(',');
  });
});

describe('整页组装', () => {
  it('坐标经 toPage 换算，置信度按词长加权', () => {
    const page = buildOcrPage({
      blocks: [{ paragraphs: [{ lines: [{ words: [word('上', 10, 20), word('层', 40, 20)] }] }] }],
      toPage: (x, y) => ({ x: x * 2, y: y * 2 }),
      page: 3,
      width: 600,
      height: 800,
      lang: 'chi_sim',
      psm: 3,
      elapsed: 1200,
      confidence: 0,
    });
    expect(page.page).toBe(3);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]!.x0).toBe(20);
    expect(page.confidence).toBe(90);
  });

  it('按词长加权：一个短符号拉不动均值', () => {
    const words = [
      { text: '上层建筑', x0: 0, y0: 0, x1: 80, y1: 20, conf: 95 },
      { text: '。', x0: 80, y0: 0, x1: 90, y1: 20, conf: 30 },
    ];
    // 95×4 字 + 30×1 字 → 82，符号只占一成权重
    expect(averageConfidence(words)).toBeCloseTo(82, 0);
  });

  it('页面置信度按留下来的词算，不取 tesseract 的整页均值（P2-6）', () => {
    const page = buildOcrPage({
      blocks: [{ paragraphs: [{ lines: [{ words: [word('上', 10, 20), word('层', 40, 20)] }] }] }],
      toPage: (x, y) => ({ x, y }),
      page: 1,
      width: 600,
      height: 800,
      lang: 'chi_sim',
      psm: 3,
      elapsed: 800,
      // tesseract 的整页均值：含被丢掉的噪点词，故意给得很低
      confidence: 20,
    });
    // 留下来的两个词都是 90 → 页面置信度必须是 90，而不是 20
    expect(page.confidence).toBe(90);
  });
});

/* ---------- 方向（P1-6 / P1-7 / P1-8） ---------- */

/** 竖排两列：右列「古者庖犧氏」、左列「之王天下也」，字 20×20，列间空 20 */
const vWords = (): OcrWord[] => {
  const cols = [
    { x: 300, text: ['古', '者', '庖', '犧', '氏'] },
    { x: 260, text: ['之', '王', '天', '下', '也'] },
  ];
  const out: OcrWord[] = [];
  for (const col of cols) {
    col.text.forEach((ch, i) => {
      out.push({ text: ch, x0: col.x, y0: 40 + i * 20, x1: col.x + 20, y1: 60 + i * 20, conf: 90 });
    });
  }
  return out;
};

const asPage = (words: OcrWord[]): OcrPage => ({
  page: 1,
  width: 600,
  height: 800,
  items: words.map((w) => ({ str: w.text, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 })),
  words,
  confidence: averageConfidence(words),
  lang: 'chi_sim+chi_sim_vert',
  psm: 5,
  elapsed: 0,
  at: 0,
});

describe('孤立标点按方向判邻接（P1-7）', () => {
  // 竖排一列三个词，逗号置信度 40：相邻两字的 Δy ≈ 一个字高，按 y 判永远「不同行」
  const column: OcrWord[] = [
    { text: '古', x0: 0, y0: 0, x1: 20, y1: 20, conf: 90 },
    { text: '，', x0: 0, y0: 20, x1: 20, y1: 40, conf: 40 },
    { text: '者', x0: 0, y0: 40, x1: 20, y1: 60, conf: 90 },
  ];

  it('竖排：同列有字就不算孤立，逗号保留', () => {
    expect(dropOrphanPunctuation(column, { vertical: true }).map((w) => w.text)).toEqual(['古', '，', '者']);
  });

  it('同一组数据按横排判：逗号被当噪点丢掉（方向判反就是静默丢字）', () => {
    expect(dropOrphanPunctuation(column).map((w) => w.text)).toEqual(['古', '者']);
  });

  it('竖排的噪点仍会丢：不在任何列上的低置信标点', () => {
    const withNoise: OcrWord[] = [
      ...column,
      { text: '·', x0: 500, y0: 700, x1: 506, y1: 706, conf: 30 },
    ];
    expect(dropOrphanPunctuation(withNoise, { vertical: true }).map((w) => w.text)).toEqual(['古', '，', '者']);
  });

  it('整页组装时按词框几何自己判方向：竖排页的标点不会被删', () => {
    const line = (words: { text: string; conf: number }[], x: number): RawBlock => ({
      paragraphs: [
        {
          lines: [
            {
              words: words.map((w, i) => ({
                text: w.text,
                confidence: w.conf,
                bbox: { x0: x, y0: 40 + i * 20, x1: x + 20, y1: 60 + i * 20 },
              })),
            },
          ],
        },
      ],
    });
    // 两列竖排词（各 5 项），右列中间那个逗号置信度只有 40
    const blocks: RawBlock[] = [
      line([{ text: '古', conf: 90 }, { text: '，', conf: 40 }, { text: '庖', conf: 90 }, { text: '犧', conf: 90 }, { text: '氏', conf: 90 }], 300),
      line([{ text: '之', conf: 90 }, { text: '王', conf: 90 }, { text: '天', conf: 90 }, { text: '下', conf: 90 }, { text: '也', conf: 90 }], 260),
    ];
    const page = buildOcrPage({
      blocks,
      toPage: (x, y) => ({ x, y }),
      page: 1,
      width: 600,
      height: 800,
      lang: 'chi_sim+chi_sim_vert',
      psm: 5,
      elapsed: 0,
      confidence: 0,
    });
    // 不传 vertical：由 detectVertical 按这批词的几何判成竖排，逗号因此留下
    expect(page.items.map((it) => it.str)).toContain('，');
    expect(pageTextOf(page, { vertical: true })).toBe('古，庖犧氏\n之王天下也');
  });
});

describe('整页文本按方向还原（P1-8）', () => {
  it('聚列：右起，列内自上而下', () => {
    const cols = groupWordColumns(vWords());
    expect(cols).toHaveLength(2);
    expect(cols[0]!.map((w) => w.text).join('')).toBe('古者庖犧氏');
    expect(cols[1]!.map((w) => w.text).join('')).toBe('之王天下也');
  });

  it('竖排按列成行，横排按视觉行成行', () => {
    const page = asPage(vWords());
    expect(pageTextOf(page, { vertical: true })).toBe('古者庖犧氏\n之王天下也');
    // 同一页按横排还原 → 每行只有两个字（同一 y 带上的两列各一字，左起）
    expect(pageTextOf(page)).toBe('之古\n王者\n天庖\n下犧\n也氏');
  });
});

describe('整页校对回写按方向（P1-6）', () => {
  it('一字未改保存：词项、几何、列数全部原样', () => {
    const page = asPage(vWords());
    const next = reflowPageText(page, pageTextOf(page, { vertical: true }), { vertical: true });
    expect(next.words).toEqual(page.words);
    expect(groupWordColumns(next.words)).toHaveLength(2);
  });

  it('改一个字保存：仍是两列，字不越出原列，项数不变', () => {
    const page = asPage(vWords());
    const next = reflowPageText(page, '古者包犧氏\n之王天下也', { vertical: true });
    const cols = groupWordColumns(next.words);
    expect(cols).toHaveLength(2);
    expect(next.words).toHaveLength(10);
    expect(cols[0]!.map((w) => w.text).join('')).toBe('古者包犧氏');
    // 右列的字全部落在原列的 x 区间里（300–320），不会横跨整页
    expect(cols[0]!.every((w) => w.x0 === 300 && w.x1 === 320)).toBe(true);
    expect(cols[1]!.every((w) => w.x0 === 260 && w.x1 === 280)).toBe(true);
    // 沿列向下排：字框高度均分列高
    const ys = cols[0]!.map((w) => w.y0);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
  });

  it('段数与列数对不上：拒绝回写并说明原因', () => {
    const page = asPage(vWords());
    expect(() => reflowPageText(page, '古者庖犧氏之王天下也', { vertical: true })).toThrow(ReflowRefusedError);
    expect(() => reflowPageText(page, '古者庖犧氏之王天下也', { vertical: true })).toThrow(/2 列.*1 段/);
  });

  it('横排一字未改：也不重排（补字补丁靠几何认位，没改的行不该动）', () => {
    const words: OcrWord[] = [
      { text: '古', x0: 0, y0: 0, x1: 20, y1: 20, conf: 90 },
      { text: '者', x0: 20, y0: 0, x1: 40, y1: 20, conf: 90 },
      { text: '庖', x0: 0, y0: 30, x1: 20, y1: 50, conf: 90 },
      { text: '犧', x0: 20, y0: 30, x1: 40, y1: 50, conf: 90 },
    ];
    const page = asPage(words);
    const next = reflowPageText(page, pageTextOf(page));
    expect(next.words).toEqual(page.words);
  });
});
