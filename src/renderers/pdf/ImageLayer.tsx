/**
 * 贴图层：把图片贴在页面上（PDF 点空间定位），可拖动、可缩放、可删除。
 * 绘制工具激活时让出指针，避免与笔迹抢事件。
 *
 * 缩放（B-016）：四角各一个小方块，拖角改尺寸，默认锁长宽比（按 Shift 自由）；
 * 文件丢失时仍留占位，并给「重选」入口（B-020）——换盘之后图不该只剩一个空框。
 */
import { useEffect, useRef, useState } from 'react';
import { getPlatform } from '../../platform';
import { clampImageRect, parseImageData, resizeImageRect, type ImageRect, type Overlay } from '../../core/overlays';

interface Props {
  pageWidth: number;
  pageHeight: number;
  images: readonly Overlay[];
  interactive: boolean;
  onMove: (id: string, rect: ImageRect) => void;
  onResize: (id: string, rect: ImageRect) => void;
  onRemove: (id: string) => void;
  /** 重新指定文件（B-020） */
  onReplace: (id: string, file: File) => void;
}

type Handle = 'nw' | 'ne' | 'sw' | 'se';

const HANDLES: Handle[] = ['nw', 'ne', 'sw', 'se'];

function ImageItem({
  overlay,
  pageWidth,
  pageHeight,
  interactive,
  onMove,
  onResize,
  onRemove,
  onReplace,
}: {
  overlay: Overlay;
  pageWidth: number;
  pageHeight: number;
  interactive: boolean;
  onMove: (id: string, rect: ImageRect) => void;
  onResize: (id: string, rect: ImageRect) => void;
  onRemove: (id: string) => void;
  onReplace: (id: string, file: File) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  /** 拖动/缩放期间用本地矩形，避免每一帧都等 store 回写 */
  const [draft, setDraft] = useState<ImageRect | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rect = draft ?? parseImageData(overlay.dataJson);

  useEffect(() => {
    let alive = true;
    setUrl(null);
    void getPlatform()
      .then((platform) => platform.overlayImageUrl(overlay))
      .then((next) => {
        if (alive) setUrl(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [overlay]);

  if (!rect) return null;

  const box = {
    left: `${(rect.x / pageWidth) * 100}%`,
    top: `${(rect.y / pageHeight) * 100}%`,
    width: `${(rect.w / pageWidth) * 100}%`,
    height: `${(rect.h / pageHeight) * 100}%`,
  };

  const startDrag = (e: React.PointerEvent) => {
    if (!interactive) return;
    e.preventDefault();
    e.stopPropagation();
    const host = (e.currentTarget as HTMLElement).offsetParent as HTMLElement | null;
    if (!host) return;
    const hostBox = host.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY, rect };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);

    const move = (ev: PointerEvent) => {
      const dx = ((ev.clientX - from.x) / hostBox.width) * pageWidth;
      const dy = ((ev.clientY - from.y) / hostBox.height) * pageHeight;
      setDraft(
        clampImageRect(
          { x: from.rect.x + dx, y: from.rect.y + dy, w: from.rect.w, h: from.rect.h },
          pageWidth,
          pageHeight,
        ),
      );
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDraft((current) => {
        if (current) onMove(overlay.id, current);
        return null;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (handle: Handle) => (e: React.PointerEvent) => {
    if (!interactive) return;
    e.preventDefault();
    e.stopPropagation();
    const host = (e.currentTarget as HTMLElement).closest('.pdf-page') as HTMLElement | null;
    if (!host) return;
    const hostBox = host.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY, rect };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = ((ev.clientX - from.x) / hostBox.width) * pageWidth;
      const dy = ((ev.clientY - from.y) / hostBox.height) * pageHeight;
      setDraft(resizeImageRect(from.rect, handle, dx, dy, pageWidth, pageHeight, ev.shiftKey));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDraft((current) => {
        if (current) onResize(overlay.id, current);
        return null;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (!url) {
    return (
      <div className="image-overlay image-overlay--missing" style={box} title="贴图文件丢失">
        <span className="image-overlay__lost">贴图文件丢失</span>
        <div className="image-overlay__actions">
          <button
            type="button"
            className="image-overlay__pick"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => fileRef.current?.click()}
          >
            重选
          </button>
          <button type="button" className="image-overlay__del" onClick={() => onRemove(overlay.id)}>×</button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onReplace(overlay.id, file);
          }}
        />
      </div>
    );
  }

  return (
    <div
      className={`image-overlay${interactive ? ' image-overlay--movable' : ''}`}
      style={box}
      onPointerDown={startDrag}
    >
      <img src={url} alt="贴图" draggable={false} />
      {interactive && (
        <>
          <button
            type="button"
            className="image-overlay__del"
            title="删除贴图"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onRemove(overlay.id)}
          >
            ×
          </button>
          {HANDLES.map((handle) => (
            <span
              key={handle}
              className={`image-overlay__handle image-overlay__handle--${handle}`}
              role="presentation"
              onPointerDown={startResize(handle)}
            />
          ))}
        </>
      )}
    </div>
  );
}

export function ImageLayer({ pageWidth, pageHeight, images, interactive, onMove, onResize, onRemove, onReplace }: Props) {
  if (images.length === 0) return null;
  return (
    <div className="image-layer">
      {images.map((overlay) => (
        <ImageItem
          key={overlay.id}
          overlay={overlay}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          interactive={interactive}
          onMove={onMove}
          onResize={onResize}
          onRemove={onRemove}
          onReplace={onReplace}
        />
      ))}
    </div>
  );
}
