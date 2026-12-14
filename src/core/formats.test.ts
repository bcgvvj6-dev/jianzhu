import { describe, expect, it } from 'vitest';
import { convertHint, detectFormat, isReadable, READABLE_FORMATS } from './formats';

describe('detectFormat', () => {
  it('认得出直接支持的两种', () => {
    expect(detectFormat('书.pdf')).toBe('pdf');
    expect(detectFormat('书.PDF')).toBe('pdf');
    expect(detectFormat('书.docx')).toBe('docx');
  });

  it('认得出常见的待转换格式', () => {
    expect(detectFormat('a.epub')).toBe('epub');
    expect(detectFormat('a.mobi')).toBe('mobi');
    expect(detectFormat('a.azw')).toBe('mobi');
    expect(detectFormat('a.azw3')).toBe('azw3');
    expect(detectFormat('a.fb2')).toBe('fb2');
    expect(detectFormat('a.djv')).toBe('djvu');
    expect(detectFormat('a.cbz')).toBe('cbz');
    expect(detectFormat('a.cbr')).toBe('cbz');
    expect(detectFormat('a.txt')).toBe('txt');
  });

  it('没有扩展名、或多点文件名取最后一段', () => {
    expect(detectFormat('无扩展名')).toBe('other');
    expect(detectFormat('')).toBe('other');
    expect(detectFormat('西方美学史 (朱光潜).pdf')).toBe('pdf');
    expect(detectFormat('v1.2.epub')).toBe('epub');
  });

  it('isReadable 只对 pdf / docx 为真', () => {
    expect(READABLE_FORMATS).toEqual(['pdf', 'docx']);
    expect(isReadable('a.pdf')).toBe(true);
    expect(isReadable('a.docx')).toBe(true);
    expect(isReadable('a.epub')).toBe(false);
    expect(isReadable('a.doc')).toBe(false);
  });
});

describe('convertHint', () => {
  it('支持的格式不给指引', () => {
    expect(convertHint('a.pdf')).toBeNull();
    expect(convertHint('a.docx')).toBeNull();
  });

  it('EPUB 系给 Calibre 与可复制的命令', () => {
    const hint = convertHint('书.epub');
    expect(hint).not.toBeNull();
    expect(hint!.tool).toBe('Calibre');
    expect(hint!.reason).toContain('EPUB');
    expect(hint!.command).toContain('ebook-convert');
    expect(hint!.steps.length).toBeGreaterThanOrEqual(2);
  });

  it('每种待转格式都给出工具与步骤，命令允许为空但理由不能空', () => {
    for (const name of ['a.epub', 'a.mobi', 'a.azw3', 'a.fb2', 'a.txt', 'a.djvu', 'a.cbz', 'a.doc', 'weird']) {
      const hint = convertHint(name);
      expect(hint, name).not.toBeNull();
      expect(hint!.reason.length, name).toBeGreaterThan(6);
      expect(hint!.tool.length, name).toBeGreaterThan(1);
      expect(hint!.steps.length, name).toBeGreaterThanOrEqual(2);
    }
  });

  it('MOBI 的理由里写的是 MOBI 而不是 EPUB', () => {
    expect(convertHint('a.mobi')!.reason).toContain('MOBI');
  });

  it('认不出的格式给通用说明（无命令）', () => {
    const hint = convertHint('a.doc')!;
    expect(hint.command).toBe('');
    expect(hint.steps.join('')).toContain('PDF');
  });
});
