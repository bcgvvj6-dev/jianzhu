import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  VERTICAL_KEYS,
  ZOOM_MAX,
  ZOOM_MIN,
  describeKeySpec,
  makeKeySpec,
  parseKeySpec,
  type ReaderSettings,
} from '../../core/settings';
import { stepZoom, ZOOM_STEP_FACTOR } from '../../core/gesture/zoom';
import type { DocumentRecord } from '../../platform';
import { APP_THEMES, loadAppTheme, setAppTheme, type AppTheme } from '../theme';
import { useLibrary } from '../store';

interface Props {
  doc: DocumentRecord;
  settings: ReaderSettings;
  onClose: () => void;
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="settings__row">
      <div className="settings__label">
        {label}
        {hint && <span className="settings__hint">{hint}</span>}
      </div>
      <div className="settings__control">{children}</div>
    </div>
  );
}

function Seg<T extends string>({ value, options, onChange, compact }: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  /** 三个以上选项且文案较长时收紧内边距，避免挤成两行 */
  compact?: boolean;
}) {
  return (
    <div className={`seg${compact ? ' seg--compact' : ''}`}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`seg__btn${o.value === value ? ' seg__btn--on' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SettingsPanel({ doc, settings, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const isPdf = doc.format === 'pdf';
  const saveSettings = useLibrary((s) => s.updateSettings);
  const docId = doc.id;
  /** 录制自定义快捷键（B-042）：点上之后下一次按键即生效 */
  const [listening, setListening] = useState(false);
  const [appTheme, setAppThemeState] = useState<AppTheme>(() => loadAppTheme());
  const isCustom = parseKeySpec(settings.verticalKey) !== null;

  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setListening(false);
        return;
      }
      const spec = makeKeySpec(e);
      if (!spec) return; // 只按了修饰键，继续等真键
      setListening(false);
      void saveSettings(docId, { verticalKey: spec });
    };
    // 捕获阶段拦下，别让阅读器的翻页/识字快捷键先吃掉这次按键
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [listening, saveSettings, docId]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const update = (patch: Partial<ReaderSettings>) => {
    void useLibrary.getState().updateSettings(doc.id, patch);
  };

  return (
    <div className="settings" ref={ref} role="dialog" aria-label="阅读设置">
      <div className="settings__head">
        <span className="settings__title">阅读设置</span>
        <span className="settings__scope">仅本书生效</span>
      </div>

      <Row label="翻页方式">
        <Seg
          value={settings.mode}
          options={[{ value: 'paged', label: '左右翻页' }, { value: 'scroll', label: '上下滚动' }]}
          onChange={(mode) => update({ mode })}
        />
      </Row>

      {isPdf && (
        <Row
          label="页面排布"
          hint={settings.mode === 'paged' ? '摊开如书，一次翻两页' : '两页并排，纵向连读'}
        >
          <Seg
            value={settings.spread ? 'spread' : 'single'}
            options={[{ value: 'single', label: '单页' }, { value: 'spread', label: '对开双页' }]}
            onChange={(value) => update({ spread: value === 'spread' })}
          />
        </Row>
      )}

      <Row label="阅读方向" hint="右起用于古籍">
        <Seg
          value={settings.direction}
          options={[{ value: 'ltr', label: '左起' }, { value: 'rtl', label: '右起' }]}
          onChange={(direction) => update({ direction })}
        />
      </Row>

      <Row label="纸色">
        <Seg
          value={settings.theme}
          options={[{ value: 'paper', label: '宣纸' }, { value: 'night', label: '夜读' }]}
          onChange={(theme) => update({ theme })}
        />
      </Row>

      {/* 界面主题：整站（书架 / 顶栏 / 菜单）生效，与上面只管本书的纸色分开 */}
      <Row
        label="界面主题"
        hint={settings.theme === 'night' ? '本书已开夜读，界面暂时随之为深色；离开本书后恢复' : '书架与菜单，不含正文纸色'}
      >
        <Seg
          compact
          value={appTheme}
          options={APP_THEMES.map((t) => ({ value: t.value, label: t.label }))}
          onChange={(value) => {
            setAppTheme(value);
            setAppThemeState(value);
          }}
        />
      </Row>

      <Row label="缩放" hint="适宽为 100%">
        <div className="stepper">
          <button
            type="button"
            className="btn"
            onClick={() => update({ zoom: stepZoom(settings.zoom, -1, ZOOM_MIN, ZOOM_MAX) })}
            aria-label="缩小"
          >
            −
          </button>
          <button
            type="button"
            className="stepper__value stepper__value--btn"
            onClick={() => update({ zoom: 100 })}
            title="回到适宽"
          >
            {settings.zoom}%
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => update({ zoom: stepZoom(settings.zoom, 1, ZOOM_MIN, ZOOM_MAX) })}
            aria-label="放大"
          >
            ＋
          </button>
        </div>
      </Row>

      <Row label="文字方向" hint={isPdf ? '自动：按页面几何判定；竖排按列选择，自右向左' : 'DOCX 无几何可判，选「竖排」才重排为竖栏'}>
        <Seg
          value={settings.vertical}
          options={[
            { value: 'auto', label: '自动' },
            { value: 'on', label: '竖排' },
            { value: 'off', label: '横排' },
          ]}
          onChange={(value) => update({ vertical: value })}
        />
      </Row>

      <Row label="竖排快捷键" hint={listening ? '按任意键（可带 Ctrl/Alt）…' : '单击即切；拖选不触发'}>
        <div className="key-pick">
          <Seg
            compact
            value={isCustom ? 'custom' : settings.verticalKey}
            options={[
              ...VERTICAL_KEYS.map((k) => ({ value: k.value as string, label: k.label })),
              { value: 'custom', label: isCustom ? describeKeySpec(settings.verticalKey) : '自定义' },
            ]}
            onChange={(value) => {
              if (value === 'custom') {
                setListening(true);
                return;
              }
              setListening(false);
              update({ verticalKey: value as typeof settings.verticalKey });
            }}
          />
          {listening && <span className="key-pick__hint">等待按键…按 Esc 取消</span>}
        </div>
      </Row>

      {!isPdf && (
        <>
          <Row label="正文字号" hint="磅">
            <input
              type="range"
              min={12}
              max={48}
              value={settings.fontSize}
              onChange={(e) => update({ fontSize: Number(e.target.value) })}
            />
            <span className="stepper__value">{settings.fontSize}</span>
          </Row>
          <Row label="行距" hint="倍">
            <input
              type="range"
              min={1.2}
              max={3}
              step={0.1}
              value={settings.lineHeight}
              onChange={(e) => update({ lineHeight: Number(e.target.value) })}
            />
            <span className="stepper__value">{settings.lineHeight.toFixed(1)}</span>
          </Row>
        </>
      )}

      <div className="settings__foot">
        缩放 {ZOOM_MIN}%–{ZOOM_MAX}%，每格 ×{ZOOM_STEP_FACTOR}（仅 PDF）；Ctrl+= / Ctrl+- / Ctrl+0 同效
      </div>
    </div>
  );
}
