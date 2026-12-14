import { describe, expect, it } from 'vitest';
import {
  annotateDocxHtml,
  composeToc,
  detectHeadingsByPattern,
  headingSources,
  parseToc,
  relocateCfiAnchor,
  serializeToc,
  stripHtml,
  tocEntryAt,
  tocIndexAt,
} from './docx';

const HTML = [
  '<h1>卷一 释诂</h1>',
  '<p>第一段正文，用来测试段落识别。</p>',
  '<h2 id="custom">第二节</h2>',
  '<p>第二段。</p>',
  '<h3>细目</h3>',
].join('');

describe('annotateDocxHtml', () => {
  it('按文档顺序给标题与段落补稳定 id', () => {
    const { html, blocks } = annotateDocxHtml(HTML);
    expect(html).toContain('<h1 id="h-1">卷一 释诂</h1>');
    expect(html).toContain('<p id="p-1">第一段正文，用来测试段落识别。</p>');
    expect(html).toContain('<h2 id="custom">第二节</h2>');
    expect(blocks.map((b) => b.anchorId)).toEqual(['h-1', 'p-1', 'custom', 'p-2', 'h-2']);
    expect(blocks.map((b) => b.headingLevel)).toEqual([1, null, 2, null, 3]);
  });

  it('幂等：重复处理不会重复加 id', () => {
    const once = annotateDocxHtml(HTML).html;
    const twice = annotateDocxHtml(once).html;
    expect(twice).toBe(once);
  });

  it('去掉正文里的标签只留文本', () => {
    const { blocks } = annotateDocxHtml('<p>甲<strong>乙</strong>丙</p>');
    expect(blocks[0]?.text).toBe('甲乙丙');
  });

  it('文本为空或没有块时返回空列表', () => {
    expect(annotateDocxHtml('').blocks).toEqual([]);
    expect(annotateDocxHtml('<div>无段落</div>').blocks).toEqual([]);
  });
});

describe('stripHtml', () => {
  it('解实体并折叠空白', () => {
    expect(stripHtml('  <em>甲</em>&amp;乙&nbsp;&#39;丙&#x4E01; ')).toBe("甲&乙 '丙丁");
  });
});

describe('detectHeadingsByPattern', () => {
  const blocks = annotateDocxHtml(
    [
      '<p>第一篇 绪论</p>',
      '<p>这一段是正文，长度超过阈值也不该被当成标题，因为它是句子。</p>',
      '<p>第二篇 训诂</p>',
      '<h1>已存在的标题</h1>',
    ].join(''),
  ).blocks;

  it('命中「第X篇」并跳过标题块与长句', () => {
    const found = detectHeadingsByPattern(blocks, '^第[一二三四五六七八九十百]+[卷篇章节回]');
    expect(found.map((f) => f.title)).toEqual(['第一篇 绪论', '第二篇 训诂']);
    expect(found.every((f) => f.level === 1)).toBe(true);
  });

  it('非法正则返回空数组而不是抛错', () => {
    expect(detectHeadingsByPattern(blocks, '[')).toEqual([]);
  });

  it('空 pattern 返回空数组', () => {
    expect(detectHeadingsByPattern(blocks, '   ')).toEqual([]);
  });
});

describe('composeToc', () => {
  it('按 order 排序、去重锚点、重排 index', () => {
    const { blocks } = annotateDocxHtml(HTML);
    const sources = [
      ...headingSources(blocks),
      { title: '卷一 释诂', level: 1, anchorId: 'h-1', order: 0 },
    ];
    const toc = composeToc(sources);
    expect(toc.map((e) => e.title)).toEqual(['卷一 释诂', '第二节', '细目']);
    expect(toc.map((e) => e.index)).toEqual([0, 1, 2]);
    expect(toc[1]?.level).toBe(2);
  });

  it('丢掉空标题', () => {
    expect(composeToc([{ title: '  ', level: 1, anchorId: 'h-1', order: 0 }])).toEqual([]);
  });
});

describe('serializeToc / parseToc', () => {
  it('往返一致', () => {
    const toc = [{ index: 0, title: '甲', level: 1, anchorId: 'h-1' }];
    expect(parseToc(serializeToc(toc))).toEqual(toc);
  });

  it('损坏的 JSON 与非法项逐条丢弃', () => {
    expect(parseToc('{oops')).toEqual([]);
    expect(parseToc('null')).toEqual([]);
    const parsed = parseToc(
      JSON.stringify([
        { title: '好', anchorId: 'h-1', level: 2 },
        { title: '', anchorId: 'h-2' },
        { title: '缺锚点' },
        'not-an-object',
      ]),
    );
    expect(parsed).toEqual([{ index: 0, title: '好', level: 2, anchorId: 'h-1' }]);
  });

  it('层级越界被夹到 1–6', () => {
    const parsed = parseToc(JSON.stringify([{ title: '甲', anchorId: 'h-1', level: 99 }]));
    expect(parsed[0]?.level).toBe(6);
  });
});

describe('tocEntryAt / tocIndexAt', () => {
  const toc = [
    { index: 0, title: '甲', level: 1, anchorId: 'h-1' },
    { index: 1, title: '乙', level: 2, anchorId: 'h-2' },
  ];

  it('按序号取项，越界返回 null', () => {
    expect(tocEntryAt(toc, 1)?.title).toBe('乙');
    expect(tocEntryAt(toc, 5)).toBeNull();
    expect(tocEntryAt(toc, -1)).toBeNull();
  });

  it('按锚点反查序号', () => {
    expect(tocIndexAt(toc, 'h-2')).toBe(1);
    expect(tocIndexAt(toc, 'nope')).toBeNull();
    expect(tocIndexAt(toc, null)).toBeNull();
  });
});

describe('relocateCfiAnchor', () => {
  const sections = [
    { index: 0, text: '第一段开头。训诂者，通古今之异言。后面还有很多字。' },
    { index: 1, text: '第二段。' },
  ];

  it('文本命中且上下文齐全 → exact', () => {
    const result = relocateCfiAnchor(
      { text: '通古今之异言', prefix: '训诂者，', suffix: '。后面' },
      sections,
    );
    expect(result.status).toBe('exact');
    if (result.status === 'lost') return;
    expect(result.index).toBe(0);
    expect(result.start).toBe('第一段开头。训诂者，'.length);
    expect(result.end).toBe(result.start + '通古今之异言'.length);
  });

  it('上下文不符但文本命中 → fuzzy', () => {
    const result = relocateCfiAnchor({ text: '通古今之异言', prefix: '错误前缀', suffix: '' }, sections);
    expect(result.status).toBe('fuzzy');
  });

  it('空白差异不影响命中（跨行断字也能对上）', () => {
    const result = relocateCfiAnchor(
      { text: '通古今\n之异言', prefix: '', suffix: '' },
      sections,
    );
    expect(result.status).toBe('fuzzy');
  });

  it('全无命中 → lost', () => {
    expect(relocateCfiAnchor({ text: '不存在的句子', prefix: '', suffix: '' }, sections)).toEqual({ status: 'lost' });
    expect(relocateCfiAnchor({ text: '', prefix: '', suffix: '' }, sections)).toEqual({ status: 'lost' });
    expect(relocateCfiAnchor({ text: '第二段', prefix: '', suffix: '' }, [])).toEqual({ status: 'lost' });
  });
});
