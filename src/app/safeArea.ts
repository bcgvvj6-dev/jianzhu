/**
 * Android edge-to-edge 的安全区补丁。
 *
 * 两件事：
 * 1. 键盘弹起时把 `--safe-bottom` 归零。手势条被键盘盖住之后，若还留着底部
 *    inset，补字输入框会被顶起一截（D-099 §11.3.3）。判定用 visualViewport：
 *     innerHeight - visualViewport.height > 120px 即认为键盘在。
 * 2. 横屏 / 分屏时 visualViewport 的偏移不可靠，不做额外补偿——横屏的左右安全区
 *    由 CSS 的 env(safe-area-inset-left/right) 直接给，够用。
 *
 * 桌面端 visualViewport 高度恒等于 innerHeight，本模块什么也不做。
 */

/** 键盘判定阈值：小键盘（如搜狗的手写板）会占 ~200px，普通键盘 250–350px */
const KEYBOARD_MIN = 120;

export function initSafeArea(): () => void {
  const root = document.documentElement;
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv) return () => undefined;

  let zeroed = false;

  const update = () => {
    const covered = Math.max(0, window.innerHeight - vv.height);
    const keyboard = covered > KEYBOARD_MIN;
    if (keyboard === zeroed) return;
    zeroed = keyboard;
    if (keyboard) root.style.setProperty('--safe-bottom', '0px');
    else root.style.removeProperty('--safe-bottom');
  };

  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();

  return () => {
    vv.removeEventListener('resize', update);
    vv.removeEventListener('scroll', update);
    root.style.removeProperty('--safe-bottom');
  };
}
