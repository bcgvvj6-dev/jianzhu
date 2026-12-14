import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { Home } from './home/Home';
import { Reader } from './reader/Reader';
import { runBack } from '../core/backStack';
import { getPlatform } from '../platform';

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="notice notice--error notice--page">
          <p>程序遇到错误：{this.state.error.message}</p>
          <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
            重试
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

type View = 'home' | 'reader';

function Shell() {
  const [view, setView] = useState<View>('home');
  const [bootError, setBootError] = useState<string | null>(null);
  const viewRef = useRef<View>('home');

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    getPlatform().catch((err: unknown) => setBootError(err instanceof Error ? err.message : String(err)));
  }, []);

  // Android 返回键：先关最上面那层浮层（对话框 / 菜单 / 侧栏 / 选区菜单），
  // 再阅读器 → 书架；已在书架且没有浮层才交给系统退出应用
  useEffect(() => {
    let off: (() => void) | null = null;
    let disposed = false;
    void getPlatform()
      .then((platform) => {
        const unlisten = platform.onBackButton(() => {
          if (runBack()) return true;
          if (viewRef.current === 'reader') {
            setView('home');
            return true;
          }
          return false;
        });
        if (disposed) unlisten();
        else off = unlisten;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  if (bootError) {
    return (
      <div className="app-shell">
        <div className="notice notice--error notice--page">初始化存储失败：{bootError}</div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {view === 'home' ? <Home onOpenReader={() => setView('reader')} /> : <Reader onBack={() => setView('home')} />}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <Shell />
    </ErrorBoundary>
  );
}
