import { Columns2, Grid2X2, ListChecks, Move, SlidersHorizontal, ZoomIn } from 'lucide-react';
import { ANGLE_LABEL } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type { Angle, JobSpec, Project } from '@shared/types';
import { useState } from 'react';
import { Button } from '../../components/controls';
import styles from './review.module.css';

const checklist = { person: '人物一致', garment: '服装还原', consistency: '三视角一致', artifacts: '瑕疵检查' } as const;

export function Comparison({ project, angle, preview }: { project: Project; angle: Angle; preview?: JobSpec }) {
  const [columnCount, setColumnCount] = useState(3);
  const [showChecklist, setShowChecklist] = useState(false);
  const state = project.angles[angle];
  const result = state.selectedResultId ? project.results[state.selectedResultId] : undefined;
  const job = result ? project.jobs[result.jobId] : undefined;
  const references = job?.spec.inputs ?? preview?.inputs ?? [];
  const alternate = job?.resultIds.find((id) => id !== result?.id);
  const model = references.find(({ role }) => role === 'model_base')?.assetId ?? project.model.views[angle].assetId;
  const garments = references.filter(({ role }) => role !== 'model_base');
  const columns = [
    { label: `${ANGLE_LABEL[angle]}成片`, ids: [result?.assetId] },
    { label: '模特底图', ids: [model] },
    { label: '服装参考', ids: garments.map(({ assetId }) => assetId) },
    { label: '其他候选', ids: [alternate ? project.results[alternate]?.assetId : undefined] },
  ];

  return <div className={styles.comparison}>
    <div className={styles.toolbar}>
      {[2, 3, 4].map((count) => <Button key={count} aria-pressed={columnCount === count}
        variant={columnCount === count ? 'outline' : 'secondary'} onClick={() => setColumnCount(count)}>
        {count === 4 ? <Grid2X2 size={16} /> : <Columns2 size={16} />}{count} 栏
      </Button>)}
      <div className={styles.toolbarGroup} title="对照操作由审核工作包接入">
        <Button disabled><ZoomIn size={16} />同步缩放</Button>
        <Button disabled><Move size={16} />同步平移</Button>
        <Button disabled><SlidersHorizontal size={16} />滑块对比</Button>
      </div>
      <Button aria-pressed={showChecklist} onClick={() => setShowChecklist(!showChecklist)}><ListChecks size={16} />审核清单</Button>
    </div>
    {showChecklist && <ul className={styles.checklist}>
      {Object.entries(checklist).map(([id, label]) => {
        const value = state.checklist[id as keyof typeof checklist];
        return <li key={id}>{label} · {value === null ? '待检查' : value ? '通过' : '需复核'}</li>;
      })}
    </ul>}
    <div className={styles.columns} data-columns={columnCount}>
      {columns.slice(0, columnCount).map(({ label, ids }) => {
        const images = ids.filter((id): id is string => Boolean(id));
        return <figure key={label}><figcaption>{label}</figcaption>
          <div>{images.length ? images.map((id, index) => <img key={`${id}-${index}`}
            src={assetUrl(project.id, id, 'full')} alt={`${label}${images.length > 1 ? ` ${index + 1}` : ''}`} />) : <span>暂无图片</span>}</div>
        </figure>;
      })}
    </div>
  </div>;
}
