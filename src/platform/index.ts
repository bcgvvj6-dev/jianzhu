import type { Platform } from './types';

/** 类型与 newId 一并导出：store 层预生成 id 需要它 */
export * from './types';

/** 不经 @tauri-apps/api 判断运行环境，便于浏览器构建不触碰原生模块 */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && 'isTauri' in window && Boolean((window as { isTauri?: boolean }).isTauri);
}

let instance: Platform | null = null;
let booting: Promise<Platform> | null = null;

export function getPlatform(): Promise<Platform> {
  if (instance) return Promise.resolve(instance);
  if (!booting) {
    booting = (async () => {
      const mod = isTauri() ? await import('./tauri') : await import('./browser');
      const platform = mod.createPlatform();
      await platform.init();
      instance = platform;
      return platform;
    })().catch((err: unknown) => {
      booting = null;
      throw err;
    });
  }
  return booting;
}

/** 仅测试用：重置单例 */
export function resetPlatformForTests(): void {
  instance = null;
  booting = null;
}
