import { useEffect, useState, type ReactNode } from 'react';
import { makeError, StudioError, type AppError } from '@shared/errors';
import type { AppInfo, ProjectSummary } from '@shared/types';

/** T0 第 2 段占位界面：验证 window.api → IPC → 主进程门面整条链路，后续替换为正式工作台 */

type Loadable<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; error: AppError };

function toAppError(err: unknown): AppError {
  if (err instanceof StudioError) return err.appError;
  return makeError('UNKNOWN', err instanceof Error ? err.message : String(err));
}

/** 挂载时调用一次 load，返回加载状态 */
function useLoad<T>(load: () => Promise<T>): Loadable<T> {
  const [state, setState] = useState<Loadable<T>>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    load().then(
      (value) => {
        if (alive) setState({ status: 'ok', value });
      },
      (err: unknown) => {
        if (alive) setState({ status: 'error', error: toAppError(err) });
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

const muted = { color: '#646a73' } as const;

function Line({ children }: { children: ReactNode }) {
  return <p style={{ marginTop: 12, marginBottom: 0, ...muted }}>{children}</p>;
}

function ErrorNotice({ title, error }: { title: string; error: AppError }) {
  return (
    <div
      role="alert"
      style={{ marginTop: 12, padding: '10px 12px', borderRadius: 6, background: '#fff1f0', border: '1px solid #ffccc7' }}
    >
      <div style={{ fontWeight: 600 }}>
        {title}：{error.message}
      </div>
      <div style={{ marginTop: 4, ...muted }}>{error.recovery}</div>
      {error.detail ? (
        <details style={{ marginTop: 4, fontSize: 12, ...muted }}>
          <summary>技术细节</summary>
          <pre style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{error.detail}</pre>
        </details>
      ) : null}
    </div>
  );
}

export function App() {
  const info = useLoad<AppInfo>(() => window.api.app.info());
  const projects = useLoad<ProjectSummary[]>(() => window.api.projects.list());

  return (
    <main
      style={{
        padding: 32,
        color: '#1f2329',
        fontFamily: '"Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif',
      }}
    >
      <h1 style={{ margin: 0, fontSize: 24, fontWeight: 600 }}>服装换装工作台</h1>

      {info.status === 'loading' && <Line>正在读取程序信息…</Line>}
      {info.status === 'ok' && (
        <Line>
          版本 {info.value.version} · 数据契约 v{info.value.contractVersion} · 演示模式：
          {info.value.demo ? '是' : '否'}
        </Line>
      )}
      {info.status === 'error' && <ErrorNotice title="读取程序信息失败" error={info.error} />}

      {projects.status === 'loading' && <Line>正在读取任务列表…</Line>}
      {projects.status === 'ok' && <Line>任务数量：{projects.value.length}</Line>}
      {projects.status === 'error' && <ErrorNotice title="读取任务列表失败" error={projects.error} />}
    </main>
  );
}
