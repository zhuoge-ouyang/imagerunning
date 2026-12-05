import { ChevronDown, Copy, ListOrdered, Plus, Settings, Video } from 'lucide-react';
import { ANGLE_LABEL, DOUBLE_OUTFITS, OUTFIT_LABEL, SINGLE_OUTFITS } from '@shared/constants';
import { assetUrl } from '@shared/ipc';
import type {
  CloudMachinePhase,
  ConnectionReport,
  DamagedProject,
  Id,
  ImageGenEngine,
  OutfitType,
  Project,
  ProjectSummary,
  QueueSnapshot,
} from '@shared/types';
import { Button, Popup } from '../components/controls';
import styles from './workbench.module.css';

export function TopBar({ project, projects, damaged, opening, engine, connection, cloudPhase, queue, demo, onOpen, onNew, onDuplicate,
  onRestore, onRemoveDamaged, onOutfit, onSettings, onCloudVideo, preview }: {
  project: Project | null;
  projects: ProjectSummary[];
  damaged: DamagedProject[];
  opening: Id | null;
  engine?: ImageGenEngine;
  connection: ConnectionReport | null;
  cloudPhase?: CloudMachinePhase;
  queue: QueueSnapshot;
  demo: boolean;
  onOpen: (id: Id) => void;
  onNew: () => void;
  onDuplicate: () => void;
  onRestore: (id: Id) => void;
  onRemoveDamaged: (item: DamagedProject) => void;
  onOutfit: (outfit: OutfitType) => void;
  onSettings: () => void;
  onCloudVideo: () => void;
  preview: React.ReactNode;
}) {
  const outfit = project?.outfitType;
  const double = outfit !== undefined && DOUBLE_OUTFITS.includes(outfit);
  const status = connection ? (connection.ok ? '已连接' : '连接异常') : '未检查';
  const dotClass = connection ? (connection.ok ? styles.online : styles.offline) : '';
  const isNanoBanana = (engine ?? connection?.engine) === 'nanobanana';
  const engineTitle = isNanoBanana ? `Nano Banana · ${status}` : `ComfyUI · ${status}`;
  const engineLabel = isNanoBanana ? '云端生图 · Nano Banana' : '本地模型 · ComfyUI';
  const activeQueue = queue.items.filter(({ status }) => status === 'queued' || status === 'preparing' || status === 'running');

  return <header className={styles.topBar}>
    <div className={styles.projectPicker}>
      <Popup label="切换任务" trigger={<><span>{project?.name ?? '选择任务'}</span><ChevronDown size={17} /></>}>
        {(close) => <>
          <div className={styles.popupHeading}>最近任务 <span data-testid="project-count">{projects.length}</span></div>
          {projects.map((item) => <Button key={item.id} variant="text" aria-current={item.id === project?.id}
            disabled={opening === item.id} onClick={() => { close(); onOpen(item.id); }}>
            {item.thumb && <img className={styles.projectThumb} alt="" src={assetUrl(item.thumb.projectId, item.thumb.assetId)} />}
            <span>{item.name}<small>{OUTFIT_LABEL[item.outfitType]}</small></span>
          </Button>)}
          {damaged.length > 0 && <section className={styles.damagedProjects} aria-label="无法读取的任务">
            <strong>无法读取的任务（{damaged.length}）</strong>
            <ul>{damaged.map((item) => <li key={item.id}>
              <strong>{item.name ?? item.id}</strong>
              <p>{item.reason}</p>
              <div>
                <Button disabled={!item.canRestore} title={item.canRestore ? undefined : '没有可用的备份'}
                  onClick={() => { close(); onRestore(item.id); }}>从备份恢复</Button>
                <Button variant="text" onClick={() => { close(); onRemoveDamaged(item); }}>移到回收站</Button>
              </div>
            </li>)}</ul>
          </section>}
          <div className={styles.popupDivider} />
          <Button onClick={() => { close(); onNew(); }}><Plus size={16} />新建任务</Button>
          <Button disabled={!project} onClick={() => { close(); onDuplicate(); }}><Copy size={15} />复制当前任务</Button>
        </>}
      </Popup>
    </div>
    <Button variant="text" className={styles.connection} onClick={onSettings} title={engineTitle}>
      <span className={`${styles.dot} ${dotClass}`} aria-hidden="true" />
      <span>{engineLabel}</span>
      <span className={styles.srOnly}>{status}</span>
    </Button>
    <div className={styles.outfit} aria-label="服装组合">
      <div className={styles.segment}>
        <button type="button" aria-pressed={!double} disabled={!outfit} onClick={() => {
          if (double) onOutfit(SINGLE_OUTFITS[0]);
        }}>单件</button>
        <button type="button" aria-pressed={double} disabled={!outfit} onClick={() => {
          if (!double) onOutfit(DOUBLE_OUTFITS[0]);
        }}>双件</button>
      </div>
      <select aria-label="服装品类" value={outfit ?? ''} disabled={!outfit}
        onChange={(event) => onOutfit(event.currentTarget.value as OutfitType)}>
        {!outfit && <option value="">选择品类</option>}
        {(double ? DOUBLE_OUTFITS : SINGLE_OUTFITS).map((type) => <option key={type} value={type}>{OUTFIT_LABEL[type]}</option>)}
      </select>
    </div>
    <div className={styles.topActions}>
      {demo && <span className={styles.demo} data-testid="demo-badge">演示模式</span>}
      {demo && preview}
      <Popup label={`队列 ${activeQueue.length}`} align="end" trigger={<><ListOrdered size={17} />队列 <strong>{activeQueue.length}</strong></>}>
        {() => activeQueue.length ? activeQueue.map((item) => <div className={styles.queueRow} key={item.jobId}>
          <strong>{item.projectName} · {ANGLE_LABEL[item.angle]}</strong>
          <span>{item.status === 'queued' ? '排队' : '生成中'}</span>
        </div>) : <div className={styles.queueRow}>暂无排队或生成中的作业</div>}
      </Popup>
      <Button onClick={onCloudVideo} title={cloudPhase === 'ready' || cloudPhase === 'busy' ? '云端 PRO 6000 运行中（计费中）' : '打开云端图生视频与自动开关机管家'}>
        <span className={`${styles.dot} ${cloudPhase === 'ready' || cloudPhase === 'busy' ? styles.online : cloudPhase === 'error' ? styles.offline : ''}`} aria-hidden="true" />
        <Video size={16} />云端视频
      </Button>
      <Button onClick={onSettings}><Settings size={17} />全局设置</Button>
    </div>
  </header>;
}
