/**
 * foliate-js 的运行时补丁（只做一件事，见 DECISIONS D-035）。
 *
 * 问题：`Paginator.render()` 只判内部 view 是否存在，不判 iframe 的
 * `documentElement` 是否就绪。iframe 正在加载（`src` 刚设上）时，ResizeObserver
 * 或属性变化都会触发 render，`View.scrolled()` 拿 `doc.documentElement` 去
 * `setStylesImportant`，于是抛：
 *   TypeError: Cannot destructure property 'style' of 'el' as it is null
 *
 * 触发场景：切竖排/主题会重建视图，此时若面板开合改变宿主尺寸，ResizeObserver
 * 就会在加载途中回调。功能不受影响，但控制台报错会淹没真正的问题。
 *
 * 对策：拿到 renderer 实例后给**它的原型**包一层 render，文档没就绪就跳过本次
 * 渲染（加载完成后 foliate 自己会再渲染）。原型只包一次，后续实例自动生效。
 * 不改 node_modules；升级 foliate 后没有 render 就直接返回，不会连带出错。
 */

interface RendererLike {
  render?: (...args: unknown[]) => unknown;
  getContents?: () => { doc?: Document }[];
}

const patched = new WeakSet<object>();

export function patchPaginatorRender(renderer: unknown): void {
  if (!renderer || typeof renderer !== 'object') return;
  const proto = Object.getPrototypeOf(renderer) as RendererLike | null;
  if (!proto || typeof proto.render !== 'function' || patched.has(proto)) return;
  patched.add(proto);

  const original = proto.render;
  proto.render = function guardedRender(this: RendererLike, ...args: unknown[]) {
    const doc = this.getContents?.()[0]?.doc;
    if (doc && !doc.documentElement) return undefined;
    try {
      return original.apply(this, args);
    } catch (err) {
      // 竞态窗口很窄：守卫放行后 iframe 恰好换文档，foliate 仍会拿 null 去解构。
      // 只吞这一种，其它错误照旧抛。
      if (err instanceof TypeError && err.message.includes('destructure')) return undefined;
      throw err;
    }
  };
}
