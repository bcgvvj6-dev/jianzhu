/**
 * Android 返回键的「先关浮层」栈（D-134）。
 *
 * 系统返回键的语义是「退一步」，不是「退到书架」：浮层（对话框、菜单、侧栏、选区菜单）
 * 还开着的时候按返回，应该只关掉最上面那一层。原来阅读器里一按就整页退回书架，
 * 刚写了一半的批注面板、刚选好的文字全没了。
 *
 * 谁开着谁登记：登记时返回一个注销函数，卸载 / 关闭时调用。
 * 处理器返回 true 表示这一层已被消费，返回 false 表示「我这儿没什么可关的，往下问」。
 */

type BackHandler = () => boolean;

const stack: BackHandler[] = [];

/** 登记一个返回键处理器（后登记的先被问到）；返回注销函数 */
export function pushBack(handler: BackHandler): () => void {
  stack.push(handler);
  return () => {
    const index = stack.lastIndexOf(handler);
    if (index >= 0) stack.splice(index, 1);
  };
}

/** 从最上层往下问，谁先消费就停；没人消费返回 false（交给调用方继续退） */
export function runBack(): boolean {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index]!()) return true;
  }
  return false;
}
