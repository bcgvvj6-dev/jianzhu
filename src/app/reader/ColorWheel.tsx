/**
 * 取色环（D-087）：外圈色相环，内圈饱和/明度方块，再给一个十六进制输入框。
 *
 * 为什么从「方块 + 色相条」改成环：色相条只有一条 12px 的窄带，指到「朱」与
 * 「赭」之间差不到两像素；环的周长是条的三倍多，且色相首尾相接，转一圈就能
 * 从墨到朱再回到墨，取色这件事第一次变得「可以找」。标准六色仍在上方一排，
 * 常用的墨朱青不必每次去环上找。
 *
 * 取到的值仍以 #rrggbb 存进笔画（与旧数据一致）。
 */
import { useEffect, useRef, useState } from 'react';
import { hexToHsv, hsvHueColor, hsvToHex, normalizeHex } from '../../core/color';

interface Props {
  value: string;
  onChange: (hex: string) => void;
  disabled?: boolean;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** 内圈方块的边长比例：正方形对角线必须落在环的空心里，否则四角会压到色环上 */
const SV_SIZE = 0.44;
/** 环上滑块的半径（相对容器半宽）：落在环带中间 */
const THUMB_RADIUS = 0.4;

export function ColorWheel({ value, onChange, disabled }: Props) {
  const ringRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<'sv' | 'hue' | null>(null);

  /** 灰色与黑色的色相无从得知，单独记住最后一次「有色」的色相，拖动时才不会跳回红 */
  const [hue, setHue] = useState(() => hexToHsv(value).h);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
    const hsv = hexToHsv(value);
    if (hsv.s > 0.02 && hsv.v > 0.02) setHue(hsv.h);
  }, [value]);

  const hsv = hexToHsv(value);
  const saturation = hsv.v > 0 ? hsv.s : 0;
  const brightness = hsv.v;

  const pickSv = (clientX: number, clientY: number) => {
    const box = areaRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return;
    const s = clamp01((clientX - box.left) / box.width);
    const v = 1 - clamp01((clientY - box.top) / box.height);
    onChange(hsvToHex({ h: hue, s, v }));
  };

  /** 环上取色：以圆心为准算角度，0° 在正上方、顺时针（与 conic-gradient 一致） */
  const pickHue = (clientX: number, clientY: number) => {
    const box = ringRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const dx = clientX - (box.left + box.width / 2);
    const dy = clientY - (box.top + box.height / 2);
    if (Math.hypot(dx, dy) < 1) return;
    const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
    const next = Math.round((deg + 360) % 360);
    setHue(next);
    onChange(hsvToHex({ h: next, s: Math.max(saturation, 0.08), v: Math.max(brightness, 0.12) }));
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  /** 环上滑块的位置：极坐标换回百分比 */
  const rad = (hue * Math.PI) / 180;
  const thumbLeft = 50 + Math.sin(rad) * THUMB_RADIUS * 100;
  const thumbTop = 50 - Math.cos(rad) * THUMB_RADIUS * 100;

  return (
    <div className={`color-wheel${disabled ? ' color-wheel--off' : ''}`}>
      <div
        ref={ringRef}
        className="color-ring"
        role="slider"
        aria-label="色相"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hue)}
        tabIndex={disabled ? -1 : 0}
        onPointerDown={(e) => {
          if (disabled) return;
          // 环本身也吃方块以外的点击：点在环上即取色相
          dragRef.current = 'hue';
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          pickHue(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (dragRef.current === 'hue') pickHue(e.clientX, e.clientY);
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <span className="color-ring__thumb" style={{ left: `${thumbLeft}%`, top: `${thumbTop}%`, background: hsvHueColor(hue) }} />
        <div
          ref={areaRef}
          className="color-wheel__sv color-ring__sv"
          role="slider"
          aria-label="饱和度与明度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(saturation * 100)}
          tabIndex={disabled ? -1 : 0}
          style={{
            background: `linear-gradient(to top, var(--wheel-sv-black), rgba(0,0,0,0)), linear-gradient(to right, var(--wheel-sv-white), ${hsvHueColor(hue)})`,
            inset: `${((1 - SV_SIZE) / 2) * 100}%`,
          }}
          onPointerDown={(e) => {
            if (disabled) return;
            e.stopPropagation();
            dragRef.current = 'sv';
            (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
            pickSv(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (dragRef.current !== 'sv') return;
            e.stopPropagation();
            pickSv(e.clientX, e.clientY);
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
            endDrag();
          }}
          onPointerCancel={endDrag}
        >
          <span
            className="color-wheel__thumb"
            style={{ left: `${saturation * 100}%`, top: `${(1 - brightness) * 100}%` }}
          />
        </div>
      </div>

      <div className="color-wheel__row">
        <span className="color-wheel__swatch" style={{ background: value }} aria-hidden />
        <input
          className="input color-wheel__hex"
          type="text"
          value={draft}
          disabled={disabled}
          aria-label="颜色值"
          spellCheck={false}
          onChange={(e) => {
            setDraft(e.target.value);
            const normalized = normalizeHex(e.target.value);
            if (normalized) onChange(normalized);
          }}
          onBlur={() => setDraft(value)}
        />
      </div>
    </div>
  );
}
