import { describe, expect, it } from 'vitest';
import {
  draftOf,
  emptyDraft,
  entryFromDraft,
  filterEntries,
  groupEntries,
  initialOf,
  initialOfChar,
  normalizePinyin,
  normalizeTerm,
  parseEntry,
  validateDraft,
  type DictEntry,
} from './dictionary';

let seq = 0;
function entry(patch: Partial<DictEntry> & Pick<DictEntry, 'kind' | 'term'>): DictEntry {
  seq += 1;
  return {
    id: `e${seq}`,
    kind: patch.kind,
    term: patch.term,
    pinyin: patch.pinyin ?? '',
    noteMd: patch.noteMd ?? '',
    example: patch.example ?? '',
    patternType: patch.patternType ?? null,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('normalize / validate', () => {
  it('内容去首尾空白，内部连续空白压成一个', () => {
    expect(normalizeTerm('  训 \u3000 诂  ')).toBe('训 诂');
    expect(normalizeTerm('')).toBe('');
  });

  it('拼音只留字母并去声调', () => {
    expect(normalizePinyin('Xùn')).toBe('xun');
    expect(normalizePinyin('xùn gǔ')).toBe('xungu');
    expect(normalizePinyin('123')).toBe('');
  });

  it('字只能一个字、词至少两个字、句式必须有类型', () => {
    expect(validateDraft({ ...emptyDraft('char'), term: '训诂' })).toContain('只能填一个字');
    expect(validateDraft({ ...emptyDraft('word'), term: '训' })).toContain('至少两个字');
    expect(validateDraft({ ...emptyDraft('pattern'), term: '……者……也', patternType: null })).toContain('句式类型');
    expect(validateDraft({ ...emptyDraft('char'), term: '训' })).toBeNull();
    expect(validateDraft({ ...emptyDraft('char'), term: '', pinyin: '' })).toContain('请填写内容');
  });

  it('拼音栏填了非字母要报错', () => {
    expect(validateDraft({ ...emptyDraft('word'), term: '训诂', pinyin: '123' })).toContain('拼音');
  });
});

describe('initialOfChar', () => {
  it('常用字按拼音首字母', () => {
    expect(initialOfChar('阿')).toBe('A');
    expect(initialOfChar('八')).toBe('B');
    expect(initialOfChar('中')).toBe('Z');
    expect(initialOfChar('一')).toBe('Y');
    expect(initialOfChar('者')).toBe('Z');
  });

  it('字母原样大写，非汉字与空串归 #', () => {
    expect(initialOfChar('b')).toBe('B');
    expect(initialOfChar('7')).toBe('#');
    expect(initialOfChar('')).toBe('#');
  });

  it('用户填了拼音就按拼音首字母，不再猜', () => {
    expect(initialOf({ term: '训诂', pinyin: 'xun' })).toBe('X');
    expect(initialOf({ term: '训诂', pinyin: '' })).toBe('X');
  });
});

describe('groupEntries', () => {
  const entries = [
    entry({ kind: 'char', term: '字' }),
    entry({ kind: 'char', term: '阿' }),
    entry({ kind: 'char', term: '八' }),
    entry({ kind: 'char', term: '123' }),
    entry({ kind: 'word', term: '训诂' }),
    entry({ kind: 'pattern', term: '……者……也', patternType: 'judge' }),
    entry({ kind: 'pattern', term: '不亦……乎', patternType: 'question' }),
    entry({ kind: 'pattern', term: '何以……为', patternType: 'fixed' }),
    entry({ kind: 'pattern', term: '无乃……乎', patternType: 'fixed' }),
  ];

  it('字按 A–Z 分组，# 组排最后', () => {
    const groups = groupEntries(entries, 'char');
    expect(groups.map((g) => g.key)).toEqual(['A', 'B', 'Z', '#']);
    expect(groups[3]!.entries.map((e) => e.term)).toEqual(['123']);
  });

  it('只返回当前类别的条目', () => {
    expect(groupEntries(entries, 'word').map((g) => g.entries.map((e) => e.term))).toEqual([['训诂']]);
  });

  it('句式按 判断 → 疑问 → 特殊固定 顺序分组', () => {
    const groups = groupEntries(entries, 'pattern');
    expect(groups.map((g) => g.key)).toEqual(['judge', 'question', 'fixed']);
    expect(groups[2]!.entries.map((e) => e.term)).toEqual(['何以……为', '无乃……乎']);
  });

  it('同组内按完整拼音排序（不是按笔画或编码）', () => {
    const list = [
      entry({ kind: 'word', term: '安', pinyin: 'an' }),
      entry({ kind: 'word', term: '阿', pinyin: 'a' }),
      entry({ kind: 'word', term: '哀', pinyin: 'ai' }),
    ];
    const groups = groupEntries(list, 'word');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.key).toBe('A');
    expect(groups[0]!.entries.map((e) => e.term)).toEqual(['阿', '哀', '安']);
  });

  it('自定义首字母解析器可覆盖默认行为', () => {
    const groups = groupEntries(entries, 'char', () => 'Q');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.key).toBe('Q');
    expect(groups[0]!.entries).toHaveLength(4);
  });
});

describe('filterEntries', () => {
  const list = [
    entry({ kind: 'char', term: '诂', noteMd: '以今言释古语', example: '《说文》' }),
    entry({ kind: 'word', term: '训诂', pinyin: 'xungu', noteMd: '解释古书文义' }),
  ];

  it('空关键词返回全部', () => {
    expect(filterEntries(list, '  ')).toHaveLength(2);
  });

  it('命中内容、拼音、释义与例句', () => {
    expect(filterEntries(list, '训诂').map((e) => e.term)).toEqual(['训诂']);
    expect(filterEntries(list, 'xun').map((e) => e.term)).toEqual(['训诂']);
    expect(filterEntries(list, '古语').map((e) => e.term)).toEqual(['诂']);
    expect(filterEntries(list, '说文').map((e) => e.term)).toEqual(['诂']);
  });

  it('忽略大小写', () => {
    expect(filterEntries(list, 'XUN')).toHaveLength(1);
  });
});

describe('parseEntry / entryFromDraft / draftOf', () => {
  it('畸形行返回 null，不抛错', () => {
    expect(parseEntry(null)).toBeNull();
    expect(parseEntry({ id: '', kind: 'char', term: '字' })).toBeNull();
    expect(parseEntry({ id: 'x', kind: 'oops', term: '字' })).toBeNull();
    expect(parseEntry({ id: 'x', kind: 'char', term: '   ' })).toBeNull();
  });

  it('缺字段的行补默认值', () => {
    const parsed = parseEntry({ id: 'x', kind: 'pattern', term: '……者……也', patternType: 'oops' });
    expect(parsed).toMatchObject({ id: 'x', kind: 'pattern', pinyin: '', noteMd: '', patternType: null });
  });

  it('草稿生成条目：句式不保留拼音，字词清掉非字母', () => {
    const now = 1000;
    const word = entryFromDraft({ ...emptyDraft('word'), term: ' 训诂 ', pinyin: 'Xùn Gǔ' }, { id: 'w1', now });
    expect(word).toMatchObject({ id: 'w1', term: '训诂', pinyin: 'xungu', createdAt: now, updatedAt: now });
    const pattern = entryFromDraft(
      { ...emptyDraft('pattern'), term: '……者……也', pinyin: 'abc', patternType: 'judge' },
      { id: 'p1', createdAt: 500, now },
    );
    expect(pattern).toMatchObject({ pinyin: '', patternType: 'judge', createdAt: 500, updatedAt: now });
  });

  it('草稿回填可往返', () => {
    const e = entry({ kind: 'word', term: '训诂', pinyin: 'xungu', noteMd: '释义', example: '例句' });
    expect(draftOf(e)).toEqual({
      kind: 'word',
      term: '训诂',
      pinyin: 'xungu',
      noteMd: '释义',
      example: '例句',
      patternType: null,
    });
  });
});
