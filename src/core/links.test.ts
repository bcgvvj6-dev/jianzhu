import { describe, expect, it } from 'vitest';
import {
  anchorPage,
  cfiOf,
  describeLinkTarget,
  dictEntryIdOf,
  groupLinksByAnnotation,
  isTextTarget,
  linkIsOrphan,
  normalizeLabel,
  resolveNoteLabel,
  sectionIndexOf,
  splitBlocksByLabels,
  splitTextByLabels,
  validateLinkDraft,
  type AnnotationLink,
  type LinkContext,
  type LinkDraftInput,
} from './links';
import { serializeAnchor } from './anchor';

const docs = new Set(['doc-a', 'doc-b']);
const dictIds = new Set(['entry-1']);
const NO_DICT = new Set<string>();

function context(patch: Partial<LinkContext> = {}): LinkContext {
  return { noteMd: '此可与正名篇互见', existingDocIds: docs, existingDictIds: dictIds, ...patch };
}

function draft(patch: Partial<LinkDraftInput> = {}): LinkDraftInput {
  return {
    annotationId: 'ann-1',
    label: '正名篇',
    targetKind: 'doc',
    targetDocId: 'doc-b',
    targetAnchorJson: serializeAnchor({ kind: 'section', tocIndex: 2 }),
    ...patch,
  };
}

function dictDraft(patch: Partial<LinkDraftInput> = {}): LinkDraftInput {
  return draft({
    targetDocId: '',
    targetKind: 'dict',
    targetAnchorJson: serializeAnchor({ kind: 'dict', entryId: 'entry-1' }),
    ...patch,
  });
}

describe('normalizeLabel', () => {
  it('去首尾空白但不折叠中间空白（否则无法在笔记里原样命中）', () => {
    expect(normalizeLabel('  正名 篇  ')).toBe('正名 篇');
  });

  it('去掉零宽字符', () => {
    expect(normalizeLabel('正\u200b名篇')).toBe('正名篇');
  });

  it('截断到 60 字', () => {
    expect(normalizeLabel('字'.repeat(80))).toHaveLength(60);
  });
});

describe('splitTextByLabels', () => {
  const links = [
    { id: 'l1', label: '正名篇' },
    { id: 'l2', label: '见荀子' },
  ];

  it('无链接时原样返回一段', () => {
    expect(splitTextByLabels('见正名篇', [])).toEqual([{ text: '见正名篇', linkId: null }]);
  });

  it('切出链接段与普通段', () => {
    expect(splitTextByLabels('此可与正名篇互见', links)).toEqual([
      { text: '此可与', linkId: null },
      { text: '正名篇', linkId: 'l1' },
      { text: '互见', linkId: null },
    ]);
  });

  it('同一文字出现多次时都识别', () => {
    const parts = splitTextByLabels('正名篇又见正名篇', links);
    expect(parts.filter((p) => p.linkId === 'l1')).toHaveLength(2);
  });

  it('重叠命中只取先出现的一条', () => {
    const parts = splitTextByLabels('见荀子云', [
      { id: 'long', label: '见荀子云' },
      { id: 'short', label: '见荀子' },
    ]);
    expect(parts).toEqual([{ text: '见荀子云', linkId: 'long' }]);
  });

  it('空文本返回空数组', () => {
    expect(splitTextByLabels('', links)).toEqual([]);
  });

  it('拼接后与原文完全一致', () => {
    const text = '前 正名篇 中 见荀子 后';
    expect(splitTextByLabels(text, links).map((p) => p.text).join('')).toBe(text);
  });
});

describe('validateLinkDraft（文档目标）', () => {
  it('文字、文档、锚点都合格时通过', () => {
    expect(validateLinkDraft(draft(), context())).toEqual({ ok: true, reason: null });
  });

  it('链接文字为空 → 拒绝', () => {
    const result = validateLinkDraft(draft({ label: '   ' }), context());
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('选中');
  });

  it('笔记里没有这段文字 → 拒绝', () => {
    const result = validateLinkDraft(draft(), context({ noteMd: '别的内容' }));
    expect(result.ok).toBe(false);
  });

  it('目标文档不存在 → 拒绝', () => {
    const result = validateLinkDraft(draft({ targetDocId: 'ghost' }), context());
    expect(result.ok).toBe(false);
  });

  it('锚点非法 → 拒绝', () => {
    const result = validateLinkDraft(draft({ targetAnchorJson: '{"kind":"nope"}' }), context());
    expect(result.ok).toBe(false);
  });

  it('DOCX 的 cfi 锚点是合法目标（阶段 3 起）', () => {
    const result = validateLinkDraft(
      draft({
        targetAnchorJson: serializeAnchor({ kind: 'cfi', cfi: 'epubcfi(/6/2)', text: '甲', prefix: '', suffix: '' }),
      }),
      context(),
    );
    expect(result.ok).toBe(true);
  });
});

describe('validateLinkDraft（词典目标）', () => {
  it('词条存在则通过', () => {
    expect(validateLinkDraft(dictDraft(), context())).toEqual({ ok: true, reason: null });
  });

  it('词条不存在 → 拒绝', () => {
    const result = validateLinkDraft(dictDraft(), context({ existingDictIds: NO_DICT }));
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('词条');
  });

  it('词典目标不接受正文锚点', () => {
    const result = validateLinkDraft(
      dictDraft({ targetAnchorJson: serializeAnchor({ kind: 'page', page: 3 }) }),
      context(),
    );
    expect(result.ok).toBe(false);
  });
});

describe('linkIsOrphan / groupLinksByAnnotation', () => {
  const links: AnnotationLink[] = [
    { id: '1', annotationId: 'a', label: 'x', targetKind: 'doc', targetDocId: 'doc-a', targetAnchorJson: '{"kind":"book"}' },
    { id: '2', annotationId: 'a', label: 'y', targetKind: 'doc', targetDocId: 'doc-z', targetAnchorJson: '{"kind":"book"}' },
    { id: '3', annotationId: 'b', label: 'z', targetKind: 'doc', targetDocId: 'doc-b', targetAnchorJson: '{"kind":"book"}' },
    {
      id: '4',
      annotationId: 'b',
      label: '训',
      targetKind: 'dict',
      targetDocId: '',
      targetAnchorJson: serializeAnchor({ kind: 'dict', entryId: 'entry-1' }),
    },
    {
      id: '5',
      annotationId: 'b',
      label: '诂',
      targetKind: 'dict',
      targetDocId: '',
      targetAnchorJson: serializeAnchor({ kind: 'dict', entryId: 'entry-gone' }),
    },
  ];

  it('目标文档已删才算失效', () => {
    expect(linkIsOrphan(links[0]!, { docIds: docs, dictIds })).toBe(false);
    expect(linkIsOrphan(links[1]!, { docIds: docs, dictIds })).toBe(true);
  });

  it('词典链接只看词条是否还在，与文档无关', () => {
    expect(linkIsOrphan(links[3]!, { docIds: new Set(), dictIds })).toBe(false);
    expect(linkIsOrphan(links[4]!, { docIds: docs, dictIds })).toBe(true);
  });

  it('按批注分组', () => {
    const grouped = groupLinksByAnnotation(links);
    expect(grouped.get('a')).toHaveLength(2);
    expect(grouped.get('b')).toHaveLength(3);
  });
});

describe('dictEntryIdOf', () => {
  const dictLink: AnnotationLink = {
    id: 'd',
    annotationId: 'a',
    label: '训',
    targetKind: 'dict',
    targetDocId: '',
    targetAnchorJson: serializeAnchor({ kind: 'dict', entryId: 'entry-9' }),
  };

  it('只对词典链接给出词条 id', () => {
    expect(dictEntryIdOf(dictLink)).toBe('entry-9');
    expect(dictEntryIdOf({ ...dictLink, targetKind: 'doc', targetAnchorJson: '{"kind":"book"}' })).toBeNull();
  });

  it('锚点损坏返回 null（不抛错）', () => {
    expect(dictEntryIdOf({ ...dictLink, targetAnchorJson: '{oops' })).toBeNull();
  });
});

describe('anchorPage', () => {
  it('页锚点与文本锚点给页码', () => {
    expect(anchorPage(serializeAnchor({ kind: 'page', page: 12 }))).toBe(12);
    expect(
      anchorPage(serializeAnchor({ kind: 'pdf', page: 7, rects: [[1, 1, 2, 2]], prefix: '', suffix: '', text: '甲' })),
    ).toBe(7);
  });

  it('节/书/词典锚点不直接给页码', () => {
    expect(anchorPage(serializeAnchor({ kind: 'section', tocIndex: 0 }))).toBeNull();
    expect(anchorPage(serializeAnchor({ kind: 'book' }))).toBeNull();
    expect(anchorPage(serializeAnchor({ kind: 'dict', entryId: 'e' }))).toBeNull();
  });
});

describe('resolveNoteLabel（选区对齐笔记原文）', () => {
  it('原文里有就原样返回', () => {
    expect(resolveNoteLabel('此可与正名篇互见', '正名篇')).toBe('正名篇');
  });

  it('跨粗体：渲染态看到的是「训诂之学」，原文里带 ** 标记', () => {
    expect(resolveNoteLabel('训**诂**之学', '训诂之学')).toBe('训诂之学');
  });

  it('跨斜体与链接标记', () => {
    expect(resolveNoteLabel('见*说文*与[段注](https://x.cn)', '见说文与段注')).toBe('见说文与段注');
  });

  it('跨段落：渲染态块之间只有一个空白', () => {
    expect(resolveNoteLabel('第一段\n\n第二段', '第一段 第二段')).toBe('第一段 第二段');
  });

  it('引用块去掉行首 > 后仍能命中', () => {
    expect(resolveNoteLabel('> 说文解字注', '说文解字注')).toBe('说文解字注');
  });

  it('中文空白可有可无', () => {
    expect(resolveNoteLabel('训 诂之学', '训诂之学')).toBe('训诂之学');
  });

  it('选到零宽字符也能对齐', () => {
    expect(resolveNoteLabel('正名篇', '正\u200b名篇')).toBe('正名篇');
  });

  it('真的不在笔记里 → null', () => {
    expect(resolveNoteLabel('此可与正名篇互见', '荀子')).toBeNull();
  });

  it('空选区 → null', () => {
    expect(resolveNoteLabel('此可与正名篇互见', '   ')).toBeNull();
    expect(resolveNoteLabel('', '正名篇')).toBeNull();
  });

  it('校验改用显示态对齐：跨粗体选字不再报「找不到」', () => {
    const check = validateLinkDraft(draft({ label: '训诂之学' }), context({ noteMd: '训**诂**之学，不可废' }));
    expect(check).toEqual({ ok: true, reason: null });
  });
});

describe('splitBlocksByLabels（块级下划线，B-045）', () => {
  const links = [{ id: 'L1', label: '训诂之学' }];
  /** 把结果压成「块 → 片段」，方便断言 */
  const flat = (blocks: ReturnType<typeof splitBlocksByLabels>) =>
    blocks.map((segs) => segs.map((s) => [s.text, s.linkId] as const));

  it('单个 span 内的命中就是一段', () => {
    expect(flat(splitBlocksByLabels([[{ text: '训诂之学，不可废' }]], links))).toEqual([
      [['训诂之学', 'L1'], ['，不可废', null]],
    ]);
  });

  it('跨粗体：命中被切成两段，各自带着自己的 span 序号', () => {
    const segs = splitBlocksByLabels([[{ text: '训' }, { text: '诂之学' }]], links);
    expect(segs).toEqual([
      [
        { span: 0, text: '训', linkId: 'L1' },
        { span: 1, text: '诂之学', linkId: 'L1' },
      ],
    ]);
  });

  it('跨段落：命中跨两块，块间那个空格不落到正文里', () => {
    const segs = splitBlocksByLabels([[{ text: '此为训' }], [{ text: '诂之学的出处' }]], [
      { id: 'L1', label: '训 诂之学' },
    ]);
    expect(segs[0]).toEqual([{ span: 0, text: '此为', linkId: null }, { span: 0, text: '训', linkId: 'L1' }]);
    expect(segs[1]).toEqual([
      { span: 0, text: '诂之学', linkId: 'L1' },
      { span: 0, text: '的出处', linkId: null },
    ]);
  });

  it('没有链接时每块原样返回', () => {
    expect(flat(splitBlocksByLabels([[{ text: '甲' }, { text: '乙' }], [{ text: '丙' }]], []))).toEqual([
      [['甲', null], ['乙', null]],
      [['丙', null]],
    ]);
  });

  it('空笔记不抛错', () => {
    expect(splitBlocksByLabels([], links)).toEqual([]);
  });

  it('同一段落里两处命中各归各的链接', () => {
    const segs = splitBlocksByLabels([[{ text: '甲乙甲乙' }]], [
      { id: 'L1', label: '甲' },
      { id: 'L2', label: '乙' },
    ]);
    expect(segs[0]!.map((s) => s.linkId)).toEqual(['L1', 'L2', 'L1', 'L2']);
  });
});

describe('目标种类解析（B-018）', () => {
  it('文本级目标：pdf 与 cfi 都算', () => {
    expect(isTextTarget(serializeAnchor({ kind: 'pdf', page: 3, rects: [[0, 0, 1, 1]], prefix: '', suffix: '', text: '甲' }))).toBe(true);
    expect(isTextTarget(serializeAnchor({ kind: 'cfi', cfi: '/2/4', prefix: '', suffix: '', text: '甲' }))).toBe(true);
    expect(isTextTarget(serializeAnchor({ kind: 'page', page: 3 }))).toBe(false);
    expect(isTextTarget(serializeAnchor({ kind: 'section', tocIndex: 1 }))).toBe(false);
  });

  it('节级目标给出 tocIndex，其他给 null', () => {
    expect(sectionIndexOf(serializeAnchor({ kind: 'section', tocIndex: 4 }))).toBe(4);
    expect(sectionIndexOf(serializeAnchor({ kind: 'page', page: 4 }))).toBeNull();
  });

  it('CFI 只在 cfí 锚点上给出', () => {
    expect(cfiOf(serializeAnchor({ kind: 'cfi', cfi: '/2/4!/8', prefix: '', suffix: '', text: '甲' }))).toBe('/2/4!/8');
    expect(cfiOf(serializeAnchor({ kind: 'page', page: 2 }))).toBeNull();
  });

  it('describeLinkTarget 给人话', () => {
    expect(describeLinkTarget(serializeAnchor({ kind: 'page', page: 9 }))).toBe('第 9 页');
    expect(describeLinkTarget(serializeAnchor({ kind: 'section', tocIndex: 0 }))).toBe('某节');
    expect(describeLinkTarget(serializeAnchor({ kind: 'cfi', cfi: '/2', prefix: '', suffix: '', text: '甲' }))).toBe('正文一处');
    expect(describeLinkTarget(serializeAnchor({ kind: 'book' }))).toBe('全书');
  });

  it('坏锚点不抛错', () => {
    expect(describeLinkTarget('{oops')).toBe('未知位置');
    expect(isTextTarget('{oops')).toBe(false);
  });
});
