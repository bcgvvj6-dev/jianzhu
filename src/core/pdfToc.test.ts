import { describe, expect, it } from 'vitest';
import {
  flatTocToPdfToc,
  normalizePdfToc,
  parsePdfToc,
  pdfTocToFlat,
  sectionAtPage,
  serializePdfToc,
  type PdfTocItem,
} from './pdfToc';

describe('parsePdfToc', () => {
  it('解析合法目录并保留顺序', () => {
    const json = serializePdfToc([
      { title: '卷一', page: 1, level: 1 },
      { title: '正名篇', page: 12, level: 2 },
    ]);
    expect(parsePdfToc(json)).toEqual([
      { title: '卷一', page: 1, level: 1 },
      { title: '正名篇', page: 12, level: 2 },
    ]);
  });

  it('非法 JSON / 非数组返回空，不抛错', () => {
    expect(parsePdfToc('{oops')).toEqual([]);
    expect(parsePdfToc('null')).toEqual([]);
    expect(parsePdfToc('{"title":"x"}')).toEqual([]);
    expect(parsePdfToc(null)).toEqual([]);
  });

  it('跳过 DOCX 目录条目（带 anchorId），避免标题当页码', () => {
    const docxJson = JSON.stringify([{ index: 0, title: '绪论', level: 1, anchorId: 'h-1' }]);
    expect(parsePdfToc(docxJson)).toEqual([]);
  });

  it('坏项逐条丢弃，好项保留', () => {
    const json = JSON.stringify([
      { title: '好', page: 3, level: 1 },
      { title: '页码非法', page: 'x', level: 1 },
      { title: '页码为零', page: 0, level: 1 },
      { page: 5, level: 1 },
      null,
      '字符串',
    ]);
    expect(parsePdfToc(json)).toEqual([{ title: '好', page: 3, level: 1 }]);
  });

  it('层级缺失或越界都夹到 1–3', () => {
    const json = JSON.stringify([
      { title: 'a', page: 1 },
      { title: 'b', page: 2, level: 9 },
      { title: 'c', page: 3, level: -4 },
    ]);
    expect(parsePdfToc(json).map((i) => i.level)).toEqual([1, 3, 1]);
  });
});

describe('normalizePdfToc', () => {
  it('页码夹到 1..pageCount，空标题用页码代称', () => {
    const out = normalizePdfToc(
      [
        { title: '  ', page: 0, level: 1 },
        { title: '尾部', page: 999, level: 2 },
        { title: '正常', page: 3.6, level: 2 },
      ],
      10,
    );
    expect(out).toEqual([
      { title: '第 1 页', page: 1, level: 1 },
      { title: '尾部', page: 10, level: 2 },
      { title: '正常', page: 4, level: 2 },
    ]);
  });

  it('pageCount 为 0（未知）时也给出合法页码', () => {
    expect(normalizePdfToc([{ title: 'x', page: 5, level: 1 }], 0)).toEqual([{ title: 'x', page: 1, level: 1 }]);
  });

  it('标题两端空白被去掉', () => {
    expect(normalizePdfToc([{ title: '  卷一  ', page: 1, level: 1 }], 5)[0]!.title).toBe('卷一');
  });
});

describe('与扁平目录互转', () => {
  const items: PdfTocItem[] = [
    { title: '卷一', page: 1, level: 1 },
    { title: '正名', page: 12, level: 2 },
  ];

  it('depth = level - 1，index 按顺序重排', () => {
    expect(pdfTocToFlat(items)).toEqual([
      { index: 0, title: '卷一', page: 1, depth: 0 },
      { index: 1, title: '正名', page: 12, depth: 1 },
    ]);
  });

  it('从内嵌书签转回来层级不丢', () => {
    expect(flatTocToPdfToc(pdfTocToFlat(items))).toEqual(items);
  });

  it('超过 3 级的书签被压到 3 级', () => {
    const deep = pdfTocToFlat([{ title: 'a', page: 1, level: 1 }]).map((i) => ({ ...i, depth: 5 }));
    expect(flatTocToPdfToc(deep)[0]!.level).toBe(3);
  });
});

describe('sectionAtPage', () => {
  const items: PdfTocItem[] = [
    { title: '卷一', page: 1, level: 1 },
    { title: '卷二', page: 10, level: 1 },
    { title: '卷三', page: 20, level: 1 },
  ];

  it('取不大于当前页的最后一节', () => {
    expect(sectionAtPage(items, 10)?.title).toBe('卷二');
    expect(sectionAtPage(items, 15)?.title).toBe('卷二');
    expect(sectionAtPage(items, 99)?.title).toBe('卷三');
  });

  it('第一项目录之前返回 null', () => {
    expect(sectionAtPage([{ ...items[0]!, page: 5 }], 2)).toBeNull();
    expect(sectionAtPage([], 1)).toBeNull();
  });
});
