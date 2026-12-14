import { describe, expect, it } from 'vitest';
import { pushBack, runBack } from './backStack';

describe('返回键的「先关浮层」栈', () => {
  it('没人登记时返回 false（交给调用方继续退）', () => {
    expect(runBack()).toBe(false);
  });

  it('后登记的先被问到', () => {
    const order: string[] = [];
    const offA = pushBack(() => {
      order.push('a');
      return false;
    });
    const offB = pushBack(() => {
      order.push('b');
      return true;
    });
    expect(runBack()).toBe(true);
    expect(order).toEqual(['b']);
    offA();
    offB();
  });

  it('上层说「没什么可关的」就往下问', () => {
    const closed: string[] = [];
    const offPanel = pushBack(() => {
      closed.push('panel');
      return true;
    });
    const offDialog = pushBack(() => false);
    expect(runBack()).toBe(true);
    expect(closed).toEqual(['panel']);
    offPanel();
    offDialog();
  });

  it('注销后不再被问到', () => {
    const off = pushBack(() => true);
    off();
    expect(runBack()).toBe(false);
  });

  it('同一处理器登记两次也要各自注销得掉', () => {
    const handler = () => true;
    const off1 = pushBack(handler);
    const off2 = pushBack(handler);
    off1();
    expect(runBack()).toBe(true);
    off2();
    expect(runBack()).toBe(false);
  });
});
