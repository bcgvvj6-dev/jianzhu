import { describe, expect, it } from 'vitest';
import {
  INK_DEFAULT_OPACITY,
  INK_DEFAULT_WIDTH,
  INK_OPACITY_MIN,
  INK_TOOLS,
  INK_WIDTH_MAX,
  INK_WIDTH_MIN,
  INK_WIDTHS,
  PRESSURE_GAMMA,
  PRESSURE_GAMMA_MAX,
  PRESSURE_GAMMA_MIN,
  PRESSURE_MIN,
  PRESSURE_STRENGTH,
  PRESSURE_STRENGTH_MAX,
  PRESSURE_STRENGTH_MIN,
  applyPressure,
  clampGamma,
  clampInkWidth,
  clampOpacity,
  clampStrength,
  clampImageRect,
  inkColorsFor,
  inkDefaultColor,
  resizeImageRect,
  tiltBoost,
  defaultImageRect,
  eraseStrokes,
  eraseStrokesPrepared,
  prepareErase,
  eraserRadius,
  hitStroke,
  parseImageData,
  penCursorRadius,
  parseInkData,
  serializeImageData,
  serializeInkData,
  strokeAlpha,
  strokeBounds,
  strokeColor,
  strokeWidth,
  type InkData,
  type InkStroke,
} from './overlays';

function stroke(points: [number, number][], tool: InkStroke['tool'] = 'pen'): InkStroke {
  return { tool, points: points.map(([x, y]) => ({ x, y, p: 0.5 })) };
}

describe('parseInkData', () => {
  it('空值返回空笔迹', () => {
    expect(parseInkData(null)).toEqual({ strokes: [] });
    expect(parseInkData('')).toEqual({ strokes: [] });
  });

  it('坏 JSON 不抛错', () => {
    expect(parseInkData('{oops')).toEqual({ strokes: [] });
  });

  it('丢弃工具非法的笔画，保留合法笔画', () => {
    const json = JSON.stringify({
      strokes: [
        { tool: 'pen', points: [{ x: 1, y: 2, p: 0.4 }] },
        { tool: 'spray', points: [{ x: 1, y: 2, p: 0.4 }] },
      ],
    });
    const data = parseInkData(json);
    expect(data.strokes).toHaveLength(1);
    expect(data.strokes[0]!.tool).toBe('pen');
  });

  it('缺压感时补 0.5，压感越界夹到 0–1', () => {
    const data = parseInkData(JSON.stringify({ strokes: [{ tool: 'pen', points: [{ x: 1, y: 2 }, { x: 3, y: 4, p: 3 }] }] }));
    expect(data.strokes[0]!.points[0]!.p).toBe(0.5);
    expect(data.strokes[0]!.points[1]!.p).toBe(1);
  });

  it('无有效点的笔画被丢弃', () => {
    expect(parseInkData(JSON.stringify({ strokes: [{ tool: 'pen', points: [] }] }))).toEqual({ strokes: [] });
  });

  it('序列化后可原样解析回来', () => {
    const data: InkData = { strokes: [stroke([[1, 2], [3, 4]])] };
    expect(parseInkData(serializeInkData(data))).toEqual(data);
  });
});

describe('strokeBounds / hitStroke', () => {
  it('包围盒取点集极值', () => {
    expect(strokeBounds(stroke([[5, 6], [1, 9], [3, 2]]))).toEqual({ x0: 1, y0: 2, x1: 5, y1: 9 });
  });

  it('空笔画没有包围盒', () => {
    expect(strokeBounds({ tool: 'pen', points: [] })).toBeNull();
  });

  it('命中最近绘制（上层）的笔画', () => {
    const data: InkData = { strokes: [stroke([[0, 0], [10, 10]]), stroke([[20, 20], [30, 30]])] };
    expect(hitStroke(data, 25, 25)).toBe(1);
    expect(hitStroke(data, 5, 5)).toBe(0);
  });

  it('容差内算命中，远处不算', () => {
    const data: InkData = { strokes: [stroke([[10, 10], [20, 20]])] };
    expect(hitStroke(data, 10, 20, 4)).toBe(0);
    expect(hitStroke(data, 60, 60, 4)).toBe(-1);
  });
});

describe('贴图数据', () => {
  it('合法矩形可解析，非法返回 null', () => {
    expect(parseImageData(serializeImageData({ x: 1, y: 2, w: 30, h: 40 }))).toEqual({ x: 1, y: 2, w: 30, h: 40 });
    expect(parseImageData('{"x":1,"y":2,"w":0,"h":40}')).toBeNull();
    expect(parseImageData(null)).toBeNull();
  });

  it('越界矩形被夹回页内', () => {
    expect(clampImageRect({ x: -50, y: 500, w: 300, h: 300 }, 200, 600)).toEqual({ x: 0, y: 300, w: 200, h: 300 });
  });

  it('过小的贴图给最小尺寸', () => {
    const rect = clampImageRect({ x: 0, y: 0, w: 1, h: 1 }, 600, 800, 24);
    expect(rect.w).toBe(24);
    expect(rect.h).toBe(24);
  });

  it('默认贴图为页宽 40% 且居中，超高的按页高 60% 收', () => {
    const wide = defaultImageRect(600, 800, 1);
    expect(Math.round(wide.w)).toBe(240);
    expect(Math.round(wide.x)).toBe(180);

    const tall = defaultImageRect(600, 800, 0.2);
    expect(tall.h).toBeCloseTo(480, 5);
    expect(tall.w).toBeCloseTo(96, 5);
  });
});

describe('INK_TOOLS', () => {
  it('荧光笔比笔宽且半透明', () => {
    expect(INK_TOOLS.highlighter.width).toBeGreaterThan(INK_TOOLS.pen.width);
    expect(INK_TOOLS.highlighter.alpha).toBeLessThan(1);
  });
});

describe('笔的颜色与粗细（D-042）', () => {
  it('自选色与线宽可存可取', () => {
    const data: InkData = { strokes: [{ tool: 'pen', points: [{ x: 1, y: 2, p: 0.5 }], color: '#b23a2e', width: 3.6 }] };
    const back = parseInkData(serializeInkData(data));
    expect(back.strokes[0]).toEqual(data.strokes[0]);
  });

  it('旧数据没有 color/width 时回落到工具默认值', () => {
    const legacy = { tool: 'pen' as const, points: [{ x: 1, y: 2, p: 0.5 }] };
    expect(strokeColor(legacy)).toBe(INK_TOOLS.pen.color);
    expect(strokeWidth(legacy)).toBe(INK_TOOLS.pen.width);
    // 解析后也不该凭空补出字段，避免序列化把默认值写死进旧文件
    expect(parseInkData(JSON.stringify({ strokes: [legacy] })).strokes[0]).toEqual(legacy);
  });

  it('非法颜色被丢弃，线宽夹到 0.3–60', () => {
    const json = JSON.stringify({
      strokes: [
        { tool: 'pen', points: [{ x: 1, y: 2 }], color: 'red', width: 999 },
        { tool: 'pen', points: [{ x: 1, y: 2 }], color: '#B23A2E', width: 0.01 },
      ],
    });
    const [a, b] = parseInkData(json).strokes;
    expect(a!.color).toBeUndefined();
    expect(a!.width).toBe(60);
    expect(b!.color).toBe('#b23a2e');
    expect(b!.width).toBe(0.3);
  });

  it('荧光笔恒为半透明，笔为实色', () => {
    expect(strokeAlpha({ tool: 'highlighter', points: [] })).toBe(INK_TOOLS.highlighter.alpha);
    expect(strokeAlpha({ tool: 'pen', points: [], color: '#2f6f73' })).toBe(1);
  });

  it('橡皮半径随粗细增大，且不小于 3 点', () => {
    expect(eraserRadius(1.2)).toBeGreaterThanOrEqual(3);
    expect(eraserRadius(3.6)).toBeGreaterThan(eraserRadius(1.2));
  });
});

describe('eraseStrokes 按点擦除（D-043）', () => {
  /** 一条 y=10、x 从 0 到 20 的横线，点间距 2 */
  const line = (): InkStroke => stroke([[0, 10], [2, 10], [4, 10], [6, 10], [8, 10], [10, 10], [12, 10], [14, 10], [16, 10], [18, 10], [20, 10]]);

  it('擦中间 → 一笔裂成两段，两端保留', () => {
    const out = eraseStrokes([line()], [{ x: 10, y: 10 }], 2.5);
    expect(out).toHaveLength(2);
    // 半径 2.5：距 x=10 不超过 2.5 的点（8、10、12）都被擦掉
    expect(out[0]!.points[out[0]!.points.length - 1]!.x).toBe(6);
    expect(out[1]!.points[0]!.x).toBe(14);
  });

  it('擦过处确实没留下点', () => {
    const out = eraseStrokes([line()], [{ x: 0, y: 10 }, { x: 20, y: 10 }], 2.5);
    const xs = out.flatMap((s) => s.points.map((p) => p.x));
    expect(xs).not.toContain(0);
    expect(xs).not.toContain(20);
  });

  it('整笔扫过 → 整条消失', () => {
    const out = eraseStrokes([line()], [{ x: -5, y: 10 }, { x: 25, y: 10 }], 6);
    expect(out).toHaveLength(0);
  });

  it('没扫到时原样返回（引用不变，便于跳过写库）', () => {
    const input = [line()];
    const out = eraseStrokes(input, [{ x: 100, y: 100 }], 4);
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(input[0]);
  });

  it('空轨迹或零半径为无操作', () => {
    expect(eraseStrokes([line()], [], 4)).toHaveLength(1);
    expect(eraseStrokes([line()], [{ x: 10, y: 10 }], 0)).toHaveLength(1);
  });

  it('快拖也能擦到：按折线算距离，不只看落点', () => {
    // 只在两端各落一点，中间靠线段覆盖
    const out = eraseStrokes([line()], [{ x: 2, y: 14 }, { x: 18, y: 14 }], 5);
    expect(out).toHaveLength(0);
  });

  it('擦除后保留原笔的颜色与粗细', () => {
    const painted: InkStroke = { ...line(), color: '#b23a2e', width: 3.6 };
    const out = eraseStrokes([painted], [{ x: 10, y: 10 }], 2.5);
    expect(out).toHaveLength(2);
    for (const s of out) {
      expect(s.color).toBe('#b23a2e');
      expect(s.width).toBe(3.6);
      expect(s.tool).toBe('pen');
    }
  });

  it('只剩孤立单点的碎段被丢掉，不撒一地墨点', () => {
    const dotted = stroke([[0, 0], [2, 0], [4, 0]]);
    // 只擦掉中间一点，两侧各剩 1 点 → 都不该留下
    const out = eraseStrokes([dotted], [{ x: 2, y: 0 }], 1.5);
    expect(out).toHaveLength(0);
  });
});

describe('数位板压感（D-047）', () => {
  it('关闭压感时恒为 0.5，等价于等宽笔画', () => {
    expect(applyPressure(0, false)).toBe(0.5);
    expect(applyPressure(1, false)).toBe(0.5);
    expect(applyPressure(0.03, false)).toBe(0.5);
  });

  it('开启后 1 仍是 1，轻按被压得更细（gamma > 1）', () => {
    expect(applyPressure(1, true)).toBe(1);
    const light = applyPressure(0.2, true);
    expect(light).toBeLessThan(0.2);
    expect(light).toBeGreaterThan(PRESSURE_MIN);
  });

  it('按压力度单调：重按不会比轻按细', () => {
    const series = [0.1, 0.25, 0.5, 0.75, 1].map((v) => applyPressure(v, true));
    for (let i = 1; i < series.length; i++) expect(series[i]!).toBeGreaterThan(series[i - 1]!);
  });

  it('驱动报 0 / NaN / 负数时退回 0.5，不会画出消失的笔迹', () => {
    // 非有限值一律视为「驱动没给压感」，按鼠标处理
    for (const raw of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(applyPressure(raw, true)).toBe(0.5);
    }
  });

  it('极轻按也有下限，不至于断续成虚线', () => {
    expect(applyPressure(0.001, true)).toBe(PRESSURE_MIN);
  });

  it('悬停光标半径随线宽增大，最小 2.4 点', () => {
    expect(penCursorRadius(0.2)).toBe(2.4);
    expect(penCursorRadius(3.6)).toBeGreaterThan(penCursorRadius(1.2));
    expect(penCursorRadius(2.2)).toBeCloseTo(3.3, 5);
  });
});

describe('夜读色盘与压感曲线（B-017/B-034/B-035）', () => {
  it('夜读色盘的墨色是浅色，白纸是深色', () => {
    expect(inkDefaultColor(true)).not.toBe(inkDefaultColor(false));
    const night = inkColorsFor(true);
    expect(night).toHaveLength(6);
    expect(night[0]!.value).toMatch(/^#[0-9a-f]{6}$/);
    // 夜读「墨」亮度应明显高于纸面墨色
    const lum = (hex: string) => Number.parseInt(hex.slice(1, 3), 16) + Number.parseInt(hex.slice(3, 5), 16) + Number.parseInt(hex.slice(5, 7), 16);
    expect(lum(night[0]!.value)).toBeGreaterThan(lum(inkColorsFor(false)[0]!.value));
  });

  it('gamma 落在合法区间，越界被夹住', () => {
    expect(clampGamma(0.1)).toBe(PRESSURE_GAMMA_MIN);
    expect(clampGamma(9)).toBe(PRESSURE_GAMMA_MAX);
    expect(clampGamma(Number.NaN)).toBe(PRESSURE_GAMMA);
    expect(clampGamma(1.5)).toBe(1.5);
  });

  it('gamma 越大，同一压感画得越细', () => {
    const thin = applyPressure(0.5, true, 2.2);
    const thick = applyPressure(0.5, true, 0.9);
    expect(thin).toBeLessThan(thick);
    expect(applyPressure(0.5, false, 2.2)).toBe(0.5);
  });

  it('倾斜最多加成 35%，竖直下笔不加不减', () => {
    expect(tiltBoost(0, 0)).toBe(1);
    expect(tiltBoost(90, 0)).toBeCloseTo(1.35, 3);
    expect(tiltBoost(-40, 40)).toBeLessThanOrEqual(1.35);
  });
});

describe('橡皮过滤与贴图缩放（B-033/B-016）', () => {
  // 笔画点要够密：擦除按点删，稀疏的点之间擦不到（真实采样约 1.2 点一个）
  const line = Array.from({ length: 11 }, (_, i) => ({ x: 10 + i * 5, y: 10, p: 0.5 }));
  const strokes: InkStroke[] = [
    { tool: 'pen', points: line },
    { tool: 'highlighter', points: line },
  ];
  const trace = [{ x: 30, y: 10 }];

  it('默认擦所有（一笔裂成两段）；给过滤条件时只动那一类', () => {
    const all = eraseStrokes(strokes, trace, 6);
    expect(all).toHaveLength(4);

    const onlyPen = eraseStrokes(strokes, trace, 6, (s) => s.tool === 'pen');
    // 笔裂成 2 段 + 荧光整条保留
    expect(onlyPen).toHaveLength(3);
    expect(onlyPen.filter((s) => s.tool === 'highlighter')).toHaveLength(1);

    const onlyInk = eraseStrokes(strokes, trace, 6, (s) => s.tool === 'highlighter');
    expect(onlyInk).toHaveLength(3);
    expect(onlyInk.filter((s) => s.tool === 'pen')).toHaveLength(1);
  });

  it('右下角拖动按比例放大，且不出页', () => {
    const rect = { x: 10, y: 10, w: 100, h: 50 };
    const bigger = resizeImageRect(rect, 'se', 40, 0, 400, 300);
    expect(bigger.w).toBe(140);
    expect(bigger.h).toBe(70);
    const clamped = resizeImageRect(rect, 'se', 4000, 4000, 400, 300);
    expect(clamped.x + clamped.w).toBeLessThanOrEqual(400);
    expect(clamped.y + clamped.h).toBeLessThanOrEqual(300);
  });

  it('左上角拖动时左上角跟手、右下角不动', () => {
    const rect = { x: 100, y: 100, w: 100, h: 50 };
    const next = resizeImageRect(rect, 'nw', -20, -10, 600, 400);
    expect(next.w).toBeCloseTo(120, 3);
    expect(next.h).toBeGreaterThan(50);
    expect(next.x).toBeCloseTo(80, 3);
  });

  it('最小尺寸保护：怎么拖都不会缩到看不见', () => {
    const next = resizeImageRect({ x: 10, y: 10, w: 40, h: 20 }, 'se', -500, -500, 400, 300);
    expect(next.w).toBeGreaterThanOrEqual(24);
    expect(next.h).toBeGreaterThanOrEqual(24);
  });
});

describe('笔的不透明度、粗细与压感强度（D-087 / D-088）', () => {
  it('透明度随笔画走，旧数据仍按荧光半透明、笔实色', () => {
    const painted: InkStroke = { tool: 'pen', points: [{ x: 0, y: 0, p: 0.5 }], alpha: 0.35 };
    const back = parseInkData(serializeInkData({ strokes: [painted] })).strokes[0]!;
    expect(back.alpha).toBe(0.35);
    expect(strokeAlpha(back)).toBe(0.35);
    // 旧数据没有 alpha：荧光按工具默认，笔为实色
    expect(strokeAlpha({ tool: 'highlighter', points: [] })).toBe(INK_TOOLS.highlighter.alpha);
    expect(strokeAlpha({ tool: 'pen', points: [] })).toBe(1);
  });

  it('透明度下限：太低的读数被抬到可见范围，坏数据回默认', () => {
    expect(clampOpacity(0)).toBe(INK_OPACITY_MIN);
    expect(clampOpacity(Number.NaN)).toBe(INK_DEFAULT_OPACITY);
    expect(clampOpacity(0.456)).toBe(0.46);
    expect(parseInkData(JSON.stringify({ strokes: [{ tool: 'pen', points: [{ x: 1, y: 1 }], alpha: 0 }] })).strokes[0]!.alpha).toBe(0.02);
  });

  it('粗细是连续值，挡位只是参考点', () => {
    expect(clampInkWidth(0)).toBe(INK_WIDTH_MIN);
    expect(clampInkWidth(999)).toBe(INK_WIDTH_MAX);
    expect(clampInkWidth(Number.NaN)).toBe(INK_DEFAULT_WIDTH);
    expect(clampInkWidth(2.34)).toBe(2.3);
    for (const preset of INK_WIDTHS) expect(clampInkWidth(preset.value)).toBe(preset.value);
  });

  it('压感强度夹在 0.1–1，默认值明显强于旧固定值 0.55', () => {
    expect(clampStrength(0)).toBe(PRESSURE_STRENGTH_MIN);
    expect(clampStrength(9)).toBe(PRESSURE_STRENGTH_MAX);
    expect(clampStrength(Number.NaN)).toBe(PRESSURE_STRENGTH);
    expect(PRESSURE_STRENGTH).toBeGreaterThan(0.55);
  });
});

describe('橡皮轨迹预处理（D-089）', () => {
  const line = (): InkStroke => stroke([[0, 10], [2, 10], [4, 10], [6, 10], [8, 10], [10, 10], [12, 10], [14, 10], [16, 10], [18, 10], [20, 10]]);

  it('预处理后结果与直接擦除一致', () => {
    const trace = [{ x: 0, y: 10 }, { x: 6, y: 10 }, { x: 12, y: 10 }];
    const direct = eraseStrokes([line()], trace, 2.5);
    const prepared = eraseStrokesPrepared([line()], prepareErase(trace, 2.5));
    expect(prepared).toEqual(direct);
  });

  it('单点轨迹也能擦（鼠标按住不动就是这种情况）', () => {
    const out = eraseStrokesPrepared([line()], prepareErase([{ x: 10, y: 10 }], 2.5));
    expect(out).toHaveLength(2);
  });

  it('空轨迹与零半径为无操作', () => {
    expect(eraseStrokesPrepared([line()], prepareErase([], 4))).toHaveLength(1);
    expect(eraseStrokesPrepared([line()], prepareErase([{ x: 10, y: 10 }], 0))).toHaveLength(1);
  });

  it('包围盒外的笔画原样返回（引用不变）', () => {
    const far = stroke([[200, 200], [210, 200]]);
    const out = eraseStrokesPrepared([far], prepareErase([{ x: 0, y: 0 }], 3));
    expect(out[0]).toBe(far);
  });

  it('轨迹增长时增量重建仍与一次性擦除一致', () => {
    const trace = [{ x: 2, y: 10 }, { x: 6, y: 10 }, { x: 10, y: 10 }, { x: 14, y: 10 }];
    const whole = eraseStrokes([line()], trace, 2.5);
    // 逐段擦：每段都用同一份 prepared，结果应等价于整条轨迹
    let current: InkStroke[] = [line()];
    for (let i = 1; i < trace.length; i++) {
      current = eraseStrokesPrepared(current, prepareErase([trace[i - 1]!, trace[i]!], 2.5));
    }
    const xs = (list: InkStroke[]) => list.flatMap((s) => s.points.map((p) => p.x));
    expect(xs(current).sort()).toEqual(xs(whole).sort());
  });
});
