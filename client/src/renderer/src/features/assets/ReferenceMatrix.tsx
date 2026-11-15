import { useState } from 'react';
import { AlertTriangle, FileText, Plus } from 'lucide-react';
import { ANGLES, ANGLE_LABEL, GARMENT_CATEGORY_LABEL, LIMITS, refKey } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type { Asset, Angle, Garment, Project, RefKey, SlotTarget, ViewSlot } from '@shared/types';
import { Badge, Button, Popup } from '../../components/controls';
import styles from './assets.module.css';

interface MatrixProps {
  project: Project;
  selected: RefKey | null;
  onSelect: (key: RefKey) => void;
  onImport: (target: SlotTarget) => void;
  onInspect: (src: string, label: string) => void;
  onAddRef: (target: SlotTarget) => void;
}

function slotLabel(slot: ViewSlot) {
  if (slot.source === 'ai_fill') return slot.fillApproved ? 'AI 补图·已确认' : 'AI 补图·待确认';
  if (slot.source === 'original') return '原图';
  if (slot.source === 'text_only') return '文字描述';
  return '待补齐';
}

function Thumbnail({ src, label, asset, testId }: { src: string; label: string; asset?: Asset; testId?: string }) {
  const lowRes = asset && Math.min(asset.width, asset.height) < LIMITS.lowResShortEdge;
  return <>
    <img src={src} alt={label} data-testid={testId} />
    {lowRes && <span className={styles.warning} title={`低清参考（${asset.width}×${asset.height}）`}>
      <AlertTriangle size={14} aria-label="低清参考" />
    </span>}
  </>;
}

function SlotCell({ project, row, angle, view, selected, onSelect, onInspect }: {
  project: Project; row: string; angle: Angle; view: ViewSlot; selected: boolean;
  onSelect: () => void; onInspect: (src: string, label: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const label = `${row}${ANGLE_LABEL[angle]}`;
  const assetId = view.assetId;
  return <div className={styles.cell}>
    <button type="button" className={`${styles.thumb} ${!assetId ? styles.empty : ''}`}
      aria-label={`${label} · ${slotLabel(view)}`} aria-pressed={selected} title={view.textDescription || undefined}
      onClick={onSelect} onContextMenu={assetId ? (event) => { event.preventDefault(); onSelect(); setMenu(true); } : undefined}
      onKeyDown={(event) => {
        if (assetId && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
          event.preventDefault();
          onSelect();
          setMenu(true);
        }
      }}>
      {assetId ? <Thumbnail src={assetUrl(project.id, assetId)} label={label} asset={project.assets[assetId]}
        testId={row === '模特' && angle === 'front' ? 'demo-thumb' : undefined} /> :
        <span>{view.source === 'text_only' ? <FileText size={20} /> : '待补齐'}</span>}
    </button>
    <strong>{ANGLE_LABEL[angle]}</strong>
    {view.source === 'original' && <span className={styles.origin}>原图</span>}
    {view.source === 'ai_fill' && <Badge tone={view.fillApproved ? 'blue' : 'amber'}>AI 补图<wbr />·<wbr /><span className={styles.sourceState}>{view.fillApproved ? '已确认' : '待确认'}</span></Badge>}
    {view.source === 'text_only' && <Badge>{slotLabel(view)}</Badge>}
    {menu && assetId && <button type="button" className={styles.contextMenu} autoFocus
      onBlur={() => setMenu(false)} onKeyDown={(event) => {
        if (event.key === 'Escape') { event.stopPropagation(); setMenu(false); }
      }} onClick={() => { setMenu(false); onInspect(assetUrl(project.id, assetId, 'full'), label); }}>查看原图</button>}
  </div>;
}

function ReferenceRow({ title, row, target, views, project, selected, onSelect, onImport, onInspect }: MatrixProps & {
  title: string; row: string; target: SlotTarget; views: Record<Angle, ViewSlot>;
}) {
  return <details className={styles.group} open>
    <summary>{title}</summary>
    <div className={styles.grid}>
      {ANGLES.map((angle) => {
        const key = target.type === 'model' ? refKey.modelView(angle) : refKey.garmentView(target.garmentId, angle);
        return <SlotCell key={key} project={project} row={row} angle={angle} view={views[angle]} selected={selected === key}
          onSelect={() => onSelect(key)} onInspect={onInspect} />;
      })}
    </div>
    <div className={styles.rowActions}>
      <Button onClick={() => onImport(target)} aria-label={`导入${row}照片`}><Plus size={15} />导入</Button>
      <span title="AI 补齐将在 M2 开放"><Button variant="outline" disabled>AI 补齐</Button></span>
    </div>
  </details>;
}

function ExtraRefs({ project, title, kind, onAddRef, onInspect }: Pick<MatrixProps, 'project' | 'onAddRef' | 'onInspect'> & {
  title: string; kind: 'aux' | 'details';
}) {
  const [garment] = project.garments;
  const refs = project.garments.flatMap((item) => item[kind]);
  return <details className={styles.group} open>
    <summary>{title}</summary>
    <div className={styles.refActions}>
      {project.garments.length > 1 ? <Popup label={`添加${title}`} trigger={<><Plus size={15} />添加{title}</>}>
        {(close) => project.garments.map((item: Garment) => <Button key={item.id} onClick={() => {
          close(); onAddRef({ type: 'garment', garmentId: item.id });
        }}>{GARMENT_CATEGORY_LABEL[item.category]}</Button>)}
      </Popup> : <Button onClick={() => onAddRef({ type: 'garment', garmentId: garment.id })} disabled={!garment}>
        <Plus size={15} />添加{title}
      </Button>}
      {refs.length === 0 && <span>暂无{title}</span>}
    </div>
    {refs.length > 0 && <div className={styles.grid}>
      {refs.map(({ id, assetId, label }) => <button type="button" className={`${styles.thumb} ${styles.extra}`} key={id} title={label}
        onClick={() => onInspect(assetUrl(project.id, assetId, 'full'), label)}>
        <Thumbnail src={assetUrl(project.id, assetId)} label={label} asset={project.assets[assetId]} />
      </button>)}
    </div>}
  </details>;
}

export function ReferenceMatrix(props: MatrixProps) {
  const { project } = props;
  return <aside className={styles.matrix} aria-label="参考矩阵">
    <h2>参考矩阵</h2>
    <ReferenceRow {...props} title="模特底图" row="模特" target={{ type: 'model' }} views={project.model.views} />
    {project.garments.map((garment, index) => {
      const category = GARMENT_CATEGORY_LABEL[garment.category];
      const title = index === 0 ? '服装 A' : '服装 B';
      return <ReferenceRow key={garment.id} {...props} title={`${title} · ${category}`}
        row={`${title} ${category}`} target={{ type: 'garment', garmentId: garment.id }} views={garment.views} />;
    })}
    <ExtraRefs {...props} title="辅助参考" kind="aux" />
    <ExtraRefs {...props} title="服装特写" kind="details" />
  </aside>;
}

export function ReferenceInspection({ src, label }: { src: string; label: string }) {
  return <img className={styles.inspection} src={src} alt={label} />;
}
