/**
 * 同步设置（P4 / 方案 §9）：WebDAV 地址、账号、密码、自动同步。
 *
 * 密码去向：Tauri 下进系统钥匙串（Windows 凭据管理 / macOS Keychain），
 * 只有「本次请求」会把它交给 Rust；浏览器开发回退退化成 localStorage，
 * 所以那行提示必须写明 —— 别让人以为开发页的存储也是安全的。
 *
 * 这里只管配置与手动触发；「什么时候自动跑」由 Home 的挂载与可见性变化驱动。
 */
import { useEffect, useState } from 'react';
import { getPlatform } from '../../platform';
import {
  EMPTY_CONFIG,
  loadConfig,
  lastSyncAt,
  runSync,
  saveConfig,
  testConnection,
  type SyncConfig,
} from '../sync/engine';

interface Props {
  onClose: () => void;
  /** 同步成功且确实拉回了东西时通知外部重读书架 */
  onApplied?: () => void;
}

const timeText = (at: number | null): string =>
  at === null
    ? '还没同步过'
    : new Date(at).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

export function SyncDialog({ onClose, onApplied }: Props) {
  const [config, setConfig] = useState<SyncConfig>(EMPTY_CONFIG);
  const [password, setPassword] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [deviceId, setDeviceId] = useState('');
  const [lastAt, setLastAt] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'test' | 'save' | 'sync'>('');

  useEffect(() => {
    let alive = true;
    void (async () => {
      const platform = await getPlatform();
      const [{ config: cfg, hasPassword: hp }, at, id] = await Promise.all([
        loadConfig(platform),
        lastSyncAt(platform),
        platform.getSyncValue('device_id'),
      ]);
      if (!alive) return;
      setConfig(cfg);
      setHasPassword(hp);
      setLastAt(at);
      setDeviceId(id ?? '');
    })();
    return () => {
      alive = false;
    };
  }, []);

  const persist = async (patch: Partial<SyncConfig>, pass?: string | null) => {
    const platform = await getPlatform();
    const next = { ...config, ...patch };
    setConfig(next);
    await saveConfig(platform, next, pass);
    const hp = await platform.secretGet('password');
    setHasPassword(typeof hp === 'string' && hp !== '');
    const id = await platform.getSyncValue('device_id');
    setDeviceId(id ?? '');
  };

  const doTest = async () => {
    setBusy('test');
    setError('');
    setStatus('');
    try {
      const platform = await getPlatform();
      if (password !== '' || !hasPassword) await saveConfig(platform, config, password);
      const res = await testConnection(platform, config, password);
      if (res.ok) setStatus(res.message);
      else setError(res.message);
    } finally {
      setBusy('');
    }
  };

  const doSync = async () => {
    setBusy('sync');
    setError('');
    setStatus('同步中…');
    try {
      const platform = await getPlatform();
      if (password !== '' || !hasPassword) await saveConfig(platform, config, password);
      const out = await runSync(platform, config, password);
      if (out.ok) {
        setStatus(out.message);
        setLastAt(await lastSyncAt(platform));
        if (out.pulled > 0) onApplied?.();
      } else {
        setError(out.message);
        setStatus('');
      }
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="meta-dialog" role="dialog" aria-label="同步设置">
      <div className="meta-dialog__box">
        <header className="meta-dialog__bar">
          <span className="meta-dialog__title">同步</span>
          <button type="button" className="btn btn--ghost" onClick={onClose}>关闭</button>
        </header>

        <div className="meta-dialog__body">
          <label className="meta-dialog__field">
            <span>WebDAV 地址</span>
            <input
              className="input"
              type="url"
              value={config.url}
              placeholder="https://dav.jianguoyun.com/dav/笺注"
              onChange={(e) => setConfig({ ...config, url: e.target.value })}
            />
          </label>
          <label className="meta-dialog__field">
            <span>账号</span>
            <input
              className="input"
              type="text"
              value={config.username}
              autoComplete="username"
              onChange={(e) => setConfig({ ...config, username: e.target.value })}
            />
          </label>
          <label className="meta-dialog__field">
            <span>密码</span>
            <input
              className="input"
              type="password"
              value={password}
              autoComplete="current-password"
              placeholder={hasPassword ? '已存入系统钥匙串，留空则不修改' : '应用专用密码'}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label className="sync-dialog__check">
            <input
              type="checkbox"
              checked={config.auto}
              onChange={(e) => void persist({ auto: e.target.checked })}
            />
            <span>启动与回到前台时自动同步</span>
          </label>

          <p className="meta-dialog__note">
            同步的是批注、笔记与补字，<strong>不包括书籍原件</strong>（原件同步还没做，见 B-093）。
            密码只交给系统钥匙串，不进数据库、不进日志。
          </p>
          <p className="sync-dialog__meta">
            设备号 <code>{deviceId ? deviceId.slice(0, 12) : '——'}</code> · 上次同步 {timeText(lastAt)}
          </p>

          {(status || error) && (
            <p className={`sync-dialog__status${error ? ' sync-dialog__status--error' : ''}`} role="status">
              {error || status}
            </p>
          )}
        </div>

        <footer className="meta-dialog__foot">
          <span className="meta-dialog__hint">先测连接，再同步</span>
          <button type="button" className="btn" onClick={() => void doTest()} disabled={busy !== ''}>
            {busy === 'test' ? '测试中…' : '测试连接'}
          </button>
          <button type="button" className="btn" onClick={() => void persist({}).then(() => setStatus('已保存'))} disabled={busy !== ''}>
            保存
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void doSync()} disabled={busy !== '' || !config.url.trim()}>
            {busy === 'sync' ? '同步中…' : '立即同步'}
          </button>
        </footer>
      </div>
    </div>
  );
}
