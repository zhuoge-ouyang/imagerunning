import { ChevronDown, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { useRef, useState, type PointerEvent } from 'react';
import { assetUrl } from '@shared/ipc';
import type { Id, Sha256 } from '@shared/types';
import { Button, IconButton, Popup } from '../../components/controls';
import styles from './review.module.css';

export interface ImageChoice {
  key: string;
  label: string;
  assetId?: Sha256 | null;
  mirrored?: boolean;
}

interface View {
  zoom: number;
  x: number;
  y: number;
}

const INITIAL_VIEW = { zoom: 1, x: 0, y: 0 };
const CHANGE = 1.25;

function zoomBy(view: View, factor: number): View {
  const zoom = Math.round(100 * Math.max(1, Math.min(5, view.zoom * factor))) / 100;
  return zoom === 1 ? INITIAL_VIEW : { ...view, zoom };
}

function ImagePane({ projectId, choice, view, update }: {
  projectId: Id; choice: ImageChoice; view: View; update: (view: View) => void;
}) {
  const drag = useRef<{ x: number; y: number; start: View } | null>(null);
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { x, y, start } = drag.current;
    update({ zoom: start.zoom, x: start.x + event.clientX - x, y: start.y + event.clientY - y });
  }

  return <div className={styles.pane} data-zoom={view.zoom} data-pan-x={view.x} data-pan-y={view.y} data-testid="comparison-pane"
    tabIndex={choice.assetId ? 0 : undefined} role="region" aria-label={choice.label + '图像'}
    title={choice.assetId ? '滚轮或 + / − 缩放，放大后拖动平移，0 复位' : undefined}
    onWheel={(event) => { if (choice.assetId && event.deltaY) update(zoomBy(view, event.deltaY < 0 ? CHANGE : 1 / CHANGE)); }}
    onKeyDown={(event) => {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === '+' || event.key === '=') update(zoomBy(view, CHANGE));
      else if (event.key === '-') update(zoomBy(view, 1 / CHANGE));
      else if (event.key === '0') update(INITIAL_VIEW);
      else return;
      event.preventDefault();
    }}
    onPointerDown={(event) => {
      if (event.button !== 0 || view.zoom <= 1 || !choice.assetId) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, y: event.clientY, start: view };
    }}
    onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
    {choice.assetId ? <img src={assetUrl(projectId, choice.assetId, 'full')} alt={choice.label} draggable={false}
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${choice.mirrored ? -view.zoom : view.zoom}, ${view.zoom})` }} />
      : <span>暂无图片</span>}
  </div>;
}

export function ComparisonColumns({ projectId, choices, count }: { projectId: Id; choices: ImageChoice[]; count: number }) {
  const defaults = [choices[0], choices[1], choices[2], choices.find((choice) => choice.label.startsWith('其他候选'))!];
  const [columns, setColumns] = useState(() => defaults.map(({ key }) => key));
  const [sync, setSync] = useState(true);
  const [active, setActive] = useState(0);
  const [views, setViews] = useState<View[]>(() => defaults.map(() => INITIAL_VIEW));
  const activeColumn = Math.min(active, count - 1);
  const currentView = views[sync ? 0 : activeColumn];

  function update(index: number, view: View) {
    setActive(index);
    setViews((previous) => previous.map((item, i) => sync || i === index ? view : item));
  }

  function toggleSync() {
    if (!sync) setViews((previous) => previous.map(() => currentView));
    setSync(!sync);
  }

  return <div className={styles.columnsLayout}>
    <div className={styles.toolbarGroup}>
      <Button aria-pressed={sync} variant={sync ? 'outline' : 'secondary'} onClick={toggleSync}>同步缩放与平移</Button>
      <IconButton label="缩小" onClick={() => update(activeColumn, zoomBy(currentView, 1 / CHANGE))}><ZoomOut size={17} /></IconButton>
      <span className={styles.zoomValue}>{Math.round(currentView.zoom * 100)}%</span>
      <IconButton label="放大" onClick={() => update(activeColumn, zoomBy(currentView, CHANGE))}><ZoomIn size={17} /></IconButton>
      <IconButton label="重置视图" onClick={() => update(activeColumn, INITIAL_VIEW)}><RotateCcw size={16} /></IconButton>
    </div>
    <div className={styles.columns} data-columns={count}>
      {columns.slice(0, count).map((key, index) => {
        const choice = choices.find((item) => item.key === key) ?? defaults[index];
        return <figure key={index} data-current={!sync && index === activeColumn}
          onFocus={() => setActive(index)} onPointerDown={() => setActive(index)}>
          <figcaption>
            <Popup label={`第 ${index + 1} 栏内容`} align={index === count - 1 ? 'end' : 'start'} trigger={<><span>{choice.label}</span><ChevronDown size={14} /></>}>
              {(close) => choices.map((item) => <Button key={item.key} variant="text" aria-pressed={item.key === choice.key}
                onClick={() => { setColumns(columns.map((value, i) => i === index ? item.key : value)); close(); }}>
                {item.label}
              </Button>)}
            </Popup>
          </figcaption>
          <ImagePane projectId={projectId} choice={choice} view={views[sync ? 0 : index]} update={(view) => update(index, view)} />
        </figure>;
      })}
    </div>
  </div>;
}
