import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ANGLE_LABEL, ANGLES, OUTFIT_LABEL } from '@shared/constants';
import { makeError, StudioError, type AppError } from '@shared/errors';
import { assetUrl } from '@shared/ipc';
import type { AppInfo, Id, JobPhase, JobProgress, Project, ProjectSummary, ReviewStatus } from '@shared/types';

/**
 * T0 最小界面：只证明 window.api → IPC → 主进程 → 素材协议 → 事件推送整条链路是通的。
 * 正式工作台由 T1 实现，届时整体替换本文件。
 */

const PHASE_LABEL: Record<JobPhase, string> = {
  upload: '上传参考图',
  queued: '排队',
  encode: '编码',
  sample: '采样',
  decode: '解码',
  fetch: '取回结果',
};

const REVIEW_LABEL: Record<ReviewStatus, string> = {
  none: '尚无结果',
  pending: '待审核',
  approved: '已通过',
  needs_fix: '需返修',
};

const muted: CSSProperties = { color: '#646a73' };
const card: CSSProperties = {
  padding: 12,
  borderRadius: 8,
  background: '#ffffff',
  border: '1px solid #e5e6eb',
};
const imageStyle: CSSProperties = {
  display: 'block',
  height: 260,
  maxWidth: 200,
  objectFit: 'contain',
  background: '#f4f5f7',
  borderRadius: 4,
};

function toAppError(err: unknown): AppError {
  if (err instanceof StudioError) return err.appError;
  return makeError('UNKNOWN', err instanceof Error ? err.message : String(err));
}

function describeProgress(progress: JobProgress): string {
  const step = progress.phase === 'sample' ? ` ${progress.step}/${progress.steps}` : '';
  return `候选 ${progress.candidate}/${progress.candidates} · ${PHASE_LABEL[progress.phase]}${step}`;
}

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

function Figure({ title, src, testId, note }: { title: string; src: string | null; testId?: string; note?: string }) {
  return (
    <figure style={{ ...card, margin: 0 }}>
      {src ? (
        <img src={src} alt={title} data-testid={testId} style={imageStyle} />
      ) : (
        <div style={{ ...imageStyle, width: 160, display: 'grid', placeItems: 'center', ...muted }}>暂无图片</div>
      )}
      <figcaption style={{ marginTop: 8, fontSize: 13 }}>
        {title}
        {note ? <span style={{ marginLeft: 6, ...muted }}>{note}</span> : null}
      </figcaption>
    </figure>
  );
}

type Failure = { title: string; error: AppError };

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [jobId, setJobId] = useState<Id | null>(null);
  const [lastProgress, setLastProgress] = useState<{ jobId: Id; progress: JobProgress } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let alive = true;
    const fail = (title: string) => (err: unknown) => {
      if (alive) setFailure({ title, error: toAppError(err) });
    };
    window.api.app.info().then((value) => {
      if (alive) setInfo(value);
    }, fail('读取程序信息失败'));
    window.api.projects
      .list()
      .then(async (list) => {
        if (!alive) return;
        setProjects(list);
        const first = list[0];
        if (!first) return;
        const opened = await window.api.projects.open(first.id);
        if (alive) setProject(opened);
      })
      .catch(fail('读取任务失败'));

    const offList = window.api.on('projects:listChanged', ({ projects: next }) => setProjects(next));
    const offProject = window.api.on('project:changed', ({ project: next }) =>
      setProject((current) => (current && current.id === next.id ? next : current)),
    );
    const offProgress = window.api.on('job:progress', ({ jobId: id, progress }) => setLastProgress({ jobId: id, progress }));
    return () => {
      alive = false;
      offList();
      offProject();
      offProgress();
    };
  }, []);

  const job = project && jobId ? project.jobs[jobId] : undefined;
  const jobActive = job?.status === 'queued' || job?.status === 'preparing' || job?.status === 'running';

  let genStatus = '';
  if (submitting) genStatus = '正在提交…';
  else if (job?.status === 'done') genStatus = `背面已完成：生成 ${job.resultIds.length} 张结果，已设为待审核`;
  else if (job?.status === 'failed') genStatus = `背面生成失败：${job.error?.message ?? '未知错误'}`;
  else if (job?.status === 'canceled') genStatus = '背面生成已取消';
  else if (jobId && lastProgress?.jobId === jobId) genStatus = `背面生成中：${describeProgress(lastProgress.progress)}`;
  else if (jobId) genStatus = '背面已进入队列，等待开始…';

  async function generateBack(): Promise<void> {
    if (!project) return;
    setSubmitting(true);
    setFailure(null);
    try {
      const jobs = await window.api.generation.enqueue(project.id, { kind: 'fitting', angles: ['back'], candidates: 1 });
      setJobId(jobs[0]?.id ?? null);
    } catch (err) {
      setFailure({ title: '模拟生成失败', error: toAppError(err) });
    } finally {
      setSubmitting(false);
    }
  }

  const resultSrc = (p: Project, angle: (typeof ANGLES)[number]): string | null => {
    const id = p.angles[angle].selectedResultId;
    const result = id ? p.results[id] : undefined;
    return result ? assetUrl(p.id, result.assetId, 'full') : null;
  };
  const modelFront = project?.model.views.front.assetId ?? null;

  return (
    <main
      style={{
        padding: 32,
        color: '#1f2329',
        fontFamily: '"Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif',
      }}
    >
      <header style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 600 }}>服装换装工作台</h1>
        {info?.demo ? (
          <span
            data-testid="demo-badge"
            style={{ padding: '2px 10px', borderRadius: 999, background: '#fff7e6', color: '#d46b08', fontSize: 13 }}
          >
            演示模式
          </span>
        ) : null}
      </header>

      {info ? (
        <Line>
          版本 {info.version} · 数据契约 v{info.contractVersion}
        </Line>
      ) : (
        <Line>正在读取程序信息…</Line>
      )}

      {failure ? <ErrorNotice title={failure.title} error={failure.error} /> : null}

      {projects ? (
        <section style={{ marginTop: 16 }}>
          <div>
            任务数量：<span data-testid="project-count">{projects.length}</span>
          </div>
          <ul style={{ margin: '8px 0 0', paddingLeft: 20 }}>
            {projects.map((p) => (
              <li key={p.id}>
                {p.name}
                <span style={{ marginLeft: 6, ...muted }}>{OUTFIT_LABEL[p.outfitType]}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Line>正在读取任务列表…</Line>
      )}

      {project ? (
        <section style={{ marginTop: 20 }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>已打开：{project.name}</h2>
          <div style={{ display: 'flex', gap: 12, marginTop: 12, flexWrap: 'wrap' }}>
            <Figure
              title="模特正面"
              testId="demo-thumb"
              src={modelFront ? assetUrl(project.id, modelFront, 'thumb') : null}
            />
            {ANGLES.map((angle) => (
              <Figure
                key={angle}
                title={`${ANGLE_LABEL[angle]}结果`}
                testId={`result-${angle}`}
                src={resultSrc(project, angle)}
                note={REVIEW_LABEL[project.angles[angle].review]}
              />
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 16 }}>
            <button
              type="button"
              onClick={() => void generateBack()}
              disabled={submitting || jobActive}
              style={{ padding: '6px 16px', fontSize: 14 }}
            >
              模拟生成背面
            </button>
            <span data-testid="gen-status" style={muted}>
              {genStatus}
            </span>
          </div>
        </section>
      ) : null}
    </main>
  );
}
