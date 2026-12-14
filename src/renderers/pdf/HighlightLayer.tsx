/**
 * 高亮层：把批注锚点的矩形画在当前页上（缩放无关，统一乘以 scale）。
 * 文字批注 = 着色 + 角标（○ △ □）；页批注 = 页角折角；节/书批注不在页内绘制。
 */
import { useMemo } from 'react';
import { parseAnchor, rectsOnPage } from '../../core/anchor';
import { categoryMeta, type Annotation } from '../../core/annotations';

interface Props {
  annotations: readonly Annotation[];
  pageNumber: number;
  scale: number;
  activeId: string | null;
  onOpen: (annotation: Annotation) => void;
}

function withAlpha(hex: string, alpha: number): string {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface PageHighlight {
  annotation: Annotation;
  rects: { x0: number; y0: number; x1: number; y1: number }[];
}

/** 取出落在指定页的文字批注及其矩形（归一化坐标）；跨页批注按页取对应那一段 */
function highlightsForPage(annotations: readonly Annotation[], pageNumber: number): PageHighlight[] {
  const out: PageHighlight[] = [];
  for (const annotation of annotations) {
    const anchor = parseAnchor(annotation.anchorJson);
    if (!anchor || anchor.kind !== 'pdf') continue;
    const rects = rectsOnPage(anchor, pageNumber);
    if (rects.length === 0) continue;
    out.push({ annotation, rects });
  }
  return out;
}

export function HighlightLayer({ annotations, pageNumber, scale, activeId, onOpen }: Props) {
  const highlights = useMemo(() => highlightsForPage(annotations, pageNumber), [annotations, pageNumber]);

  return (
    <div className="highlight-layer">
      {highlights.map(({ annotation, rects }) => {
        const meta = categoryMeta(annotation.category);
        const active = annotation.id === activeId;
        const mark = rects[rects.length - 1]!;
        return (
          <div key={annotation.id} className={`highlight${active ? ' highlight--active' : ''}`} data-ann-id={annotation.id}>
            {rects.map((r, i) => (
              <div
                key={i}
                className="highlight__rect"
                style={{
                  left: r.x0 * scale,
                  top: r.y0 * scale,
                  width: (r.x1 - r.x0) * scale,
                  height: (r.y1 - r.y0) * scale,
                  background: withAlpha(meta.color, active ? 0.34 : 0.2),
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(annotation);
                }}
                title={annotation.quoteText || meta.label}
              />
            ))}
            <button
              type="button"
              className="highlight__mark"
              style={{
                left: mark.x1 * scale + 2,
                top: mark.y0 * scale - 6,
                color: meta.color,
                borderColor: withAlpha(meta.color, 0.6),
              }}
              onClick={(e) => {
                e.stopPropagation();
                onOpen(annotation);
              }}
              title={`${meta.label}（${annotation.quoteText.slice(0, 12)}）`}
            >
              {meta.mark}
            </button>
          </div>
        );
      })}
    </div>
  );
}
