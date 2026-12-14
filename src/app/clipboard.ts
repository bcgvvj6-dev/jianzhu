/**
 * 复制文本：先走异步剪贴板，失败退回「隐藏 textarea + execCommand」。
 *
 * 为什么不能只用 `navigator.clipboard`：
 * - Android WebView 与部分 Tauri 运行时下它不是安全上下文，调用直接 reject；
 * - 页面未聚焦时也会 reject。
 * 复制失败时用户只会觉得「按钮没反应」，所以必须有一条兜底路径。
 * 返回值只用于改按钮文案（「已复制」），失败也不弹错——选中文字手动复制仍然可行。
 */
export async function copyText(text: string): Promise<boolean> {
  if (text === '') return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到下面的兜底 */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    // 放到视口外但仍可选中：display:none 的元素选不中
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
