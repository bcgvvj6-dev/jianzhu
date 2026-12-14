import { describe, expect, it } from 'vitest';
import {
  anchorBounds,
  anchorPages,
  buildPageTextIndex,
  charIndexAt,
  columnRangeAt,
  contiguousRangeOf,
  contextAround,
  findInPageItems,
  findInText,
  makePdfAnchor,
  normalizeText,
  parseAnchor,
  parseDictAnchor,
  parseLinkAnchor,
  quoteDrift,
  rangeBetween,
  readableSlice,
  rectsForRange,
  rectsOnPage,
  rowRangeAt,
  stepIndex,
  wordRangeAt,
  relocatePdfAnchor,
  scopeOfAnchor,
  serializeAnchor,
  tuplesToRects,
  type PdfTextAnchor,
} from './anchor';
import type { TextItemLike } from './selection';

const PAGE_TEXT = '道可道非常道名可名非常名无名天地之始有名万物之母';

/** 竖排页文本项：每字一项，字宽 14、行高 16，从右往左排 */
function verticalItems(text: string, right: number, top = 100): TextItemLike[] {
  return [...text].map((ch, i) => ({
    str: ch,
    x0: right - 14,
    y0: top + i * 16,
    x1: right,
    y1: top + i * 16 + 14,
  }));
}

/** 横排页文本项：整行一项 */
function rowItems(lines: string[], top = 100): TextItemLike[] {
  return lines.map((line, i) => ({
    str: line,
    x0: 72,
    y0: top + i * 20,
    x1: 72 + line.length * 10,
    y1: top + i * 20 + 14,
  }));
}

describe('makePdfAnchor', () => {
  it('依据页全文算出 prefix 与 suffix', () => {
    const start = 6;
    const anchor = makePdfAnchor({
      page: 3,
      rects: [{ x0: 100, y0: 50, x1: 114, y1: 64 }],
      text: '名可名',
      pageText: PAGE_TEXT,
      range: { start, end: start + 3 },
    });
    expect(anchor).not.toBeNull();
    expect(anchor!.prefix).toBe('道可道非常道');
    expect(anchor!.suffix).toBe('非常名无名天地之始有名万物之母');
    expect(anchor!.page).toBe(3);
  });

  it('未给 range 时按 text 首次出现位置取上下文', () => {
    const anchor = makePdfAnchor({ page: 1, rects: [{ x0: 0, y0: 0, x1: 10, y1: 10 }], text: '天地', pageText: PAGE_TEXT });
    expect(anchor!.prefix).toBe('道可道非常道名可名非常名无名');
  });

  it('空文本或空矩形返回 null', () => {
    expect(makePdfAnchor({ page: 1, rects: [], text: '甲' })).toBeNull();
    expect(makePdfAnchor({ page: 1, rects: [{ x0: 0, y0: 0, x1: 5, y1: 5 }], text: '   ' })).toBeNull();
  });

  it('矩形归一化并保留两位小数，退化矩形被丢弃', () => {
    const anchor = makePdfAnchor({
      page: 1,
      rects: [
        { x0: 10.456, y0: 20.444, x1: 5, y1: 15 },
        { x0: 30, y0: 30, x1: 30, y1: 40 },
      ],
      text: '甲',
    });
    expect(anchor!.rects).toEqual([[5, 15, 10.46, 20.44]]);
  });

  it('页号至少为 1', () => {
    const anchor = makePdfAnchor({ page: 0, rects: [{ x0: 0, y0: 0, x1: 5, y1: 5 }], text: '甲' });
    expect(anchor!.page).toBe(1);
  });
});

describe('序列化与解析', () => {
  const anchor = makePdfAnchor({
    page: 2,
    rects: [{ x0: 1, y0: 2, x1: 3, y1: 4 }],
    text: '名可名',
    pageText: PAGE_TEXT,
    range: { start: 6, end: 9 },
  })!;

  it('serialize → parse 往返一致', () => {
    const back = parseAnchor(serializeAnchor(anchor));
    expect(back).toEqual(anchor);
  });

  it('损坏的 JSON 返回 null 而不抛错', () => {
    expect(parseAnchor('{oops')).toBeNull();
    expect(parseAnchor('')).toBeNull();
    expect(parseAnchor(null)).toBeNull();
  });

  it('未知 kind 或多余字段返回 null', () => {
    expect(parseAnchor(JSON.stringify({ kind: 'nope' }))).toBeNull();
    expect(parseAnchor(JSON.stringify({ kind: 'book', extra: 1 }))).toBeNull();
    expect(parseAnchor(JSON.stringify({ kind: 'pdf', page: 1, rects: [[0, 0, 1]], prefix: '', suffix: '', text: '甲' }))).toBeNull();
  });

  it('页/节/书锚点可解析且 scope 正确', () => {
    expect(scopeOfAnchor(parseAnchor('{"kind":"page","page":5}')!)).toBe('page');
    expect(scopeOfAnchor(parseAnchor('{"kind":"section","tocIndex":2}')!)).toBe('section');
    expect(scopeOfAnchor(parseAnchor('{"kind":"book"}')!)).toBe('book');
    expect(scopeOfAnchor(anchor)).toBe('text');
    expect(scopeOfAnchor({ kind: 'cfi', cfi: 'epubcfi(/6/2)', prefix: '', suffix: '', text: '甲' })).toBe('text');
  });
});

describe('buildPageTextIndex', () => {
  it('横向长文本项按字宽均分矩形', () => {
    const index = buildPageTextIndex(rowItems(['天地']));
    expect(index.text).toBe('天地');
    expect(index.rects).toHaveLength(2);
    expect(index.rects[0]!.x1).toBeCloseTo(index.rects[1]!.x0, 5);
    expect(index.rects[0]!.y0).toBe(index.rects[1]!.y0);
  });

  it('竖向长文本项按字高均分矩形', () => {
    const index = buildPageTextIndex([{ str: '甲乙丙', x0: 700, y0: 100, x1: 714, y1: 148 }]);
    expect(index.text).toBe('甲乙丙');
    expect(index.rects[1]!.y0).toBeCloseTo(116, 5);
  });

  it('去掉空白后文本与矩形一一对应', () => {
    const index = buildPageTextIndex(rowItems(['甲  乙']));
    expect(index.text).toBe('甲乙');
    expect(index.rects).toHaveLength(2);
  });

  it('康熙部首与统一汉字归一：⽂ 能按「文」检索到（D-126）', () => {
    const index = buildPageTextIndex(rowItems(['⽂章']));
    expect(index.text).toBe('文章');
    const match = findInText(index, { text: '文章', prefix: '', suffix: '' });
    expect(match).not.toBeNull();
    expect(index.text.slice(match!.start, match!.end)).toBe('文章');
    expect(normalizeText('⽂')).toBe('文');
  });

  it('兼容字符展开后 text 与 rects 仍一一对应（㈱ → (株)）', () => {
    const index = buildPageTextIndex([{ str: '㈱', x0: 100, y0: 200, x1: 120, y1: 220 }]);
    expect(index.text).toBe('(株)');
    expect(index.rects).toHaveLength([...index.text].length);
    expect(index.breaks).toHaveLength(index.rects.length);
    // 三个字均分原字的框，首尾贴边
    expect(index.rects[0]!.x0).toBeCloseTo(100, 5);
    expect(index.rects[2]!.x1).toBeCloseTo(120, 5);
  });
});

describe('findInText', () => {
  const index = buildPageTextIndex(verticalItems(PAGE_TEXT, 700));

  it('中心文本命中且上下文对齐时满分', () => {
    const match = findInText(index, { text: '名可名', prefix: '道可道非常道', suffix: '非常名无名天' });
    expect(match).not.toBeNull();
    expect(match!.score).toBe(2);
    expect(index.text.slice(match!.start, match!.end)).toBe('名可名');
  });

  it('上下文不符时仍能命中但分数较低', () => {
    const match = findInText(index, { text: '天地', prefix: '×××', suffix: '×××' });
    expect(match).not.toBeNull();
    expect(match!.score).toBe(0);
  });

  it('整段文本不存在时返回 null（不做首字猜测）', () => {
    expect(findInText(index, { text: '无名天×', prefix: '', suffix: '' })).toBeNull();
  });

  it('上下文为空时只记 1 分（无法判定位置质量）', () => {
    const match = findInText(index, { text: '名可名', prefix: '', suffix: '' });
    expect(match!.score).toBe(1);
  });

  it('normalizeText 抹平空白与全角空格差异', () => {
    const shifted = buildPageTextIndex(rowItems(['名 可　名']));
    const match = findInText(shifted, { text: '名可名', prefix: '', suffix: '' });
    expect(match).not.toBeNull();
    expect(normalizeText('甲 　乙')).toBe('甲乙');
  });
});

describe('relocatePdfAnchor', () => {
  it('本页可定位时返回 exact 与矩形', () => {
    const page1 = { page: 1, items: verticalItems(PAGE_TEXT, 700) };
    const anchor = parseAnchor(
      serializeAnchor(
        makePdfAnchor({
          page: 1,
          rects: [{ x0: 686, y0: 132, x1: 700, y1: 146 }],
          text: '名可名',
          pageText: PAGE_TEXT,
          range: { start: 6, end: 9 },
        })!,
      ),
    ) as PdfTextAnchor;
    const result = relocatePdfAnchor(anchor, [page1]);
    expect(result.status).toBe('exact');
    if (result.status !== 'lost') {
      expect(result.page).toBe(1);
      expect(result.rects[0]!.y0).toBeCloseTo(196, 0);
    }
  });

  it('文本移到其他页后仍能定位（跨页搜索）', () => {
    const anchor: PdfTextAnchor = { kind: 'pdf', page: 1, rects: [[0, 0, 10, 10]], prefix: '道可道非常', suffix: '非常名无名天', text: '名可名' };
    const result = relocatePdfAnchor(anchor, [
      { page: 1, items: rowItems(['无关内容']) },
      { page: 2, items: verticalItems(PAGE_TEXT, 700) },
    ]);
    expect(result.status).not.toBe('lost');
    if (result.status !== 'lost') expect(result.page).toBe(2);
  });

  it('上下文缺失时记 fuzzy', () => {
    const anchor: PdfTextAnchor = { kind: 'pdf', page: 1, rects: [[0, 0, 10, 10]], prefix: '', suffix: '', text: '天地之始' };
    const result = relocatePdfAnchor(anchor, [{ page: 1, items: verticalItems(PAGE_TEXT, 700) }]);
    expect(result.status).toBe('fuzzy');
  });

  it('文本不存在时返回 lost', () => {
    const anchor: PdfTextAnchor = { kind: 'pdf', page: 1, rects: [[0, 0, 10, 10]], prefix: '', suffix: '', text: '不存在的字串' };
    expect(relocatePdfAnchor(anchor, [{ page: 1, items: rowItems(['天地玄黄']) }])).toEqual({ status: 'lost' });
  });

  it('页码相同者优先检查', () => {
    const anchor: PdfTextAnchor = { kind: 'pdf', page: 2, rects: [[0, 0, 10, 10]], prefix: '', suffix: '', text: '天地' };
    const result = relocatePdfAnchor(anchor, [
      { page: 1, items: rowItems(['天地玄黄']) },
      { page: 2, items: rowItems(['天地玄黄']) },
    ]);
    if (result.status !== 'lost') expect(result.page).toBe(2);
  });
});

describe('rectsForRange / anchorBounds', () => {
  it('同一行相邻字符合并为一个矩形', () => {
    const index = buildPageTextIndex(rowItems(['天地玄黄']));
    const rects = rectsForRange(index, 1, 3);
    expect(rects).toHaveLength(1);
    expect(rects[0]!.x0).toBeCloseTo(72 + 10, 5);
  });

  it('跨行选区产生多个矩形', () => {
    const index = buildPageTextIndex(rowItems(['天地', '玄黄']));
    expect(rectsForRange(index, 0, 4)).toHaveLength(2);
  });

  it('anchorBounds 返回包围盒', () => {
    const anchor = makePdfAnchor({
      page: 1,
      rects: [
        { x0: 10, y0: 20, x1: 20, y1: 30 },
        { x0: 5, y0: 40, x1: 15, y1: 60 },
      ],
      text: '甲',
    })!;
    expect(anchorBounds(anchor)).toEqual({ x0: 5, y0: 20, x1: 20, y1: 60 });
    expect(tuplesToRects(anchor.rects)).toHaveLength(2);
  });

  it('contextAround 截断到文档边界', () => {
    expect(contextAround('甲乙', 0, 1)).toEqual({ prefix: '', suffix: '乙' });
    expect(contextAround('甲乙', 0, 1, 99)).toEqual({ prefix: '', suffix: '乙' });
  });
});

describe('词典锚点（链接目标）', () => {
  it('序列化后可解析出词条 id', () => {
    const json = serializeAnchor({ kind: 'dict', entryId: 'entry-1' });
    expect(parseDictAnchor(json)).toEqual({ kind: 'dict', entryId: 'entry-1' });
    expect(parseAnchor(json)).toBeNull();
    expect(parseLinkAnchor(json)).toEqual({ kind: 'dict', entryId: 'entry-1' });
  });

  it('缺字段、空 id 或多字段一律判非法', () => {
    expect(parseDictAnchor('{"kind":"dict"}')).toBeNull();
    expect(parseDictAnchor('{"kind":"dict","entryId":""}')).toBeNull();
    expect(parseDictAnchor('{"kind":"dict","entryId":"e","x":1}')).toBeNull();
    expect(parseDictAnchor('{oops')).toBeNull();
    expect(parseDictAnchor(null)).toBeNull();
  });

  it('正文锚点仍按原路径解析', () => {
    expect(parseLinkAnchor('{"kind":"book"}')).toEqual({ kind: 'book' });
    expect(parseLinkAnchor('{"kind":"nope"}')).toBeNull();
  });
});

describe('跨页锚点（B-009）', () => {
  const spans = [
    { page: 5, rects: [{ x0: 10, y0: 20, x1: 30, y1: 34 }] },
    { page: 6, rects: [{ x0: 12, y0: 20, x1: 40, y1: 34 }] },
  ];

  it('多页时写入 pages，起始页取第一段', () => {
    const anchor = makePdfAnchor({ page: 5, rects: spans[0]!.rects, text: '跨页的一句', spans });
    expect(anchor!.page).toBe(5);
    expect(anchor!.pages).toHaveLength(2);
    expect(anchor!.rects).toEqual([[10, 20, 30, 34]]);
  });

  it('单页不写 pages，旧形状不变', () => {
    const anchor = makePdfAnchor({ page: 5, rects: spans[0]!.rects, text: '一句' });
    expect(anchor!.pages).toBeUndefined();
    expect((parseAnchor(serializeAnchor(anchor!)) as PdfTextAnchor).pages).toBeUndefined();
  });

  it('序列化后往返一致，rectsOnPage 按页取', () => {
    const anchor = makePdfAnchor({ page: 5, rects: spans[0]!.rects, text: '跨页', spans })!;
    const parsed = parseAnchor(serializeAnchor(anchor))!;
    expect(parsed.kind).toBe('pdf');
    expect(rectsOnPage(parsed as PdfTextAnchor, 6)).toEqual([{ x0: 12, y0: 20, x1: 40, y1: 34 }]);
    expect(rectsOnPage(parsed as PdfTextAnchor, 7)).toEqual([]);
    expect(anchorPages(parsed as PdfTextAnchor)).toEqual([5, 6]);
  });

  it('pages 里有一段损坏则整条判非法', () => {
    const bad = JSON.stringify({ kind: 'pdf', page: 5, rects: [[1, 1, 2, 2]], prefix: '', suffix: '', text: 'x',
      pages: [{ page: 5, rects: [[1, 1, 2, 2]] }, { page: 0, rects: [[1, 1, 2, 2]] }] });
    expect(parseAnchor(bad)).toBeNull();
  });

  it('空页段被丢弃；全空则返回 null', () => {
    const anchor = makePdfAnchor({
      page: 5,
      rects: spans[0]!.rects,
      text: 'x',
      spans: [{ page: 5, rects: spans[0]!.rects }, { page: 6, rects: [] }],
    });
    expect(anchor!.pages).toBeUndefined();
    expect(makePdfAnchor({ page: 5, rects: [], text: 'x', spans: [{ page: 5, rects: [] }] })).toBeNull();
  });
});

describe('点选与键盘（B-013）', () => {
  const index = buildPageTextIndex(rowItems(['训诂之学', 'second line']));

  it('charIndexAt 命中矩形内取该字，落在空隙取最近字', () => {
    expect(index.text.slice(0, 4)).toBe('训诂之学');
    expect(charIndexAt(index, 73, 105)).toBe(0);
    expect(charIndexAt(index, 70, 60)).toBe(0);
  });

  it('双击汉字只取连续汉字', () => {
    const range = wordRangeAt(index, 72 + 10 * 1 + 5, 105)!;
    expect(index.text.slice(range.start, range.end)).toBe('训诂之学');
    const single = wordRangeAt(index, 72 + 10 * 4 + 5, 105);
    expect(single).not.toBeNull();
  });

  it('双击西文取整词', () => {
    const at = index.text.indexOf('second');
    const rect = index.rects[at]!;
    const range = wordRangeAt(index, (rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2)!;
    expect(index.text.slice(range.start, range.end)).toBe('second');
  });

  it('三击选整行，不跨到下一行', () => {
    const range = rowRangeAt(index, 76, 105)!;
    expect(index.text.slice(range.start, range.end)).toBe('训诂之学');
  });

  it('rangeBetween 按阅读顺序给区间，stepIndex 夹住边界', () => {
    expect(rangeBetween(5, 2)).toEqual({ start: 2, end: 6 });
    expect(rangeBetween(2, 5)).toEqual({ start: 2, end: 6 });
    expect(stepIndex(index, 0, -1)).toBe(0);
    expect(stepIndex(index, index.text.length - 1, 1)).toBe(index.text.length - 1);
  });
});

describe('contiguousRangeOf：逐行拼接的选区怎么变回连续区间（D-118 / B-095）', () => {
  // 三行英文，每行都是「Line NN + 一句话」；模拟用户从第二行中间拖到第三行中间：
  // 逐行拼接的文本会跳过行首「Line 02 The」等字，页面里根本搜不到
  const items: TextItemLike[] = [
    { str: 'Line 01', x0: 0, y0: 0, x1: 40, y1: 10 },
    { str: 'alpha beta', x0: 44, y0: 0, x1: 110, y1: 10 },
    { str: 'Line 02', x0: 0, y0: 14, x1: 40, y1: 24 },
    { str: 'gamma delta', x0: 44, y0: 14, x1: 122, y1: 24 },
    { str: 'Line 03', x0: 0, y0: 28, x1: 40, y1: 38 },
    { str: 'epsilon zeta', x0: 44, y0: 28, x1: 134, y1: 38 },
  ];
  const index = buildPageTextIndex(items);

  it('区间首尾落在选中带的第一个字与最后一个字上', () => {
    const range = contiguousRangeOf(index, [
      { x0: 60, y0: 14, x1: 122, y1: 24 },
      { x0: 60, y0: 28, x1: 100, y1: 38 },
    ]);
    expect(range).not.toBeNull();
    expect(index.text.slice(range!.start, range!.end)).toBe('mmadeltaLine03epsilon');
  });

  it('切出来的文本必然能被 findInText 搜到（旧实现逐行拼接搜不到）', () => {
    const bands = [
      { x0: 60, y0: 14, x1: 122, y1: 24 },
      { x0: 60, y0: 28, x1: 100, y1: 38 },
    ];
    const range = contiguousRangeOf(index, bands)!;
    const text = index.text.slice(range.start, range.end);
    expect(findInText(index, { text, prefix: '', suffix: '' })).not.toBeNull();
  });

  it('带外没有任何命中时返回 null，调用方可以回退', () => {
    expect(contiguousRangeOf(index, [{ x0: 900, y0: 900, x1: 920, y1: 920 }])).toBeNull();
    expect(contiguousRangeOf(index, [])).toBeNull();
  });
});

describe('readableSlice：被抹掉的空白要补回来（D-118）', () => {
  const items: TextItemLike[] = [
    { str: 'The quick fox', x0: 0, y0: 0, x1: 100, y1: 10 },
    { str: 'Line 02 here', x0: 0, y0: 14, x1: 100, y1: 24 },
  ];
  const index = buildPageTextIndex(items);

  it('按词边界插回空格，卡片里读得出来', () => {
    expect(readableSlice(index, 0, index.text.length)).toBe('The quick fox Line 02 here');
  });

  it('截取中间一段也只补一次空格，不重复、不留尾空格', () => {
    expect(readableSlice(index, 3, 8)).toBe('quick');
  });

  it('越界区间自动夹回，不抛异常', () => {
    expect(readableSlice(index, -5, index.text.length + 50)).toBe('The quick fox Line 02 here');
    expect(readableSlice(index, 10, 10)).toBe('');
  });
});

describe('竖排列选择（P2-3）', () => {
  // 竖排页：两列，每列三个字，列内自上而下；内容流先给左列、再给右列（与阅读顺序相反）
  const cell = (ch: string, x0: number, y0: number) => ({ str: ch, x0, y0, x1: x0 + 20, y1: y0 + 20 });
  const items = [
    cell('甲', 100, 0),
    cell('乙', 100, 20),
    cell('丙', 100, 40),
    cell('丁', 60, 0),
    cell('戊', 60, 20),
    cell('己', 60, 40),
  ];
  // 方向显式给：这一页只有 6 项，几何判定（要 ≥8 项、每列 ≥4 项）会保守判横排
  const index = buildPageTextIndex(items, { vertical: true });

  it('同一列的字被选中，另一列不进来', () => {
    const range = columnRangeAt(index, 110, 10)!;
    // 每字一个文本项，所以 text 里是连续的「甲乙丙」；引文层会按 breaks 补空格
    expect(index.text.slice(range.start, range.end)).toBe('甲乙丙');
  });

  it('换到另一列也只看那一列', () => {
    const range = columnRangeAt(index, 70, 30)!;
    expect(index.text.slice(range.start, range.end)).toBe('丁戊己');
  });

  it('与 rowRangeAt 的区别就在这里：按「同一列」判，不按 y 判', () => {
    const row = rowRangeAt(index, 110, 10)!;
    const column = columnRangeAt(index, 110, 10)!;
    // 按行判：甲 的下一个下标是 乙（y 不重叠），于是这个「行」只有一个字
    expect(index.text.slice(row.start, row.end)).toBe('甲');
    // 按列判：整列三个字，且全落在同一列的 x 区间里
    expect(index.text.slice(column.start, column.end)).toBe('甲乙丙');
    const xs = index.rects.slice(column.start, column.end).map((r) => r.x0);
    expect(new Set(xs).size).toBe(1);
  });

  it('索引按阅读顺序排（右起、列内自上而下），传入顺序反了也照样选中整列', () => {
    expect(index.text).toBe('甲乙丙丁戊己');
  });

  it('内容流交错（甲、丁、乙、戊）时，排序后仍是整列', () => {
    const interleaved = buildPageTextIndex(
      [cell('甲', 100, 0), cell('丁', 60, 0), cell('乙', 100, 20), cell('戊', 60, 20)],
      { vertical: true },
    );
    const range = columnRangeAt(interleaved, 110, 10)!;
    expect(interleaved.text.slice(range.start, range.end)).toBe('甲乙');
  });

  it('显式保留传入顺序时，列内交错退化成只选相邻同列，不会选错整页', () => {
    const interleaved = buildPageTextIndex(
      [cell('甲', 100, 0), cell('丁', 60, 0), cell('乙', 100, 20), cell('戊', 60, 20)],
      { vertical: true, order: 'source' },
    );
    const range = columnRangeAt(interleaved, 110, 10)!;
    expect(interleaved.text.slice(range.start, range.end)).toBe('甲');
  });
});

describe('索引排序与旧锚点兜底（P2-5）', () => {
  /** 横排三行，但传入顺序是「末行、首页、中间行」——内容流乱序的典型样子 */
  const rows = [
    { str: '丙行', x0: 0, y0: 40, x1: 40, y1: 54 },
    { str: '甲行', x0: 0, y0: 0, x1: 40, y1: 14 },
    { str: '乙行', x0: 0, y0: 20, x1: 40, y1: 34 },
  ];

  it('默认按阅读顺序排：自上而下', () => {
    expect(buildPageTextIndex(rows).text).toBe('甲行乙行丙行');
  });

  it('order: source 原样保留传入顺序', () => {
    expect(buildPageTextIndex(rows, { order: 'source' }).text).toBe('丙行甲行乙行');
  });

  it('findInPageItems：阅读顺序里搜得到的锚点直接命中', () => {
    const found = findInPageItems(rows, { text: '乙行', prefix: '甲行', suffix: '丙行' });
    expect(found).not.toBeNull();
    expect(found!.index.text).toBe('甲行乙行丙行');
    expect(found!.match.score).toBe(2);
  });

  it('findInPageItems：旧锚点按传入顺序切的切片，阅读顺序里不连续也能兜回来', () => {
    // 旧锚点存的是「传入顺序」里的连续一段：丙行 + 甲行
    const found = findInPageItems(rows, { text: '丙行甲行', prefix: '', suffix: '' });
    expect(found).not.toBeNull();
    expect(found!.index.text).toBe('丙行甲行乙行');
  });

  it('两种顺序都搜不到时返回 null', () => {
    expect(findInPageItems(rows, { text: '丁行', prefix: '', suffix: '' })).toBeNull();
  });
});

describe('引文漂移（P2-4）', () => {
  it('切片与引文一致时为 0', () => {
    expect(quoteDrift('古者庖犧氏', '古者庖犧氏')).toBe(0);
  });

  it('切片把相邻列的字包进来时大于 0，且随多出的字数变大', () => {
    const small = quoteDrift('古者庖犧氏之王', '古者庖犧氏');
    const big = quoteDrift('古者庖犧氏之王天下也', '古者庖犧氏');
    expect(small).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(small);
    expect(big).toBeGreaterThan(0.5);
  });

  it('归一化后比较：空白与全角差异不算漂移', () => {
    expect(quoteDrift('古者 庖犧氏', '古者庖犧氏')).toBe(0);
  });

  it('引文为空时给 1（无从比较），两边都空给 0', () => {
    expect(quoteDrift('古者', '')).toBe(1);
    expect(quoteDrift('', '')).toBe(0);
  });
});
