import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Play, Power, RefreshCw, RotateCcw, Video } from 'lucide-react';
import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type {
  Angle,
  AppSettings,
  CloudMachinePhase,
  CloudMachineStatus,
  Project,
  Sha256,
  VideoJob,
} from '@shared/types';
import { Badge, Button, Dialog, ErrorNotice, ProgressBar } from '../../components/controls';
import { reportFailure, useWorkbench, type Failure } from '../../state/workbench';
import { selectedResult } from '../review/reviewState';
import styles from './cloudVideo.module.css';

interface FrameChoice {
  assetId: Sha256;
  angle: Angle | null;
  label: string;
}

const PHASE_LABEL: Record<CloudMachinePhase, { text: string; tone: 'neutral' | 'green' | 'blue' | 'amber' }> = {
  stopped: { text: '已关机（0 计费）', tone: 'neutral' },
  starting: { text: '开机申请显卡中', tone: 'blue' },
  bootstrapping: { text: '部署模型与隧道中', tone: 'blue' },
  ready: { text: '已开机就绪（计费中）', tone: 'green' },
  busy: { text: '云端渲染视频中', tone: 'blue' },
  stopping: { text: '关机释放显卡中', tone: 'amber' },
  restarting: { text: '重启服务中', tone: 'amber' },
  error: { text: '机器异常', tone: 'amber' },
};

const JOB_STATUS_BADGE: Record<VideoJob['status'], { text: string; tone: 'neutral' | 'green' | 'blue' | 'amber' }> = {
  queued: { text: '排队中', tone: 'neutral' },
  starting_machine: { text: '自动开机中', tone: 'blue' },
  uploading: { text: '上传首帧', tone: 'blue' },
  running: { text: '渲染中', tone: 'blue' },
  downloading: { text: '下载视频', tone: 'blue' },
  done: { text: '已完成', tone: 'green' },
  failed: { text: '失败', tone: 'amber' },
  canceled: { text: '已取消', tone: 'neutral' },
};

const SIZE_PRESETS = [
  { id: '768x1152', label: '竖屏 2:3 · 768×1152（适合服装展示）', width: 768, height: 1152 },
  { id: '1152x768', label: '横屏 3:2 · 1152×768', width: 1152, height: 768 },
  { id: '768x768', label: '方图 1:1 · 768×768', width: 768, height: 768 },
] as const;

const DEFAULT_VIDEO_PROMPT =
  '模特自然微笑着缓慢转身展示身上穿着的服装，衣摆与面料随动作自然垂坠摆动，柔和影棚自然光，轻柔舒缓的时尚背景音乐，镜头微微推进，人物面容与服装细节全程保持一致。';

function formatRemaining(targetIso: string | null, nowMs: number): string | null {
  if (!targetIso) return null;
  const diffSec = Math.max(0, Math.ceil((Date.parse(targetIso) - nowMs) / 1000));
  if (!Number.isFinite(diffSec)) return null;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return mins > 0 ? `${mins} 分 ${String(secs).padStart(2, '0')} 秒` : `${secs} 秒`;
}

export function CloudVideoDialog({
  project,
  initialAngle,
  settings,
  machine,
  jobs,
  failure,
  demo,
  close,
}: {
  project: Project | null;
  initialAngle: Angle | null;
  settings: AppSettings;
  machine: CloudMachineStatus | null;
  jobs: VideoJob[];
  failure: Failure | null;
  demo: boolean;
  close: () => void;
}) {
  const frames = useMemo<FrameChoice[]>(() => {
    if (!project) return [];
    const list: FrameChoice[] = [];
    const seen = new Set<string>();
    for (const angle of ANGLES) {
      const res = selectedResult(project, angle);
      if (res && !seen.has(res.assetId)) {
        seen.add(res.assetId);
        list.push({ assetId: res.assetId, angle, label: `${ANGLE_LABEL[angle]}试穿成片` });
      }
    }
    for (const angle of ANGLES) {
      const slot = project.model.views[angle];
      if (slot.assetId && !seen.has(slot.assetId)) {
        seen.add(slot.assetId);
        list.push({ assetId: slot.assetId, angle, label: `模特${ANGLE_LABEL[angle]}底图` });
      }
    }
    return list;
  }, [project]);

  const initialFrame = useMemo(() => {
    if (initialAngle) {
      const hit = frames.find((f) => f.angle === initialAngle);
      if (hit) return hit;
    }
    return frames[0] ?? null;
  }, [frames, initialAngle]);

  const [selectedAssetId, setSelectedAssetId] = useState<Sha256 | null>(initialFrame?.assetId ?? null);
  const [prompt, setPrompt] = useState(DEFAULT_VIDEO_PROMPT);
  const [sizeKey, setSizeKey] = useState<string>(
    `${settings.cloudVideo.defaultWidth}x${settings.cloudVideo.defaultHeight}`,
  );
  const [length, setLength] = useState<number>(settings.cloudVideo.defaultLength);
  const [steps, setSteps] = useState<number>(settings.cloudVideo.defaultSteps);
  const [opBusy, setOpBusy] = useState(false);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [authCode, setAuthCode] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!selectedAssetId && initialFrame) setSelectedAssetId(initialFrame.assetId);
  }, [initialFrame, selectedAssetId]);

  useEffect(() => {
    if (!demo) {
      void window.api.video.refresh().catch(() => undefined);
    }
  }, [demo]);

  useEffect(() => {
    if (!machine?.idleShutdownAt) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [machine?.idleShutdownAt]);

  async function runOp(title: string, action: () => Promise<void>) {
    if (opBusy) return;
    useWorkbench.setState({ failure: null });
    setOpBusy(true);
    try {
      await action();
    } catch (error) {
      reportFailure(title, error);
    } finally {
      setOpBusy(false);
    }
  }

  const phase = machine?.phase ?? 'stopped';
  const badge = PHASE_LABEL[phase];
  const isTransitioning = phase === 'starting' || phase === 'bootstrapping' || phase === 'stopping' || phase === 'restarting';
  const isOnline = phase === 'ready' || phase === 'busy';
  const countdownText = formatRemaining(machine?.idleShutdownAt ?? null, nowMs);
  const selectedFrame = frames.find((f) => f.assetId === selectedAssetId) ?? frames[0] ?? null;
  const projectJobs = project ? jobs.filter((j) => j.projectId === project.id) : jobs;

  function submitVideo() {
    if (!project || !selectedFrame || !prompt.trim()) return;
    const preset = SIZE_PRESETS.find((item) => item.id === sizeKey) ?? SIZE_PRESETS[0];
    void runOp('提交云端视频任务失败', async () => {
      await window.api.video.enqueue({
        projectId: project.id,
        sourceAssetId: selectedFrame.assetId,
        angle: selectedFrame.angle,
        sourceLabel: selectedFrame.label,
        prompt: prompt.trim(),
        width: preset.width,
        height: preset.height,
        length,
        steps,
      });
    });
  }

  return <Dialog title="云端图生视频 · PRO 6000 自动管家" close={close} wide>
    <div className={styles.layout}>
      <section className={styles.machineCard} aria-label="云端机器状态与控制">
        <div className={styles.machineTop}>
          <div className={styles.machineTitle}>
            <Video size={18} />
            <h3>云端 GPU 机器（{settings.cloudVideo.gpu}）</h3>
            <Badge tone={badge.tone}>{badge.text}</Badge>
            {countdownText && <span className={styles.countdown}>空闲自动关机倒计时：{countdownText}</span>}
          </div>
          <Button disabled={opBusy} onClick={() => void runOp('刷新云端状态失败', async () => { await window.api.video.refresh(); })}>
            <RefreshCw size={15} />刷新状态与余额
          </Button>
        </div>

        <div className={styles.metaRow}>
          <span>状态：<strong>{machine?.message ?? '未检测'}</strong></span>
          {machine?.gpuDeviceName && (
            <span>显卡：<strong>{machine.gpuDeviceName}{machine.gpuVramGB ? ` (${machine.gpuVramGB} GB)` : ''}</strong></span>
          )}
          {machine?.auth?.authenticated && (
            <span>谷歌账号：<strong>{machine.auth.email ?? '已授权'}</strong></span>
          )}
          {machine?.usage && (
            <span>
              算力余额：<strong>{machine.usage.balance.toFixed(2)}</strong> 单位 ·
              实时消耗：<strong>{machine.usage.rateHourly.toFixed(2)}/时</strong> ·
              在线机器：<strong>{machine.usage.activeAssignments} 台</strong>
            </span>
          )}
          <span>
            自动省钱策略：<strong>
              {settings.cloudVideo.autoStartOnTask ? '有任务自动开机' : '手动开机'} ·
              {settings.cloudVideo.idleShutdownMinutes === 0
                ? ' 跑完立即自动关机'
                : ` 空闲 ${settings.cloudVideo.idleShutdownMinutes} 分钟自动关机`}
            </strong>
          </span>
        </div>

        {!demo && !settings.cloudVideo.manualComfyUrl && machine?.auth?.authenticated === false && (
          <div className={styles.authBox}>
            <strong>首次使用需授权一次谷歌 Colab 账号（之后自动记住）</strong>
            <div className={styles.actions}>
              <Button disabled={opBusy} onClick={() => void runOp('获取谷歌授权链接失败', async () => {
                const res = await window.api.video.beginAuth();
                setAuthUrl(res.authUrl);
              })}>获取谷歌授权链接</Button>
              {authUrl && <a href={authUrl} target="_blank" rel="noreferrer">在浏览器打开授权页</a>}
            </div>
            {authUrl && <>
              <input className={styles.authUrl} readOnly value={authUrl} onFocus={(e) => e.currentTarget.select()} />
              <div className={styles.authRow}>
                <input
                  value={authCode}
                  onChange={(e) => setAuthCode(e.currentTarget.value)}
                  placeholder="粘贴谷歌页面给出的授权码"
                />
                <Button variant="primary" disabled={opBusy || !authCode.trim()} onClick={() => void runOp('完成谷歌授权失败', async () => {
                  await window.api.video.completeAuth(authCode.trim());
                  setAuthUrl(null);
                  setAuthCode('');
                })}>完成登录</Button>
              </div>
            </>}
          </div>
        )}

        <div className={styles.actions}>
          <Button variant="primary" disabled={opBusy || isTransitioning || isOnline}
            onClick={() => void runOp('云端开机失败', async () => { await window.api.video.startMachine(); })}>
            <Play size={15} />手动开机（{settings.cloudVideo.gpu}）
          </Button>
          <Button disabled={opBusy || isTransitioning || !isOnline}
            onClick={() => void runOp('快速重启服务失败', async () => { await window.api.video.restartMachine('kernel'); })}>
            <RotateCcw size={15} />快速重启服务
          </Button>
          <Button disabled={opBusy || isTransitioning || phase === 'stopped'}
            onClick={() => void runOp('换机重启失败', async () => { await window.api.video.restartMachine('vm'); })}>
            换机重开
          </Button>
          <Button disabled={opBusy || isTransitioning || phase === 'stopped'}
            onClick={() => void runOp('云端关机失败', async () => { await window.api.video.stopMachine(); })}>
            <Power size={15} />立即关机（停扣费）
          </Button>
        </div>

        {machine?.lastError && <ErrorNotice title="云端机器提示" error={machine.lastError} />}
        {machine && machine.logs.length > 0 && (
          <details>
            <summary>查看云端部署与控制日志（{machine.logs.length} 条）</summary>
            <pre className={styles.logs}>{machine.logs.join('\n')}</pre>
          </details>
        )}
      </section>

      <section className={styles.composer} aria-label="新建云端图生视频任务">
        <h3>新建图生视频任务（MiniMax-H3 满血有声版）</h3>
        {!project ? (
          <p className={styles.jobPrompt}>请先打开一个任务并生成或导入图片。</p>
        ) : frames.length === 0 ? (
          <p className={styles.jobPrompt}>当前任务还没有可用图片，请先生成试穿图或导入模特底图。</p>
        ) : <>
          <div>
            <small style={{ color: 'var(--muted)', display: 'block', marginBottom: 6 }}>选择首帧图片：</small>
            <div className={styles.framePicker}>
              {frames.map((frame) => (
                <button
                  key={frame.assetId}
                  type="button"
                  className={styles.frameOption}
                  aria-pressed={selectedFrame?.assetId === frame.assetId}
                  onClick={() => setSelectedAssetId(frame.assetId)}
                >
                  <img src={assetUrl(project.id, frame.assetId, 'thumb')} alt="" />
                  <span>{frame.label}</span>
                </button>
              ))}
            </div>
          </div>

          <textarea
            className={styles.promptInput}
            value={prompt}
            onChange={(e) => setPrompt(e.currentTarget.value)}
            placeholder="描述动作、镜头运镜与环境音效（支持中英文）"
          />

          <div className={styles.paramGrid}>
            <label className={styles.paramField}>
              <span>视频画幅</span>
              <select value={sizeKey} onChange={(e) => setSizeKey(e.currentTarget.value)}>
                {SIZE_PRESETS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <label className={styles.paramField}>
              <span>视频时长</span>
              <select value={String(length)} onChange={(e) => setLength(Number(e.currentTarget.value))}>
                <option value="124">约 5 秒（124 帧 · 推荐）</option>
                <option value="76">约 3 秒（76 帧 · 更快）</option>
              </select>
            </label>
            <label className={styles.paramField}>
              <span>采样步数</span>
              <select value={String(steps)} onChange={(e) => setSteps(Number(e.currentTarget.value))}>
                <option value="8">8 步 Turbo（高画质 · 推荐）</option>
                <option value="4">4 步 Turbo（极速试稿）</option>
              </select>
            </label>
          </div>

          <div className={styles.actions}>
            <Button variant="primary" disabled={opBusy || !selectedFrame || !prompt.trim()} onClick={submitVideo}>
              <Video size={16} />加入队列并生成视频
            </Button>
            <small style={{ color: 'var(--muted)' }}>
              {isOnline
                ? '云端 PRO 6000 已就绪，提交后立即开始渲染（约 1 分钟/条）'
                : '机器未开：提交后将自动开机 → 部署 → 生成 → 队列空后自动关机'}
            </small>
          </div>
        </>}
      </section>

      <section className={styles.jobsSection} aria-label="视频队列与成片">
        <div className={styles.jobsHead}>
          <h3>视频任务队列与成片（{projectJobs.length}）</h3>
          {project && (
            <Button onClick={() => void runOp('打开视频目录失败', () => window.api.video.openVideoFolder(project.id))}>
              <FolderOpen size={15} />打开视频文件夹
            </Button>
          )}
        </div>
        {projectJobs.length === 0 ? (
          <p className={styles.jobPrompt}>暂无视频任务。挑一张换好装的试穿图，点上面按钮即可自动开机出片。</p>
        ) : (
          <div className={styles.jobList}>
            {projectJobs.map((job) => {
              const st = JOB_STATUS_BADGE[job.status];
              const active = job.status === 'queued' || job.status === 'starting_machine' ||
                job.status === 'uploading' || job.status === 'running' || job.status === 'downloading';
              return (
                <article key={job.id} className={styles.jobCard}>
                  <div className={styles.jobTop}>
                    <div>
                      <strong>{job.sourceLabel}</strong>
                      <small style={{ color: 'var(--muted)', marginLeft: 8 }}>
                        {job.width}×{job.height} · {job.steps}步 · {job.phaseText}
                        {job.durationMs ? ` · 耗时 ${Math.round(job.durationMs / 1000)} 秒` : ''}
                      </small>
                    </div>
                    <div className={styles.actions}>
                      <Badge tone={st.tone}>{st.text}</Badge>
                      {active && (
                        <Button variant="text" onClick={() => void runOp('取消视频任务失败', () => window.api.video.cancelJob(job.id))}>
                          取消
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className={styles.jobPrompt}>{job.prompt}</p>
                  {active && <ProgressBar value={job.progress ?? undefined} label="视频生成进度" />}
                  {job.error && <ErrorNotice title="视频生成出错" error={job.error} />}
                  {job.status === 'done' && job.videoUrl && (
                    <video className={styles.videoPlayer} controls playsInline src={job.videoUrl} />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {failure && <ErrorNotice {...failure} />}
    </div>
  </Dialog>;
}
