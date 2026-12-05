import { useState } from 'react';
import { Check, History, Image as ImageIcon, Maximize2, RotateCcw, Video } from 'lucide-react';
import { ANGLE_LABEL } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type { Angle, AngleReadiness, AngleState, Id, JobPhase, JobProgress, JobSpec, QueueItem, Result, StaleReason } from '@shared/types';
import { Badge, Button, IconButton, ProgressBar } from '../../components/controls';
import { reportFailure } from '../../state/workbench';
import styles from './review.module.css';

const phaseLabel: Record<JobPhase, string> = {
  upload: '上传参考图', queued: '排队', encode: '编码', sample: '采样', decode: '解码', fetch: '取回结果',
};
const reviewLabel = { none: '未生成', pending: '待审核', approved: '已通过', needs_fix: '需返修' } as const;

function progressValue(progress: JobProgress | null) {
  if (!progress || progress.phase !== 'sample' || progress.steps < 1 || progress.candidates < 1) return undefined;
  return (progress.candidate - 1 + progress.step / progress.steps) / progress.candidates;
}

const staleLabels: Record<StaleReason, [string, string]> = {
  refs: ['参考已变更', '当前参考图、顺序、角色或镜像与生成时不同。'],
  prompt: ['提示词已改', '当前最终提示词与生成时不同。'],
  settings: ['设置已改', '当前出片尺寸、工作流或模型设置与生成时不同。'],
};

interface PreviewProps {
  projectId: Id;
  angle: Angle;
  active: boolean;
  angleState: AngleState;
  readiness?: AngleReadiness;
  result?: Result;
  resultSpec?: JobSpec;
  candidates: Result[];
  busy: boolean;
  stale: StaleReason[];
  frontReference?: { included: boolean; available: boolean; onChange: (include: boolean) => void };
  preview?: JobSpec;
  job?: QueueItem;
  onSelect: () => void;
  onCandidate: (id: Id) => void;
  onApprove: () => void;
  onRegenerate: () => void;
  onRepair: () => void;
  onHistory: () => void;
  onCancel: (id: Id) => void;
  onCompare: () => void;
  onMakeVideo?: () => void;
}

export function PreviewCard({ projectId, angle, active, angleState, readiness, result, resultSpec, candidates, preview, job,
  busy, stale, frontReference, onSelect, onCandidate, onApprove, onRegenerate, onRepair, onHistory, onCancel, onCompare, onMakeVideo }: PreviewProps) {
  const [changingAngle, setChangingAngle] = useState(false);
  const label = ANGLE_LABEL[angle];
  const running = job && job.status !== 'queued';
  const status = job ? (running ? '生成中' : '排队') : angleState.enabled ? reviewLabel[angleState.review] : '已关闭';
  const tone = job ? 'blue' : angleState.review === 'approved' && angleState.enabled ? 'green' :
    angleState.review === 'needs_fix' && angleState.enabled ? 'amber' : 'neutral';
  const inputs = resultSpec?.inputs ?? preview?.inputs ?? [];

  async function changeEnabled(enabled: boolean) {
    setChangingAngle(true);
    try {
      await window.api.edit.apply(projectId, { type: 'setAngleEnabled', angle, enabled });
    } catch (error) {
      reportFailure('切换出片角度失败', error);
    } finally {
      setChangingAngle(false);
    }
  }

  return <article className={styles.card} data-active={active} aria-label={`${label}预览`} data-testid={`card-${angle}`}>
    <button type="button" className={styles.picture} aria-pressed={active} onClick={onSelect}
      aria-label={`选中${label}`} onDoubleClick={onCompare} onKeyDown={(event) => {
        if (event.key === ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
          event.preventDefault();
          if (!event.repeat) onCompare();
        }
      }}>
      {result ? <img src={assetUrl(projectId, result.assetId, 'full')} alt={`${label}成片`} data-testid={`result-${angle}`} />
        : <span className={styles.missing}><ImageIcon size={53} strokeWidth={1.35} aria-hidden="true" />
          {angleState.enabled ? `待生成${label}试穿图` : `${label}已关闭`}</span>}
    </button>
    <div className={styles.info}>
      <div className={styles.heading}>
        <IconButton label={`${label}版本历史`} disabled={!result} onClick={onHistory}><History size={15} /></IconButton>
        <div className={styles.headingMain}>
          <h2>{label}</h2>
          <label className={styles.angleSwitch}>
            <input type="checkbox" role="switch" checked={angleState.enabled} disabled={busy || changingAngle || !!job}
              onChange={(event) => void changeEnabled(event.currentTarget.checked)} />
            出这个角度
          </label>
        </div>
        <IconButton label={`对照${label}`} onClick={onCompare}><Maximize2 size={14} /></IconButton>
      </div>
      {candidates.length > 1 && <div className={styles.candidates} aria-label="候选结果">
        {candidates.map((item) => <button key={item.id} type="button" aria-label={`候选 ${item.candidateIndex + 1}`}
          title={`候选 ${item.candidateIndex + 1}`} disabled={busy} aria-pressed={item.id === result?.id} onClick={() => onCandidate(item.id)} />)}
      </div>}
      <div className={styles.actions}>
        <Badge tone={tone}>{status}</Badge>
        {job && <Button variant="text" disabled={busy} onClick={() => onCancel(job.jobId)}>取消</Button>}
        {!job && result && angleState.enabled && <div className={styles.reviewActions}>
          <Button variant="text" disabled={busy || angleState.review === 'approved'} onClick={onApprove}><Check size={15} />通过</Button>
          <Button variant="text" disabled={busy} onClick={onRepair}>{angleState.review === 'needs_fix' ? '编辑备注' : '需返修'}</Button>
          <Button variant="text" disabled={busy || !readiness?.ready} title={readiness?.blockers.map(({ message }) => message).join('\n')}
            onClick={onRegenerate}><RotateCcw size={15} />重做此图</Button>
          {onMakeVideo && <Button variant="text" disabled={busy} title="以这张试穿成片作为首帧，调用云端 PRO 6000 生成有声视频"
            onClick={onMakeVideo}><Video size={15} />生视频</Button>}
        </div>}
      </div>
      {angleState.review === 'needs_fix' && angleState.reviewNote && (
        <p className={styles.note} title={angleState.reviewNote}>{angleState.reviewNote}</p>
      )}
      {running && <div className={styles.progressRow}>
        <ProgressBar value={progressValue(job.progress)} label={`${label}生成进度`} />
        {job.progress && <small>{phaseLabel[job.progress.phase]} {job.progress.phase === 'sample' && `${job.progress.step}/${job.progress.steps}`}
          {job.progress.candidates > 1 && ` · 候选 ${job.progress.candidate}/${job.progress.candidates}`}</small>}
      </div>}
      <div className={styles.refRow}>
        {inputs.length > 0 && <span title={inputs.map(({ picture, label }) => `P${picture} · ${label}`).join('\n')}>
          本图参考 {inputs.map(({ picture }) => `P${picture}`).join(' · ')}
        </span>}
        {stale.map((reason) => <span key={reason} title={staleLabels[reason][1]}>
          <Badge tone="amber">{staleLabels[reason][0]}</Badge>
        </span>)}
        {(result ? result.inferred : preview?.inferred) && <span title="生成输入包含 AI 补图或文字描述，请核对推断出的细节。"><Badge tone="amber">含推断</Badge></span>}
      </div>
      {frontReference && <div className={styles.consistency}>
        <label title="每张约多 10–26 秒，可能带一点背景纹理；适合背面颜色或饰件和正面对不上时返修">
          <input type="checkbox" role="switch" checked={frontReference.included} disabled={busy || !frontReference.available}
            onChange={(event) => frontReference.onChange(event.currentTarget.checked)} />
          加入已通过的正面成片
        </label>
        {frontReference.included && !frontReference.available && <small>正面未通过，暂不生效</small>}
      </div>}
    </div>
  </article>;
}
