import { describe, expect, it } from 'vitest';
import {
  annotationWhere,
  annotationsToMarkdown,
  exportFileName,
  formatStamp,
  toExportAnnotation,
  transcriptToTxt,
  type ExportAnnotation,
} from './export';
import type { Annotation } from './annotations';

function annotation(patch: Partial<Annotation> = {}): Annotation {
  return {
    id: 'a1',
    docId: 'd1',
    category: 'explain',
    scope: 'text',
    anchorJson: '{"kind":"pdf","page":12}',
    quoteText: '子曰學而時習之',
    noteMd: '学而，习也。',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function item(patch: Partial<ExportAnnotation> = {}): ExportAnnotation {
  return {
    category: 'explain',
    scope: 'text',
    where: '第 1 页',
    order: 1,
    quote: '',
    note: '',
    links: [],
    createdAt: 1,
    ...patch,
  };
}

describe('锚点 → 位置', () => {
  it('pdf 锚点取页号，页序就是排序键', () => {
    expect(annotationWhere('{"kind":"pdf","page":12,"rects":[]}')).toEqual({ where: '第 12 页', order: 12 });
  });

  it('page / section / book 三种范围锚点', () => {
    expect(annotationWhere('{"kind":"page","page":3}')).toEqual({ where: '第 3 页', order: 3 });
    expect(annotationWhere('{"kind":"section","tocIndex":2}')).toEqual({ where: '第 3 节', order: 3 });
    expect(annotationWhere('{"kind":"book"}')).toEqual({ where: '全书', order: 0 });
  });

  it('cfi 锚点没有页码，排在正文末尾', () => {
    const result = annotationWhere('{"kind":"cfi","cfi":"/6/2!"}');
    expect(result.where).toBe('正文');
    expect(result.order).toBeGreaterThan(1000);
  });

  it('坏 JSON 不抛异常，落到「位置未知」', () => {
    expect(annotationWhere('not json').where).toBe('位置未知');
    expect(annotationWhere('{"kind":"page"}').where).toBe('某页');
  });
});

describe('批注 → Markdown', () => {
  it('按类别分节、按页序排列，带引文与笔记', () => {
    const md = annotationsToMarkdown(
      { title: '論語', author: '孔子' },
      [
        item({ category: 'derive', where: '第 2 页', order: 2, quote: '溫故', note: '知新' }),
        item({ category: 'explain', where: '第 9 页', order: 9, quote: '學而', note: '習也' }),
        item({ category: 'explain', where: '第 3 页', order: 3, quote: '三省', note: '吾身' }),
      ],
      new Date(2026, 11, 7, 19, 40),
    );

    expect(md).toContain('# 論語');
    expect(md).toContain('- 作者：孔子');
    expect(md).toContain('- 导出时间：2026-12-07 19:40');
    expect(md).toContain('- 批注：3 条');
    // 解释在前、衍生在后
    expect(md.indexOf('## 解释（2）')).toBeLessThan(md.indexOf('## 衍生（1）'));
    // 同类内按页序：第 3 页在第 9 页之前
    expect(md.indexOf('### 第 3 页')).toBeLessThan(md.indexOf('### 第 9 页'));
    expect(md).toContain('> 三省');
    expect(md).toContain('吾身');
  });

  it('多行引文逐行加引用号，空行留成 >', () => {
    const md = annotationsToMarkdown({ title: 'T' }, [item({ quote: '甲\n\n乙' })]);
    expect(md).toContain('> 甲\n>\n> 乙');
  });

  it('链接导出成人话，不导出锚点 JSON', () => {
    const md = annotationsToMarkdown(
      { title: 'T' },
      [item({ note: '見', links: [{ label: '說文', target: '《說文解字》第 3 页' }] })],
    );
    expect(md).toContain('- 链接：說文 → 《說文解字》第 3 页');
    expect(md).not.toContain('target_anchor_json');
  });

  it('既无引文也无笔记的批注被跳过', () => {
    const md = annotationsToMarkdown({ title: 'T' }, [item({ quote: '', note: '' }), item({ note: '有内容' })]);
    expect(md).toContain('- 批注：1 条');
  });

  it('没有批注时给一句说明，而不是空文件', () => {
    const md = annotationsToMarkdown({ title: 'T' }, []);
    expect(md).toContain('还没有批注');
  });
});

describe('录文 → TXT', () => {
  it('按页分段、跳过空页', () => {
    const txt = transcriptToTxt(
      { title: '論語' },
      [
        { page: 2, text: '第二页正文' },
        { page: 1, text: '第一页正文' },
        { page: 3, text: '   ' },
      ],
      new Date(2026, 11, 7, 19, 40),
    );
    expect(txt.indexOf('第 1 页')).toBeLessThan(txt.indexOf('第 2 页'));
    expect(txt).not.toContain('第 3 页');
    expect(txt).toContain('第一页正文');
  });

  it('文件头写明录文的边界（含补字、不含手绘），不假装是原书全文', () => {
    const txt = transcriptToTxt({ title: 'T' }, [{ page: 1, text: '甲' }]);
    expect(txt).toContain('含手工补字');
    expect(txt).toContain('不含手绘与图片批注');
  });

  it('一页都没有时给说明', () => {
    expect(transcriptToTxt({ title: 'T' }, [])).toContain('还没有可导出的录文');
  });
});

describe('文件名与时间', () => {
  it('去掉非法字符，压掉空白', () => {
    expect(exportFileName('論語/學而:第一  篇', 'md')).toBe('論語_學而_第一 篇.md');
  });

  it('空标题有兜底，超长截断', () => {
    expect(exportFileName('', 'txt')).toBe('未命名.txt');
    expect(exportFileName('书'.repeat(200), '.md')).toHaveLength(83);
  });

  it('时间戳补零', () => {
    expect(formatStamp(new Date(2026, 0, 5, 7, 3))).toBe('2026-01-05 07:03');
  });
});

describe('toExportAnnotation', () => {
  it('把批注与链接合成导出行', () => {
    const row = toExportAnnotation(annotation({ quoteText: ' 子曰 ', noteMd: ' 注 ' }), [
      { label: '子曰', target: '词典：子' },
    ]);
    expect(row.where).toBe('第 12 页');
    expect(row.order).toBe(12);
    expect(row.quote).toBe('子曰');
    expect(row.note).toBe('注');
    expect(row.links).toEqual([{ label: '子曰', target: '词典：子' }]);
  });
});
