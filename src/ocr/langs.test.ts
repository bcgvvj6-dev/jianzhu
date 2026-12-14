import { describe, expect, it } from 'vitest';
import {
  OCR_ORIENTATIONS,
  horizontalLang,
  isOcrOrientation,
  isTraditional,
  isVerticalChoice,
  verticalLang,
} from './langs';

describe('OCR 方向取值', () => {
  it('只有五个合法值', () => {
    expect(OCR_ORIENTATIONS).toEqual(['auto', 'horizontal', 'vertical', 'horizontal-tra', 'vertical-tra']);
    for (const value of OCR_ORIENTATIONS) expect(isOcrOrientation(value)).toBe(true);
    for (const bad of ['', 'tra', 'vertical_tra', 'AUTO', null, undefined, 3]) {
      expect(isOcrOrientation(bad)).toBe(false);
    }
  });

  it('繁体只认两个 -tra 值', () => {
    expect(isTraditional('horizontal-tra')).toBe(true);
    expect(isTraditional('vertical-tra')).toBe(true);
    for (const other of ['auto', 'horizontal', 'vertical'] as const) expect(isTraditional(other)).toBe(false);
  });

  it('指认竖排只认两个竖排值，auto 不在内', () => {
    expect(isVerticalChoice('vertical')).toBe(true);
    expect(isVerticalChoice('vertical-tra')).toBe(true);
    for (const other of ['auto', 'horizontal', 'horizontal-tra'] as const) expect(isVerticalChoice(other)).toBe(false);
  });
});

describe('OCR 模型映射', () => {
  it('简体横排与 auto 都用 chi_sim', () => {
    expect(horizontalLang('auto')).toBe('chi_sim');
    expect(horizontalLang('horizontal')).toBe('chi_sim');
    expect(horizontalLang('vertical')).toBe('chi_sim');
  });

  it('繁体横排用 chi_tra（不再混进简体模型）', () => {
    expect(horizontalLang('horizontal-tra')).toBe('chi_tra');
    expect(horizontalLang('vertical-tra')).toBe('chi_tra');
  });

  it('竖排组合横排模型兜底拉丁字母与数字', () => {
    expect(verticalLang('auto')).toBe('chi_sim+chi_sim_vert');
    expect(verticalLang('vertical')).toBe('chi_sim+chi_sim_vert');
    expect(verticalLang('vertical-tra')).toBe('chi_tra+chi_tra_vert');
    expect(verticalLang('horizontal-tra')).toBe('chi_tra+chi_tra_vert');
  });
});
