/**
 * 拼音首字母：用 pinyin-pro（MIT）算准确结果，**按需加载**。
 *
 * 为什么不用内置启发式：ICU 的 zh collation 对个别字（如「他」）排序不符合拼音，
 * 反推首字母会错 2%–3%。词典的分组标题错了很扎眼，所以这里用词库算。
 * 但词库约 300 kB，不能进主包：首屏仍用 core/dictionary.ts 的启发式，等词库到了再重排。
 */
import type { DictEntry } from '../../core/dictionary';
import { initialOf, normalizePinyin } from '../../core/dictionary';

type PinyinModule = typeof import('pinyin-pro');

let mod: PinyinModule | null = null;
let loading: Promise<void> | null = null;

/** 预加载词库；失败静默（退回启发式），不阻断词典打开 */
export function preloadPinyin(): Promise<void> {
  loading ??= import('pinyin-pro')
    .then((m) => {
      mod = m;
    })
    .catch(() => undefined);
  return loading;
}

export function pinyinReady(): boolean {
  return mod !== null;
}

/** 条目首字母：用户填了拼音就用它，否则查词库，词库未就绪时退回启发式 */
export function initialOfEntry(entry: Pick<DictEntry, 'term' | 'pinyin'>): string {
  const pinyin = normalizePinyin(entry.pinyin);
  if (pinyin !== '') return pinyin[0]!.toUpperCase();
  if (!mod) return initialOf(entry);
  try {
    const [first] = mod.pinyin(entry.term, { pattern: 'first', toneType: 'none', type: 'array' });
    return first ? first.toUpperCase() : '#';
  } catch {
    return initialOf(entry);
  }
}
