// 第一个 import：pdf.js 依赖这些较新的集合/字节方法，必须在它求值前补齐
import './platform/polyfills';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import { initSafeArea } from './app/safeArea';
import { applyAppTheme, loadAppTheme } from './app/theme';
// 样式分层（P1 令牌化）：原始 → 语义 → 组件 → 主题 → 旧样式 → 安全区。
// 顺序即优先级：safe-area.css 必须最后，它要覆盖顶栏/标签栏的内边距。
import './styles/tokens.primitive.css';
import './styles/tokens.semantic.css';
import './styles/tokens.component.css';
import './styles/themes/paper.css';
import './styles/themes/dark.css';
import './styles/themes/high-contrast.css';
import './styles.css';
import './styles/safe-area.css';

// 主题先落地再渲染，避免深色用户看到一帧白纸
applyAppTheme(loadAppTheme());
initSafeArea();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
