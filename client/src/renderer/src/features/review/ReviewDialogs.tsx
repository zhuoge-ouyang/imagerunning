import { useState } from 'react';
import { ANGLE_LABEL } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type { Angle, JobSpec, Project } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import type { Failure } from '../../state/workbench';
import { staleReasons } from './reviewState';
import styles from './review.module.css';

interface ReviewDialogProps {
  project: Project;
  angle: Angle;
  busy: boolean;
  close: () => void;
  failure: Failure | null;
}

export function RepairDialog({ project, angle, failure, busy, close, onConfirm }: ReviewDialogProps & {
  onConfirm: (note: string) => void;
}) {
  const state = project.angles[angle];
  const [note, setNote] = useState(state.reviewNote);
  return <Dialog title={ANGLE_LABEL[angle] + ' · 标记需返修'} close={close} footer={<>
    <Button onClick={close}>取消</Button>
    <Button variant="primary" disabled={busy || !state.selectedResultId} onClick={() => onConfirm(note.trim())}>标记需返修</Button>
  </>}>
    <label className={styles.repairNote}>返修备注（选填）
      <textarea autoFocus rows={4} value={note} onChange={(event) => setNote(event.currentTarget.value)} />
    </label>
    {failure && <ErrorNotice {...failure} />}
  </Dialog>;
}

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
const seconds = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

export function VersionHistory({ project, angle, failure, busy, close, current, demo, onChoose }: ReviewDialogProps & {
  current?: JobSpec;
  demo: boolean;
  onChoose: (id: string) => void;
}) {
  const results = Object.values(project.results)
    .filter((result) => result.kind === 'fitting' && result.angle === angle)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return <Dialog title={ANGLE_LABEL[angle] + '版本历史'} close={close}>
    <div className={styles.history}>
      {failure && <ErrorNotice {...failure} />}
      <ul>{results.map((result) => {
        const selected = result.id === project.angles[angle].selectedResultId;
        const stale = staleReasons(result, project.jobs[result.jobId]?.spec, current, demo).length > 0;
        return <li key={result.id}>
          <Button disabled={busy} aria-pressed={selected} onClick={() => onChoose(result.id)}>
            <img src={assetUrl(project.id, result.assetId)} alt="" />
            <span>
              <strong>候选 {result.candidateIndex + 1}{selected && ' · 当前选中'}</strong>
              <time dateTime={result.createdAt}>{dateTime.format(new Date(result.createdAt))}</time>
              <small>种子 {result.seed} · {seconds.format(result.durationMs / 1000)} 秒</small>
              <small>{!current ? '暂无法核对变更' : stale ? '已变更' : '未变更'}</small>
            </span>
          </Button>
        </li>;
      })}</ul>
    </div>
  </Dialog>;
}
