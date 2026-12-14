/**
 * 自动同步的触发点（方案 §9.5）：启动时一次，回到前台时一次。
 *
 * 刻意**不做定时轮询**：本地优先的产品不该在用户没动的时候耗电与流量；
 * 真正需要「马上对齐」的场景只有一个 —— 换设备继续读，那时人一定会回到前台。
 *
 * 失败一律静默：自动同步不该弹窗打断阅读。桌面端下一次手动同步能看到原因。
 */
import { getPlatform } from '../../platform';
import { loadConfig, runSync } from './engine';

let running = false;

async function tick(onApplied: () => void): Promise<void> {
  if (running) return;
  running = true;
  try {
    const platform = await getPlatform();
    const { config } = await loadConfig(platform);
    if (!config.auto || !config.url.trim()) return;
    const out = await runSync(platform, config);
    if (out.ok && out.pulled > 0) onApplied();
  } catch {
    /* 自动同步失败不打扰用户：真要知道原因，手动点一次「立即同步」 */
  } finally {
    running = false;
  }
}

/** 挂载即返回清理函数 */
export function startAutoSync(onApplied: () => void): () => void {
  void tick(onApplied);
  const onVisible = () => {
    if (document.visibilityState === 'visible') void tick(onApplied);
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => document.removeEventListener('visibilitychange', onVisible);
}
