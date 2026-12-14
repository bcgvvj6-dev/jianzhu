/**
 * 输入工具定义（方案 §7）。
 *
 * 默认是手型：读扫描件时最高频的动作是「移动画面看细节」，不是「选字」。
 * 把平移设为默认，能消掉绝大多数误操作；选中靠「命中即选」（鼠标）与长按（手指）。
 */

export type ToolId = 'hand' | 'box' | 'select';

export interface ToolSpec {
  id: ToolId;
  label: string;
  /** 画布空白处的光标：手型就是 grab，按下去变 grabbing */
  idleCursor: string;
  hint: string;
}

export const TOOLS: Record<ToolId, ToolSpec> = {
  hand: {
    id: 'hand',
    label: '手型',
    idleCursor: 'grab',
    hint: '拖动平移；鼠标划到字上即选中，手指长按选中',
  },
  box: {
    id: 'box',
    label: '框选',
    idleCursor: 'crosshair',
    hint: '拖一个框新建补字框（OCR 漏检时用）',
  },
  select: {
    id: 'select',
    label: '选中',
    idleCursor: 'text',
    hint: '只选中，不新建框',
  },
};

/**
 * 光标反馈是可用性的关键：用户靠光标就能预判按下之后是平移还是选中，
 * 不用先按一下试试。`overText` 来自命中测试（hit-test.ts）。
 */
export function cursorFor(tool: ToolId, overText: boolean, dragging: boolean): string {
  if (tool === 'box') return 'crosshair';
  if (tool === 'select') return 'text';
  if (dragging) return 'grabbing';
  return overText ? 'text' : 'grab';
}

/** 按住 Shift 临时切到框选（方案 §7.2）；手型与选中都能切 */
export function toolWithModifiers(tool: ToolId, shift: boolean): ToolId {
  return shift ? 'box' : tool;
}
