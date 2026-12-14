import { describe, expect, it } from 'vitest';
import { parseNoteMarkdown, plainText } from './markdown';

describe('parseNoteMarkdown', () => {
  it('解析粗体与斜体', () => {
    const [block] = parseNoteMarkdown('此字**当读去声**，非*平声*也');
    expect(block).toEqual({
      type: 'paragraph',
      spans: [
        { text: '此字' },
        { text: '当读去声', bold: true },
        { text: '，非' },
        { text: '平声', italic: true },
        { text: '也' },
      ],
    });
  });

  it('解析安全链接，危险协议降级为纯文本', () => {
    const [safe] = parseNoteMarkdown('见[正名篇](https://example.com/x)');
    expect(safe!.spans[1]).toEqual({ text: '正名篇', href: 'https://example.com/x' });
    const [unsafe] = parseNoteMarkdown('见[正名篇](javascript:alert(1))');
    expect(unsafe!.spans[1]).toEqual({ text: '正名篇' });
  });

  it('引用块与段落分开，空行只分块不产空块', () => {
    const blocks = parseNoteMarkdown('第一段\n\n> 引《说文》\n> 第二行\n\n第三段');
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'quote', 'paragraph']);
    expect(blocks[1]!.spans.map((s) => s.text).join('')).toBe('引《说文》\n第二行');
  });

  it('相邻同类行合并为同一块', () => {
    const blocks = parseNoteMarkdown('甲\n乙\n丙');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.spans[0]!.text).toBe('甲\n乙\n丙');
  });

  it('空输入返回空数组', () => {
    expect(parseNoteMarkdown('')).toEqual([]);
    expect(parseNoteMarkdown('\n\n  \n')).toEqual([]);
  });

  it('未闭合标记按纯文本处理，不吞字', () => {
    const [block] = parseNoteMarkdown('**未闭合的粗体');
    expect(block!.spans.map((s) => s.text).join('')).toBe('**未闭合的粗体');
  });
});

describe('plainText', () => {
  it('去掉标记并压缩空白', () => {
    expect(plainText('此字**当读**去声\n\n> 又见《说文》')).toBe('此字当读去声 又见《说文》');
  });

  it('超长时截断并加省略号', () => {
    const text = plainText('甲'.repeat(200), 10);
    expect(text).toBe(`${'甲'.repeat(10)}…`);
  });
});
