import { Check, Image as ImageIcon, Maximize2, RotateCcw } from 'lucide-react';
import { ANGLE_LABEL } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type { Angle, AngleReadiness, AngleState, Id, JobInput, JobPhase, JobProgress, JobSpec, QueueItem, Result } from '@shared/types';
import { Badge, Button, IconButton, ProgressBar } from '../../components/controls';
import styles from './review.module.css';

const phaseLabel: Record<JobPhase, string> = {
  upload: '上传参考图', queued: '排队', encode: '编码', sample: '采样', decode: '解码', fetch: '取回结果',
};
const reviewLabel = { none: '未生成', pending: '待审核', approved: '已通过', needs_fix: '需返修' } as const;

function progressValue(progress: JobProgress | null) {
  if (!progress || progress.phase !== 'sample' || progress.steps < 1 || progress.candidates < 1) return undefined;
  return (progress.candidate - 1 + progress.step / progress.steps) / progress.candidates;
}

function changedRefs(saved: JobInput[], current: JobInput[]) {
  // T0's seeded results have placeholder hashes. Their stored Picture assignments are authoritative.
  return saved.length !== current.length || saved.some((item, index) => {
    const next = current[index];
    return item.key !== next.key || item.picture !== next.picture || item.assetId !== next.assetId ||
      item.role !== next.role || item.mirrored !== next.mirrored;
  });
}

interface PreviewProps {
  projectId: Id;
  angle: Angle;
  active: boolean;
  angleState: AngleState;
  readiness?: AngleReadiness;
  result?: Result;
  resultSpec?: JobSpec;
  candidates: Result[];
  preview?: JobSpec;
  job?: QueueItem;
  onSelect: () => void;
  onCandidate: (id: Id) => void;
  onApprove: () => void;
  onRegenerate: () => void;
  onCancel: (id: Id) => void;
  onCompare: () => void;
}

export function PreviewCard({ projectId, angle, active, angleState, readiness, result, resultSpec, candidates, preview, job,
  onSelect, onCandidate, onApprove, onRegenerate, onCancel, onCompare }: PreviewProps) {
  const label = ANGLE_LABEL[angle];
  const running = job && job.status !== 'queued';
  const status = job ? (running ? '生成中' : '排队') : angleState.enabled ? reviewLabel[angleState.review] : '已关闭';
  const tone = job ? 'blue' : angleState.review === 'approved' && angleState.enabled ? 'green' :
    angleState.review === 'needs_fix' && angleState.enabled ? 'amber' : 'neutral';
  const inputs = resultSpec?.inputs ?? preview?.inputs ?? [];
  const hasChanges = readiness?.warnings.some(({ code }) => code === 'STALE_RESULT') ||
    (resultSpec && preview && changedRefs(resultSpec.inputs, preview.inputs));

  return <article className={styles.card} data-active={active} aria-label={`${label}预览`} data-testid={`card-${angle}`}>
    <button type="button" className={styles.picture} aria-pressed={active} onClick={onSelect}
      aria-label={`选中${label}`} onDoubleClick={onCompare}>
      {result ? <img src={assetUrl(projectId, result.assetId, 'full')} alt={`${label}成片`} data-testid={`result-${angle}`} />
        : <span className={styles.missing}><ImageIcon size={53} strokeWidth={1.35} aria-hidden="true" />
          {angleState.enabled ? `待生成${label}试穿图` : `${label}已关闭`}</span>}
    </button>
    <div className={styles.info}>
      <div className={styles.heading}>
        <span />
        <h2>{label}</h2>
        <IconButton label={`对照${label}`} onClick={onCompare}><Maximize2 size={14} /></IconButton>
      </div>
      {candidates.length > 1 && <div className={styles.candidates} aria-label="候选结果">
        {candidates.map((item) => <button key={item.id} type="button" aria-label={`候选 ${item.candidateIndex + 1}`}
          title={`候选 ${item.candidateIndex + 1}`} aria-pressed={item.id === result?.id} onClick={() => onCandidate(item.id)} />)}
      </div>}
      <div className={styles.actions}>
        <Badge tone={tone}>{status}</Badge>
        {job && <Button variant="text" onClick={() => onCancel(job.jobId)}>取消</Button>}
        {!job && result && angleState.enabled && <div className={styles.reviewActions}>
          <Button variant="text" disabled={angleState.review === 'approved'} onClick={onApprove}><Check size={15} />通过</Button>
          <Button variant="text" disabled={!readiness?.ready} title={readiness?.blockers.map(({ message }) => message).join('\n')}
            onClick={onRegenerate}><RotateCcw size={15} />重做此图</Button>
        </div>}
      </div>
      {running && <div className={styles.progressRow}>
        <ProgressBar value={progressValue(job.progress)} label={`${label}生成进度`} />
        {job.progress && <small>{phaseLabel[job.progress.phase]} {job.progress.phase === 'sample' && `${job.progress.step}/${job.progress.steps}`}
          {job.progress.candidates > 1 && ` · 候选 ${job.progress.candidate}/${job.progress.candidates}`}</small>}
      </div>}
      <div className={styles.refRow}>
        {inputs.length > 0 && <span title={inputs.map(({ picture, label }) => `P${picture} · ${label}`).join('\n')}>
          本图参考 {inputs.map(({ picture }) => `P${picture}`).join(' · ')}
        </span>}
        {hasChanges && result && <Badge tone="amber">参考已变更</Badge>}
        {(result ? result.inferred : preview?.inferred) && <Badge tone="amber">含推断</Badge>}
      </div>
    </div>
  </article>;
}
