import { describe, expect, it } from 'vitest';
import {
  clampZoom,
  DEFAULT_SETTINGS,
  describeKeySpec,
  makeKeySpec,
  mergeSettings,
  normalizeVerticalKey,
  parseKeySpec,
  parseSettings,
  themeVars,
  ZOOM_MAX,
  ZOOM_MIN,
} from './settings';

describe('parseSettings', () => {
  it('空值回退默认', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('')).toEqual(DEFAULT_SETTINGS);
  });

  it('非法 JSON 回退默认', () => {
    expect(parseSettings('{oops')).toEqual(DEFAULT_SETTINGS);
  });

  it('非对象 JSON 回退默认', () => {
    expect(parseSettings('[1,2]')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('"x"')).toEqual(DEFAULT_SETTINGS);
  });

  it('空对象得到默认值', () => {
    expect(parseSettings('{}')).toEqual(DEFAULT_SETTINGS);
  });

  it('合法字段保留，非法字段回退', () => {
    const s = parseSettings(JSON.stringify({ mode: 'paged', direction: 42, zoom: 130, theme: 'neon' }));
    expect(s.mode).toBe('paged');
    expect(s.direction).toBe(DEFAULT_SETTINGS.direction);
    expect(s.zoom).toBe(130);
    expect(s.theme).toBe(DEFAULT_SETTINGS.theme);
  });

  it('字号与行距被夹到范围内', () => {
    const s = parseSettings(JSON.stringify({ fontSize: 999, lineHeight: 0.1 }));
    expect(s.fontSize).toBe(48);
    expect(s.lineHeight).toBe(1.2);
  });

  it('NaN 与 Infinity 回退默认', () => {
    const s = parseSettings(JSON.stringify({ zoom: 'abc', lineHeight: 'x' }));
    expect(s.zoom).toBe(DEFAULT_SETTINGS.zoom);
    expect(s.lineHeight).toBe(DEFAULT_SETTINGS.lineHeight);
  });
});

describe('mergeSettings', () => {
  it('只覆盖传入字段', () => {
    const s = mergeSettings(DEFAULT_SETTINGS, { direction: 'rtl' });
    expect(s.direction).toBe('rtl');
    expect(s.mode).toBe(DEFAULT_SETTINGS.mode);
  });

  it('spread 必须是布尔值，缺省关闭', () => {
    expect(mergeSettings(DEFAULT_SETTINGS, { spread: 'yes' as unknown as boolean }).spread).toBe(false);
    expect(mergeSettings(DEFAULT_SETTINGS, { spread: true }).spread).toBe(true);
  });

  it('vertical 是三态：非法值回退默认 auto', () => {
    expect(DEFAULT_SETTINGS.vertical).toBe('auto');
    expect(mergeSettings(DEFAULT_SETTINGS, { vertical: 'yes' as unknown as 'auto' }).vertical).toBe('auto');
    expect(mergeSettings(DEFAULT_SETTINGS, { vertical: 'on' }).vertical).toBe('on');
    expect(mergeSettings(DEFAULT_SETTINGS, { vertical: 'off' }).vertical).toBe('off');
  });

  it('旧数据里的布尔 vertical：true 保留为 on，false 交给自动判定', () => {
    // 旧默认 false 不是用户的选择，现在由几何判定接手（D-121）
    expect(mergeSettings(DEFAULT_SETTINGS, { vertical: true as unknown as 'auto' }).vertical).toBe('on');
    expect(mergeSettings(DEFAULT_SETTINGS, { vertical: false as unknown as 'auto' }).vertical).toBe('auto');
    expect(parseSettings(JSON.stringify({ vertical: true })).vertical).toBe('on');
    expect(parseSettings(JSON.stringify({ vertical: false })).vertical).toBe('auto');
  });

  it('横竖切换键默认左 Shift，非法值回退默认', () => {
    expect(DEFAULT_SETTINGS.verticalKey).toBe('left-shift');
    expect(mergeSettings(DEFAULT_SETTINGS, { verticalKey: 'right-shift' }).verticalKey).toBe('right-shift');
    expect(mergeSettings(DEFAULT_SETTINGS, { verticalKey: 'off' }).verticalKey).toBe('off');
    expect(mergeSettings(DEFAULT_SETTINGS, { verticalKey: 'ctrl' as unknown as 'off' }).verticalKey).toBe(
      DEFAULT_SETTINGS.verticalKey,
    );
  });
});

describe('clampZoom', () => {
  it('夹到上下限', () => {
    expect(clampZoom(ZOOM_MIN - 20)).toBe(ZOOM_MIN);
    expect(clampZoom(ZOOM_MAX + 20)).toBe(ZOOM_MAX);
  });

  it('四舍五入为整数', () => {
    expect(clampZoom(123.6)).toBe(124);
  });

  it('非有限数回退 100', () => {
    expect(clampZoom(NaN)).toBe(100);
    expect(clampZoom(Infinity)).toBe(100);
  });
});

describe('themeVars', () => {
  it('每个主题都定义全部变量', () => {
    const keys = Object.keys(themeVars('paper'));
    expect(keys.length).toBeGreaterThan(0);
    expect(Object.keys(themeVars('night'))).toEqual(keys);
  });

  it('颜色均为十六进制', () => {
    for (const v of Object.values(themeVars('night'))) {
      expect(v).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('自定义竖排快捷键（B-042）', () => {
  const press = (patch: Partial<KeyboardEvent> = {}) =>
    ({ code: 'KeyF', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...patch }) as KeyboardEvent;

  it('编码与解析往返', () => {
    const spec = makeKeySpec(press({ ctrlKey: true, altKey: true }));
    expect(spec).toBe('key:Ctrl+Alt+KeyF');
    expect(parseKeySpec(spec!)).toEqual({ code: 'KeyF', ctrl: true, alt: true, shift: false, meta: false });
  });

  it('只按修饰键不出键位', () => {
    expect(makeKeySpec(press({ code: 'ShiftLeft', shiftKey: true }))).toBeNull();
    expect(makeKeySpec(press({ code: 'ControlRight', ctrlKey: true }))).toBeNull();
  });

  it('预设键不算自定义', () => {
    expect(parseKeySpec('left-shift')).toBeNull();
    expect(parseKeySpec('off')).toBeNull();
    expect(parseKeySpec('key:')).toBeNull();
  });

  it('非法值退回默认，不把快捷键搞失效', () => {
    expect(normalizeVerticalKey('key:')).toBe('left-shift');
    expect(normalizeVerticalKey(42)).toBe('left-shift');
    expect(normalizeVerticalKey('right-shift')).toBe('right-shift');
    expect(normalizeVerticalKey('key:F2')).toBe('key:F2');
  });

  it('标签是人话', () => {
    expect(describeKeySpec('off')).toBe('关闭');
    expect(describeKeySpec('key:F2')).toBe('F2');
    expect(describeKeySpec('key:Ctrl+KeyQ')).toBe('Ctrl + Q');
    expect(describeKeySpec('key:Space')).toBe('空格');
  });

  it('合并设置时保留自定义键', () => {
    const merged = mergeSettings(DEFAULT_SETTINGS, { verticalKey: 'key:Alt+KeyV' });
    expect(merged.verticalKey).toBe('key:Alt+KeyV');
  });

  it('输入工具默认手型，非法值回退手型（D-111）', () => {
    expect(DEFAULT_SETTINGS.inputTool).toBe('hand');
    expect(parseSettings('{}').inputTool).toBe('hand');
    expect(parseSettings(JSON.stringify({ inputTool: 'box' })).inputTool).toBe('box');
    expect(parseSettings(JSON.stringify({ inputTool: 'select' })).inputTool).toBe('select');
    expect(parseSettings(JSON.stringify({ inputTool: 'pen' })).inputTool).toBe('hand');
    expect(parseSettings(JSON.stringify({ inputTool: 7 })).inputTool).toBe('hand');
  });
});
