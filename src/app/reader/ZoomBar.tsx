/**
 * 阅读缩放条（D-091）：正文左下角一条窄条，− / 滑杆 / 百分比 / 归位。
 *
 * 以前缩放藏在「阅读设置」弹层里，只有 ±10% 两个按钮：想从 100% 调到 130%
 * 要点三次、还得先把弹层关掉看效果。缩放是阅读中最高频的一个动作，
 * 它应该像音量一样随时可调、且能一眼看到当前值。
 *
 * PDF 调的是相对「适宽」的百分比；DOCX 是重排文本，缩放等价于改字号（磅）。
 */
interface Props {
  value: number;
  min: number;
  max: number;
  step: number;
  /** 当前值的写法：`120%` / `18 磅` */
  label: string;
  /** 归位按钮的说明 */
  resetLabel: string;
  onChange: (value: number) => void;
  onReset: () => void;
  /**
   * ＋ / − 的步进（P1-5）。给了就走乘法步进（`core/gesture/zoom.ts#stepZoom`），
   * 没给就退回线性 `value ± step`——滑杆仍按 `step` 走，那是拖拽精度，不是按钮手感。
   */
  onStep?: (dir: 1 | -1) => void;
}

export function ZoomBar({ value, min, max, step, label, resetLabel, onChange, onReset, onStep }: Props) {
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)));
  const stepBy = (dir: 1 | -1) => (onStep ? onStep(dir) : onChange(clamp(value + dir * step)));
  return (
    <div className="zoom-bar" role="group" aria-label="缩放">
      <button
        type="button"
        className="zoom-bar__step"
        aria-label="缩小"
        title="缩小"
        disabled={value <= min}
        onClick={() => stepBy(-1)}
      >
        −
      </button>
      <input
        className="zoom-bar__slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label="缩放比例"
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
      />
      <button
        type="button"
        className="zoom-bar__step"
        aria-label="放大"
        title="放大"
        disabled={value >= max}
        onClick={() => stepBy(1)}
      >
        ＋
      </button>
      <button type="button" className="zoom-bar__value" title={resetLabel} onClick={onReset}>
        {label}
      </button>
    </div>
  );
}
