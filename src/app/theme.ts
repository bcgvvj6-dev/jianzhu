/**
 * 应用级界面主题（paper / dark / hc）。
 *
 * 与阅读器的「纸色」不同：纸色是每本书的阅读设置（存在 documents.settings_json，
 * 由 core/settings.ts 的 THEME_VARS 以内联变量打到 .reader 上），只管当前这本书的
 * 阅读区；这里管的是整个界面（书架、顶栏、菜单、弹层），跨文档、跨会话记住。
 *
 * 两者可以不同：白天用夜读读一本旧书，同时界面仍是深色，是合理组合。
 * 实现上只有一个入口——给 <html> 打 data-theme，颜色映射全在 src/styles/themes/。
 */

export type AppTheme = 'paper' | 'dark' | 'hc';

export const APP_THEMES: readonly { value: AppTheme; label: string }[] = [
  { value: 'paper', label: '纸色' },
  { value: 'dark', label: '深色' },
  { value: 'hc', label: '高对比' },
];

const KEY = 'jianzhu.app.theme';

function isAppTheme(value: unknown): value is AppTheme {
  return value === 'paper' || value === 'dark' || value === 'hc';
}

export function loadAppTheme(): AppTheme {
  try {
    const raw = localStorage.getItem(KEY);
    return isAppTheme(raw) ? raw : 'paper';
  } catch {
    return 'paper';
  }
}

/** 只改 DOM，不落盘：启动时先按已存的值铺一遍，避免闪白 */
export function applyAppTheme(theme: AppTheme): void {
  document.documentElement.dataset.theme = theme;
}

export function setAppTheme(theme: AppTheme): void {
  applyAppTheme(theme);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // 隐私模式禁写：本次会话仍生效
  }
}

/**
 * 运行时取一个颜色令牌的值。
 *
 * 只在**颜色不能写成 CSS 变量**的地方用：画布 `fillStyle`、SVG 属性、以及落进
 * iframe 的样式（iframe 是另一个文档，继承不到外层的自定义属性）。其余一律写
 * `var(--x)`，让浏览器自己解析——那样换主题不需要任何 JS 参与。
 *
 * 取不到时返回空串，调用方自己决定兜底（通常是一个 CSS 关键字，如 `white`）。
 */
export function readColorToken(name: string): string {
  if (typeof document === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
