import { describe, expect, it } from 'vitest';
import {
  entriesToCsv,
  entriesToJson,
  entryKey,
  exportFileName,
  formatOfFileName,
  mergeEntries,
  parseEntriesCsv,
  parseEntriesJson,
} from './dictIo';
import type { DictEntry } from './dictionary';

function entry(patch: Partial<DictEntry> = {}): DictEntry {
  return {
    id: patch.id ?? 'e1',
    kind: patch.kind ?? 'char',
    term: patch.term ?? '训',
    pinyin: patch.pinyin ?? 'xun',
    noteMd: patch.noteMd ?? '训，说教也。',
    example: patch.example ?? '',
    patternType: patch.patternType ?? null,
    createdAt: patch.createdAt ?? 1000,
    updatedAt: patch.updatedAt ?? 1000,
  };
}

const opts = () => {
  let n = 0;
  return { now: 2000, makeId: () => `new-${(n += 1)}` };
};

describe('entriesToJson / parseEntriesJson', () => {
  it('导出再导入能原样还原（换新 id）', () => {
    const list = [entry(), entry({ id: 'e2', kind: 'word', term: '训诂', patternType: null })];
    const back = parseEntriesJson(entriesToJson(list), opts());
    expect(back.invalid).toBe(0);
    expect(back.entries).toHaveLength(2);
    expect(back.entries[0]).toMatchObject({ kind: 'char', term: '训', pinyin: 'xun' });
    expect(back.entries[0]!.id).not.toBe('e1');
  });

  it('也接受裸数组', () => {
    const back = parseEntriesJson(JSON.stringify([entry()]), opts());
    expect(back.entries).toHaveLength(1);
  });

  it('坏 JSON 记一条 invalid，不抛错', () => {
    expect(parseEntriesJson('{ not json', opts())).toEqual({ entries: [], invalid: 1 });
  });

  it('缺少 kind 的条目被丢掉', () => {
    const back = parseEntriesJson(JSON.stringify([{ id: 'x', term: '甲' }]), opts());
    expect(back.entries).toHaveLength(0);
    expect(back.invalid).toBe(1);
  });
});

describe('entriesToCsv / parseEntriesCsv', () => {
  it('往返保持三类字段', () => {
    const list = [
      entry(),
      entry({ id: 'e2', kind: 'word', term: '君 子', noteMd: '含,逗号与"引号"' }),
      entry({ id: 'e3', kind: 'pattern', term: '……者……也', patternType: 'judge', pinyin: '' }),
    ];
    const back = parseEntriesCsv(entriesToCsv(list), opts());
    expect(back.invalid).toBe(0);
    expect(back.entries.map((e) => e.term)).toEqual(['训', '君 子', '……者……也']);
    expect(back.entries[1]!.noteMd).toBe('含,逗号与"引号"');
    expect(back.entries[2]!.patternType).toBe('judge');
  });

  it('释义里的换行能带过去', () => {
    const list = [entry({ noteMd: '第一行\n第二行' })];
    const back = parseEntriesCsv(entriesToCsv(list), opts());
    expect(back.entries[0]!.noteMd).toBe('第一行\n第二行');
  });

  it('带 BOM 的表头不干扰第一行', () => {
    const csv = '\ufeffkind,term,pinyin,noteMd,example,patternType\r\nchar,仁,ren,爱人,,';
    const back = parseEntriesCsv(csv, opts());
    expect(back.entries).toHaveLength(1);
    expect(back.entries[0]!.term).toBe('仁');
  });

  it('字多于一个、词只有一个字算坏行', () => {
    const csv = 'kind,term,noteMd\nchar,甲乙,误\nword,仁,误\n';
    const back = parseEntriesCsv(csv, opts());
    expect(back.entries).toHaveLength(0);
    expect(back.invalid).toBe(2);
  });

  it('种类写错整行丢弃', () => {
    const back = parseEntriesCsv('kind,term\nphrase,甲乙', opts());
    expect(back.entries).toHaveLength(0);
    expect(back.invalid).toBe(1);
  });

  it('句式缺类型按「其他」收下，不算坏行', () => {
    const back = parseEntriesCsv('kind,term,patternType\npattern,…也,,', opts());
    expect(back.entries[0]!.patternType).toBe('other');
  });

  it('空文件不报错', () => {
    expect(parseEntriesCsv('', opts())).toEqual({ entries: [], invalid: 0 });
  });
});

describe('mergeEntries', () => {
  it('同种类同内容跳过，批内重复也只留一条', () => {
    const existing = [entry({ term: '训' })];
    const incoming = [entry({ id: 'a', term: '训' }), entry({ id: 'b', term: '仁' }), entry({ id: 'c', term: '仁' })];
    const result = mergeEntries(existing, incoming);
    expect(result.added.map((e) => e.term)).toEqual(['仁']);
    expect(result.duplicates).toBe(2);
  });

  it('「字」与「词」同名不算重复', () => {
    const result = mergeEntries([entry({ kind: 'char', term: '仁' })], [entry({ kind: 'word', term: '仁' })]);
    expect(result.added).toHaveLength(1);
    expect(result.duplicates).toBe(0);
  });

  it('错误摘要最多保留五条', () => {
    const result = mergeEntries([], [], ['1', '2', '3', '4', '5', '6'], 6);
    expect(result.errors).toHaveLength(5);
    expect(result.invalid).toBe(6);
  });
});

describe('文件名与格式', () => {
  it('按扩展名判断格式', () => {
    expect(formatOfFileName('词典.csv')).toBe('csv');
    expect(formatOfFileName('词典.CSV')).toBe('csv');
    expect(formatOfFileName('词典.json')).toBe('json');
    expect(formatOfFileName('词典')).toBe('json');
  });

  it('导出名带日期', () => {
    expect(exportFileName('json', new Date(2026, 1, 3))).toBe('词典-20260203.json');
  });

  it('判重键把种类与内容分开', () => {
    expect(entryKey({ kind: 'char', term: '仁' })).not.toBe(entryKey({ kind: 'word', term: '仁' }));
  });
});
