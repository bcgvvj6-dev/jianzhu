/**
 * 手绘侧栏（D-042 / D-087）：工具 / 颜色 / 粗细 / 不透明度 / 压感 / 贴图 / 撤销。
 *
 * 为什么从悬浮工具条改成侧栏：悬浮条压在页面上，竖排书页边空白窄，条会把正文挡掉；
 * 而且色盘与粗细一列排开在横条里没有位置。侧栏与「批注 / 目录」同一套版式，
 * 打开时把页面挤窄（不会盖住字），也顺手统一了"右侧是操作区"的心智。
 *
 * 荧光笔并入笔（D-087）：半透明本来就只是「笔的一个属性」，
 * 单列一支笔的结果是「想用半透明写字还得换一支笔，粗细还不能调」。
 * 现在只有笔与橡皮，透明度是一条滑杆；旧文件里的荧光笔画照原样渲染、照样能擦。
 *
 * 粗细从三档改成滑杆（D-087）：挡位留作参考点，但不再把人锁死在三个值上。
 * 压感强度可调（D-088）；设备不报压感时侧栏会说明已改用速度模拟。
 */
import { useRef } from 'react';
import {
  INK_DEFAULT_OPACITY,
  INK_OPACITY_MIN,
  INK_WIDTHS,
  INK_WIDTH_MAX,
  INK_WIDTH_MIN,
  PRESSURE_STRENGTH_MAX,
  PRESSURE_STRENGTH_MIN,
  clampInkWidth,
  eraserRadius,
  inkColorsFor,
} from '../../core/overlays';
import { swatchBorderFor } from '../../core/color';
import { DRAW_TOOLS, type Brush, type DrawTool, type PressureSource } from '../../renderers/pdf/InkLayer';
import { ColorWheel } from './ColorWheel';

const TOOL_LABEL: Record<DrawTool, string> = {
  pen: '笔',
  eraser: '橡皮',
};

interface Props {
  tool: DrawTool | null;
  brush: Brush;
  /** 数位板压感开关（D-047） */
  pressure: boolean;
  /** 夜读：换一组提亮色（B-017） */
  night?: boolean;
  /** 压感强度（D-088） */
  strength?: number;
  /** 压感来源：设备不报压感时提示已改用速度模拟 */
  pressureSource?: PressureSource;
  /** 最近自定义色（B-044） */
  recent?: readonly string[];
  canUndo?: boolean;
  canRedo?: boolean;
  onToolChange: (tool: DrawTool | null) => void;
  onBrushChange: (brush: Brush) => void;
  onPressureChange: (on: boolean) => void;
  onStrengthChange?: (strength: number) => void;
  onPickRecent?: (color: string) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onClear?: () => void;
  onPickImage: (file: File) => void;
  onClose: () => void;
  disabled?: boolean;
}

export function InkPanel({
  tool,
  brush,
  pressure,
  night = false,
  strength = 0.78,
  pressureSource = 'native',
  recent = [],
  canUndo = false,
  canRedo = false,
  onToolChange,
  onBrushChange,
  onPressureChange,
  onStrengthChange,
  onPickRecent,
  onUndo,
  onRedo,
  onClear,
  onPickImage,
  onClose,
  disabled,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const palette = inkColorsFor(night);
  const opacity = brush.alpha ?? INK_DEFAULT_OPACITY;
  const widthLabel = INK_WIDTHS.reduce((best, w) =>
    Math.abs(w.value - brush.width) < Math.abs(best.value - brush.width) ? w : best,
  ).label;

  return (
    <aside className="ink-panel" aria-label="手绘与贴图">
      <header className="ink-panel__bar">
        <span className="ink-panel__title">手绘</span>
        <button type="button" className="btn btn--ghost" onClick={onClose}>收起</button>
      </header>

      <div className="ink-panel__body">
        <section className="ink-panel__group">
          <div className="ink-panel__label">工具</div>
          <div className="seg ink-panel__seg">
            {DRAW_TOOLS.map((t) => {
              const on = tool === t;
              return (
                <button
                  key={t}
                  type="button"
                  className={`seg__btn${on ? ' seg__btn--on' : ''}`}
                  aria-pressed={on}
                  title={on ? '再点一次退出绘制' : TOOL_LABEL[t]}
                  onClick={() => onToolChange(on ? null : t)}
                >
                  {TOOL_LABEL[t]}
                </button>
              );
            })}
          </div>
          <p className="ink-panel__hint">
            {tool ? '在页面上按住书写；再点一次当前工具即退出。' : '选好工具，在页面上按住书写。'}
          </p>
          <div className="ink-panel__row">
            <button type="button" className="btn btn--mini" onClick={onUndo} disabled={!canUndo} title="撤销上一笔或上一次擦除">
              撤销
            </button>
            <button type="button" className="btn btn--mini" onClick={onRedo} disabled={!canRedo} title="重做刚才撤销的那一步">
              重做
            </button>
            <button type="button" className="btn btn--mini btn--ghost" onClick={onClear} title="清空本页笔迹（可撤销）">
              清页
            </button>
          </div>
        </section>

        <section className="ink-panel__group">
          <div className="ink-panel__label">颜色</div>
          <div className="ink-panel__colors">
            {palette.map((c) => {
              const on = brush.color === c.value;
              return (
                <button
                  key={c.value}
                  type="button"
                  className={`ink-panel__color${on ? ' ink-panel__color--on' : ''}`}
                  style={{ background: c.value, borderColor: swatchBorderFor(c.value), color: c.value }}
                  aria-pressed={on}
                  aria-label={c.label}
                  title={c.label}
                  disabled={tool === 'eraser'}
                  onClick={() => onBrushChange({ ...brush, color: c.value })}
                />
              );
            })}
          </div>
          {recent.length > 0 && (
            <>
              <div className="ink-panel__label ink-panel__label--sub">最近</div>
              <div className="ink-panel__colors ink-panel__colors--recent">
                {recent.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`ink-panel__color ink-panel__color--recent${brush.color === value ? ' ink-panel__color--on' : ''}`}
                    style={{ background: value, borderColor: swatchBorderFor(value), color: value }}
                    aria-label={`最近用色 ${value}`}
                    title={value}
                    disabled={tool === 'eraser'}
                    onClick={() => {
                      onPickRecent?.(value);
                      onBrushChange({ ...brush, color: value });
                    }}
                  />
                ))}
              </div>
            </>
          )}
          <ColorWheel
            value={brush.color}
            disabled={tool === 'eraser'}
            onChange={(color) => onBrushChange({ ...brush, color })}
          />
        </section>

        <section className="ink-panel__group">
          <div className="ink-panel__label">粗细</div>
          <div className="ink-panel__chips">
            {INK_WIDTHS.map((w) => (
              <button
                key={w.value}
                type="button"
                className={`ink-panel__chip${Math.abs(brush.width - w.value) < 0.05 ? ' ink-panel__chip--on' : ''}`}
                title={`${w.label}：${w.value} 点`}
                onClick={() => onBrushChange({ ...brush, width: w.value })}
              >
                {w.label}
              </button>
            ))}
            <span className="ink-panel__value">{brush.width.toFixed(1)} 点</span>
          </div>
          <label className="ink-panel__slider">
            <span>线宽</span>
            <input
              type="range"
              min={INK_WIDTH_MIN}
              max={INK_WIDTH_MAX}
              step={0.1}
              value={brush.width}
              aria-label="线宽"
              onChange={(e) => onBrushChange({ ...brush, width: clampInkWidth(Number(e.target.value)) })}
            />
          </label>
          <div className="ink-panel__preview" aria-hidden>
            <svg viewBox="0 0 160 24" preserveAspectRatio="none">
              <line
                x1="6"
                y1="12"
                x2="154"
                y2="12"
                style={{ stroke: tool === 'eraser' ? 'var(--eraser-stroke)' : brush.color }}
                strokeWidth={Math.max(1, brush.width * 2)}
                strokeLinecap="round"
                strokeOpacity={tool === 'eraser' ? 1 : opacity}
                strokeDasharray={tool === 'eraser' ? '6 5' : undefined}
              />
            </svg>
            <span className="ink-panel__hint">
              {tool === 'eraser'
                ? `擦除半径约 ${eraserRadius(brush.width).toFixed(1)} 点`
                : `线宽 ${brush.width.toFixed(1)} 点（近${widthLabel}）`}
            </span>
          </div>
        </section>

        <section className="ink-panel__group">
          <div className="ink-panel__label">不透明度</div>
          <label className="ink-panel__slider">
            <span>{Math.round(opacity * 100)}%</span>
            <input
              type="range"
              min={INK_OPACITY_MIN}
              max={1}
              step={0.02}
              value={opacity}
              disabled={tool === 'eraser'}
              aria-label="不透明度"
              onChange={(e) => onBrushChange({ ...brush, alpha: Number(e.target.value) })}
            />
          </label>
          <p className="ink-panel__hint">
            半透明适合做标记（原来的荧光笔就是「粗 + 半透明」）；写正文仍用 100%。
          </p>
        </section>

        <section className="ink-panel__group">
          <div className="ink-panel__label">压感</div>
          <div className="seg ink-panel__seg">
            <button
              type="button"
              className={`seg__btn${pressure ? ' seg__btn--on' : ''}`}
              aria-pressed={pressure}
              onClick={() => onPressureChange(true)}
            >
              开
            </button>
            <button
              type="button"
              className={`seg__btn${pressure ? '' : ' seg__btn--on'}`}
              aria-pressed={!pressure}
              onClick={() => onPressureChange(false)}
            >
              关
            </button>
          </div>
          {pressure && (
            <label className="ink-panel__slider">
              <span>强度 {Math.round(strength * 100)}%</span>
              <input
                type="range"
                min={PRESSURE_STRENGTH_MIN}
                max={PRESSURE_STRENGTH_MAX}
                step={0.02}
                value={strength}
                aria-label="压感强度"
                onChange={(e) => onStrengthChange?.(Number(e.target.value))}
              />
            </label>
          )}
          <p className="ink-panel__hint">
            {!pressure
              ? '所有笔画等宽，适合鼠标或手不稳时。'
              : pressureSource === 'velocity'
                ? '这支笔没有上报压感，已改用行笔速度模拟：快写细、慢写粗。'
                : '强度越大，轻按越细、重按越粗；觉得不够明显就往右调。'}
          </p>
          <p className="ink-panel__hint">笔侧键或笔尾按下即临时橡皮；悬停虚线圈为笔宽。</p>
        </section>

        <section className="ink-panel__group">
          <div className="ink-panel__label">贴图</div>
          <button
            type="button"
            className="btn ink-panel__wide"
            title="在本页贴一张图"
            disabled={disabled}
            onClick={() => fileRef.current?.click()}
          >
            贴一张图到当前页
          </button>
          <p className="ink-panel__hint">贴好后拖四角可缩放；拖中间移动。</p>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onPickImage(file);
            }}
          />
        </section>
      </div>

      <footer className="ink-panel__foot">
        <button
          type="button"
          className="btn ink-panel__wide"
          onClick={() => onToolChange(null)}
          disabled={tool === null}
        >
          退出绘制
        </button>
      </footer>
    </aside>
  );
}
