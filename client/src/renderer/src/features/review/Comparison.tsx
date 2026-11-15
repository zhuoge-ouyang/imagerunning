import { Columns2, Grid2X2, ListChecks, SlidersHorizontal } from 'lucide-react';
import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type { Angle, Id, Project, ReviewChecklist, Sha256 } from '@shared/types';
import { useEffect, useState, type PointerEvent } from 'react';
import { Button, ErrorNotice } from '../../components/controls';
import type { Failure } from '../../state/workbench';
import { ComparisonColumns, type ImageChoice } from './ComparisonColumns';
import { selectedResult } from './reviewState';
import styles from './review.module.css';

const checklist = [
  ['person', '人物一致', '脸、发型、体型、站姿'],
  ['garment', '服装还原', '轮廓、腰线、衣长、颜色、面料纹理、五金'],
  ['consistency', '三视角一致', '正、侧、背的颜色、结构与饰件'],
  ['artifacts', '瑕疵检查', '手部、背景、伪影'],
] as const;

function imageChoices(project: Project, angle: Angle): ImageChoice[] {
  const result = selectedResult(project, angle);
  const base = project.model.views[angle];
  const garments = project.garments.map(({ id, name, views }) => ({
    key: id,
    label: project.garments.length > 1 ? '服装参考 · ' + name : '服装参考',
    assetId: views[angle].assetId,
    mirrored: views[angle].mirrored,
  }));
  const alternatives = (result ? project.jobs[result.jobId]?.resultIds ?? [] : [])
    .filter((id) => id !== result?.id)
    .flatMap((id) => {
      const candidate = project.results[id];
      return candidate ? [{ key: id, label: '其他候选 · 第 ' + (candidate.candidateIndex + 1) + ' 张', assetId: candidate.assetId }] : [];
    });
  return [
    { key: 'result', label: ANGLE_LABEL[angle] + '成片', assetId: result?.assetId },
    { key: 'model', label: '模特底图', assetId: base.assetId, mirrored: base.mirrored },
    ...garments,
    ...(alternatives.length ? alternatives : [{ key: 'other', label: '其他候选' }]),
  ];
}

function ImageSlider({ projectId, resultId, model }: { projectId: Id; resultId?: Sha256 | null; model: ImageChoice }) {
  const [split, setSplit] = useState(50);
  function adjust(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    setSplit(Math.max(0, Math.min(100, 100 * (event.clientX - box.left) / box.width)));
  }
  if (!resultId || !model.assetId) return <p className={styles.sliderEmpty}>当前角度需要成片和模特底图才能使用滑块。</p>;
  return <div className={styles.slider}>
    <div className={styles.sliderImage} onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      adjust(event);
    }} onPointerMove={(event) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) adjust(event);
    }}>
      <img src={assetUrl(projectId, model.assetId, 'full')} alt="模特底图" data-mirrored={model.mirrored} draggable={false} />
      <img src={assetUrl(projectId, resultId, 'full')} alt="成片" draggable={false}
        style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }} />
      <span className={styles.sliderLine} aria-hidden="true" style={{ left: split + '%' }}><SlidersHorizontal size={17} /></span>
    </div>
    <div className={styles.sliderLabels}>
      <span>成片</span>
      <input type="range" min={0} max={100} value={split} aria-label="成片与模特底图分隔位置"
        onChange={(event) => setSplit(event.currentTarget.valueAsNumber)} />
      <span>模特底图</span>
    </div>
  </div>;
}

export function Comparison({ project, angle, busy, failure, onAngle, onCheck }: {
  project: Project;
  angle: Angle;
  busy: boolean;
  failure: Failure | null;
  onAngle: (angle: Angle) => void;
  onCheck: (item: keyof ReviewChecklist, checked: boolean) => void;
}) {
  const [count, setCount] = useState(3);
  const [slider, setSlider] = useState(false);
  const [showChecklist, setShowChecklist] = useState(false);
  const state = project.angles[angle];
  const choices = imageChoices(project, angle);
  const [result, model] = choices;

  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
          (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]'))) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const offset = event.key === 'ArrowRight' ? 1 : ANGLES.length - 1;
      event.preventDefault();
      onAngle(ANGLES[(ANGLES.indexOf(angle) + offset) % ANGLES.length]);
    }
    window.addEventListener('keydown', navigate);
    return () => window.removeEventListener('keydown', navigate);
  }, [angle, onAngle]);

  return <div className={styles.comparison}>
    {failure && <ErrorNotice {...failure} />}
    <div className={styles.toolbar}>
      <div className={styles.toolbarGroup} aria-label="对照角度">
        {ANGLES.map((item) => <Button key={item} aria-pressed={angle === item} variant={angle === item ? 'outline' : 'secondary'}
          onClick={() => onAngle(item)}>
          {ANGLE_LABEL[item]}
        </Button>)}
      </div>
      <div className={styles.toolbarGroup}>
        {[2, 3, 4].map((size) => <Button key={size} aria-pressed={!slider && count === size}
          variant={!slider && count === size ? 'outline' : 'secondary'} onClick={() => { setCount(size); setSlider(false); }}>
          {size === 4 ? <Grid2X2 size={16} /> : <Columns2 size={16} />}{size} 栏
        </Button>)}
        <Button aria-pressed={slider} variant={slider ? 'outline' : 'secondary'} onClick={() => setSlider(!slider)}>
          <SlidersHorizontal size={16} />滑块对比
        </Button>
      </div>
      <Button aria-pressed={showChecklist} variant={showChecklist ? 'outline' : 'secondary'} onClick={() => setShowChecklist(!showChecklist)}>
        <ListChecks size={16} />审核清单
      </Button>
    </div>
    <div className={styles.comparisonBody}>
      {slider ? <ImageSlider key={angle} projectId={project.id} resultId={result.assetId} model={model} />
        : <ComparisonColumns key={angle} projectId={project.id} choices={choices} count={count} />}
      {showChecklist && <aside className={styles.checklist} aria-label="审核清单">
        {checklist.map(([id, label, detail]) => (
          <label key={id}>
            <span><input type="checkbox" checked={state.checklist[id] === true} disabled={busy || !result.assetId}
              onChange={(event) => onCheck(id, event.currentTarget.checked)} />{label}</span>
            <small>{detail}</small>
            {state.checklist[id] === false && <small className={styles.needsReview}>需复核</small>}
          </label>
        ))}
      </aside>}
    </div>
  </div>;
}
