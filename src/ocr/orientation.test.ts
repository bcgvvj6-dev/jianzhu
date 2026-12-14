import { describe, expect, it } from 'vitest';
import { AUTO_MIN_WORDS, AUTO_RETRY_CONF, passScore, shouldRetryVertical, verticalWins } from './orientation';

describe('auto 方向要不要按竖排重试', () => {
  it('词数太少就重试', () => {
    expect(shouldRetryVertical(AUTO_MIN_WORDS - 1, 80, false)).toBe(true);
  });

  it('置信度太低就重试（竖排页横排认出来 67 词但只有 14%）', () => {
    expect(shouldRetryVertical(67, 14, false)).toBe(true);
    expect(shouldRetryVertical(120, AUTO_RETRY_CONF - 1, false)).toBe(true);
  });

  it('词框几何像竖排就重试', () => {
    expect(shouldRetryVertical(200, 70, true)).toBe(true);
  });

  it('正常横排页不重试', () => {
    expect(shouldRetryVertical(200, 70, false)).toBe(false);
    expect(shouldRetryVertical(AUTO_MIN_WORDS, AUTO_RETRY_CONF, false)).toBe(false);
  });
});

describe('两遍择优', () => {
  it('竖排页：竖排那一遍胜出', () => {
    expect(verticalWins({ words: 67, confidence: 14 }, { words: 184, confidence: 57 })).toBe(true);
  });

  it('横排页：竖排那一遍更差就保留横排', () => {
    expect(verticalWins({ words: 200, confidence: 70 }, { words: 40, confidence: 35 })).toBe(false);
  });

  it('词多但置信度极低，会输给词少但置信度高的', () => {
    expect(verticalWins({ words: 300, confidence: 4 }, { words: 20, confidence: 90 })).toBe(true);
    expect(verticalWins({ words: 30, confidence: 90 }, { words: 20, confidence: 90 })).toBe(false);
  });

  it('分数相同则保留第一遍（横排优先，不为平局多换一次方向）', () => {
    expect(verticalWins({ words: 10, confidence: 50 }, { words: 10, confidence: 50 })).toBe(false);
  });

  it('坏数据不参与比较', () => {
    expect(passScore(-5, 90)).toBe(0);
    expect(passScore(10, Number.NaN)).toBe(0);
    expect(verticalWins({ words: 0, confidence: 0 }, { words: -3, confidence: 99 })).toBe(false);
  });
});
