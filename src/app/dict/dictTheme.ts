/**
 * 词典主题（B-028）。
 *
 * 词典是独立标签页，没有文档设置可依，原先固定宣纸主题；夜里从夜读的书
 * 跳进词典会白得刺眼。这里记两件事：
 * - 最近一次阅读用的主题（阅读器写入）；
 * - 用户若在词典里手动切过，就记住那个选择，不再跟随。
 */
import type { Theme } from '../../core/settings';

const DICT_KEY = 'jianzhu.dict.theme';
const READER_KEY = 'jianzhu.reader.lastTheme';

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 隐私模式禁写：本次会话内仍生效
  }
}

function asTheme(value: string | null): Theme | null {
  return value === 'paper' || value === 'night' ? value : null;
}

/** 阅读器切换主题时调用，供词典「跟随」用 */
export function rememberReaderTheme(theme: Theme): void {
  safeSet(READER_KEY, theme);
}

export function lastReaderTheme(): Theme {
  return asTheme(safeGet(READER_KEY)) ?? 'paper';
}

/** 词典自己选过的主题；null 表示跟随阅读器 */
export function loadDictTheme(): Theme | null {
  return asTheme(safeGet(DICT_KEY));
}

export function saveDictTheme(theme: Theme | null): void {
  if (theme === null) {
    try {
      localStorage.removeItem(DICT_KEY);
    } catch {
      // 同上
    }
    return;
  }
  safeSet(DICT_KEY, theme);
}

/** 实际生效的主题：自己的选择优先，否则跟最近一次阅读 */
export function effectiveDictTheme(chosen: Theme | null): Theme {
  return chosen ?? lastReaderTheme();
}
