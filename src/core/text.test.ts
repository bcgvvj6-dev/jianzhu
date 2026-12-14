import { describe, expect, it } from 'vitest';
import {
  charBoundaries,
  charWidthEm,
  cleanText,
  countNoise,
  countPua,
  isIdeograph,
  isPuaChar,
  needsSpaceBetween,
  stripGlyphs,
} from './text';

describe('字形噪声清洗', () => {
  it('剔除私用区字符（Word 导出的假换行符，PDF 里是豆腐块）', () => {
    expect(stripGlyphs('封面\uE5CE')).toBe('封面');
    expect(stripGlyphs('目\uE5CF录')).toBe('目录');
    expect(stripGlyphs('\uE5D2\uE5CE')).toBe('');
  });

  it('keepPua 保留私用区：文字层要留住字库映射过来的生僻字（D-126）', () => {
    expect(stripGlyphs('封面\uE5CE', { keepPua: true })).toBe('封面\uE5CE');
    // 控制符 / 零宽仍照旧剔除
    expect(stripGlyphs('甲\u0000\uE5CE\u200B乙', { keepPua: true })).toBe('甲\uE5CE乙');
    expect(isPuaChar('\uE5CE')).toBe(true);
    expect(isPuaChar('汉')).toBe(false);
    expect(countPua('封面\uE5CE\uE5CF')).toBe(2);
    expect(countPua('封面')).toBe(0);
  });

  it('剔除替换符、控制符、零宽与方向标记、行间注记', () => {
    expect(stripGlyphs('甲\uFFFD乙\u0000丙')).toBe('甲乙丙');
    expect(stripGlyphs('a\u200Bb\uFEFFc')).toBe('abc');
    expect(stripGlyphs('一\uFFF9二\uFFFA')).toBe('一二');
  });

  it('保留正常标点、全角空格与西文', () => {
    expect(stripGlyphs('他说：「好。」\u3000A1')).toBe('他说：「好。」\u3000A1');
  });

  it('countNoise 数出噪声字符个数', () => {
    expect(countNoise('封面\uE5CE')).toBe(1);
    expect(countNoise('封面')).toBe(0);
  });
});

describe('康熙部首与 Ext-B（P1-2 / D-126）', () => {
  it('康熙部首算汉字：字距空格要合回去', () => {
    expect(isIdeograph('⽂')).toBe(true);
    expect(isIdeograph('⼗')).toBe(true);
    expect(charWidthEm('⽂')).toBe(1);
    expect(cleanText('⽂ 字')).toBe('⽂字');
  });

  it('Ext-B 是 1em，不是 0.5em', () => {
    // 𠀀 = U+20000，代理对；charWidthEm 要按码点判
    expect(charWidthEm('𠀀')).toBe(1);
    expect(charWidthEm('a')).toBe(0.56);
  });

  it('Ext-B 参与宽度分配时总宽仍等于给定宽度', () => {
    const b = charBoundaries('a𠀀', 100);
    expect(b[0]).toBe(0);
    expect(b[b.length - 1]).toBeCloseTo(100, 4);
    for (let i = 1; i < b.length; i++) expect(b[i]!).toBeGreaterThanOrEqual(b[i - 1]!);
  });
});

describe('cleanText', () => {
  it('汉字之间被拆出的空格合回去（Word 分散对齐的副作用）', () => {
    expect(cleanText('学 科 门 类')).toBe('学科门类');
    expect(cleanText('第 一 节 研 究 缘 起')).toBe('第一节研究缘起');
  });

  it('西文单词之间的空格保留，汉字与西文之间的空格保留一个', () => {
    expect(cleanText('hello   world')).toBe('hello world');
    expect(cleanText('第 3 章')).toBe('第 3 章');
  });

  it('全角西文的词间空格要留着——那是词，不是字距', () => {
    expect(cleanText('ｉｔ ｉｓ ａ ｂｏｏｋ')).toBe('ｉｔ ｉｓ ａ ｂｏｏｋ');
  });

  it('先剔噪声再折叠空白', () => {
    expect(cleanText('封面\uE5CE 目\uE5CF录')).toBe('封面目录');
  });

  it('去首尾空白，空串仍为空串', () => {
    expect(cleanText('  甲乙  ')).toBe('甲乙');
    expect(cleanText('')).toBe('');
  });
});

describe('字种宽度', () => {
  it('汉字 1em、字母 0.56em、窄标点更窄', () => {
    expect(charWidthEm('汉')).toBe(1);
    expect(charWidthEm('a')).toBe(0.56);
    expect(charWidthEm(',')).toBe(0.3);
    expect(isIdeograph('，')).toBe(false);
    expect(isIdeograph('汉')).toBe(true);
  });

  it('charBoundaries 按字种分配宽度，中英混排不再等分', () => {
    // 'a中' 宽度 100：a 占 0.56/(0.56+1)，中占其余
    const b = charBoundaries('a中', 100);
    expect(b[0]).toBe(0);
    expect(b[1]).toBeCloseTo((0.56 / 1.56) * 100, 4);
    expect(b[2]).toBeCloseTo(100, 4);
  });

  it('单字与空串的边界退化安全', () => {
    expect(charBoundaries('甲', 12)).toEqual([0, 12]);
    expect(charBoundaries('', 12)).toEqual([0]);
  });
});

describe('needsSpaceBetween', () => {
  it('只有西文/数字相邻才补空格', () => {
    expect(needsSpaceBetween('word', 'next')).toBe(true);
    expect(needsSpaceBetween('道可', '道也')).toBe(false);
    expect(needsSpaceBetween('第', '3')).toBe(false);
    expect(needsSpaceBetween('word ', 'next')).toBe(false);
  });
});
