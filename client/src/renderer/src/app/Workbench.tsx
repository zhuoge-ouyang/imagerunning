import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Download, Plus } from 'lucide-react';
import { ANGLES, ANGLE_LABEL, DOUBLE_OUTFITS, getNanoBananaModelSpec, NANOBANANA_MODELS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { DeepPartial, EditCommand } from '@shared/ipc';
import type {
  Angle,
  AppSettings,
  DamagedProject,
  GpuScan,
  Id,
  NanoBananaAspectRatio,
  NanoBananaImageSize,
  NanoBananaSettings,
  NanoBananaThinkingLevel,
  OutfitType,
  Project,
} from '@shared/types';
import { Button, ConfirmDialog, Dialog, ErrorNotice, Toast } from '../components/controls';
import { ReferenceInspection, ReferenceMatrix } from '../features/assets/ReferenceMatrix';
import { GpuDialog } from '../features/connection/GpuDialog';
import { waitingCount } from '../features/connection/generationStatus';
import { SettingsDialog } from '../features/connection/SettingsDialog';
import { readyOptimizerProfile, useGarmentOptimizer } from '../features/optimizer/GarmentOptimizer';
import { PromptPanel, type PromptTab } from '../features/prompt/PromptPanel';
import { usePromptEdits } from '../features/prompt/usePromptEdits';
import { usePromptHeight } from '../features/prompt/usePromptHeight';
import { Comparison } from '../features/review/Comparison';
import { ExportDialog } from '../features/review/ExportDialog';
import { PreviewCard } from '../features/review/PreviewCard';
import { RepairDialog, VersionHistory } from '../features/review/ReviewDialogs';
import { includesFront, selectedResult, staleReasons, withFrontReference } from '../features/review/reviewState';
import { useReviewNotifications } from '../features/review/useReviewNotifications';
import { CloudVideoDialog } from '../features/video/CloudVideoDialog';
import { TopBar } from '../layout/TopBar';
import styles from '../layout/workbench.module.css';
import { activateProject, connectWorkbench, openProject, refreshDamagedProjects, reportFailure, showProject, useWorkbench } from '../state/workbench';
import { DemoPreview, type DemoScene } from './DemoPreview';
import { ProjectDialog } from './ProjectDialog';
import { useProjectSpecs } from './useProjectSpecs';

type Modal =
  | { type: 'settings' | 'new' | 'duplicate' | 'compare' | 'gpu' | 'export' }
  | { type: 'cloudVideo'; angle: Angle | null }
  | { type: 'repair' | 'history'; angle: Angle }
  | { type: 'confirm'; title: string; description: string; action: string; run: () => void }
  | { type: 'image'; src: string; label: string };

function previewApproved(project: Project): Project {
  // This presentation-only scene reuses the seeded pictures. It does not write approval or results.
  const first = project.angles.front.selectedResultId;
  if (!first || !project.results[first]) return project;
  const back = project.angles.back;
  const selectedResultId = back.selectedResultId ?? 'demo-approved-back';
  const result = project.results[first];
  return {
    ...project,
    results: back.selectedResultId ? project.results : {
      ...project.results,
      [selectedResultId]: { ...result, id: selectedResultId, angle: 'back' },
    },
    angles: {
      front: { ...project.angles.front, review: 'approved' },
      side: { ...project.angles.side, review: 'approved' },
      back: { ...back, selectedResultId, review: 'approved' },
    },
  };
}

export function Workbench() {
  const { project: opened, projects, damaged, opening, angle, slot, info, settings, queue, progress, connection, cloudMachine, videoJobs, failure,
    initialized, gpuScan, selectAngle, selectSlot } = useWorkbench();
  const [modal, setModal] = useState<Modal | null>(null);
  const [commonTab, setCommonTab] = useState(false);
  const promptHeight = usePromptHeight();
  const promptEditor = usePromptEdits();
  const optimizer = useGarmentOptimizer(promptEditor);
  const [busy, setBusy] = useState(false);
  const [notice, setNoticeEntry] = useState<{ message: string } | null>(null);
  const setNotice = useCallback((message: string) => setNoticeEntry(message ? { message } : null), []);
  const blockerId = useId();
  const [demoJob, setDemoJob] = useState<{ projectId: Id; id: Id }>();
  const [approvedSceneId, setApprovedSceneId] = useState<Id>();
  const [emptySceneId, setEmptySceneId] = useState<Id>();
  const demo = info?.demo === true;
  const approvedScene = opened !== null && opened.id === approvedSceneId;
  const project = useMemo(() => opened && approvedScene ? previewApproved(opened) : opened, [opened, approvedScene]);
  const activity = queue.items.filter((item) => item.projectId === opened?.id)
    .map(({ jobId, status }) => `${jobId}:${status}`).join(',') + JSON.stringify([settings?.comfy.model, settings?.imageGen]);
  const specs = useProjectSpecs(opened, initialized, activity);
  const ready = specs?.readiness?.readyAngles ?? [];
  const blockers = ANGLES.flatMap((item) => specs?.readiness?.angles[item].blockers ?? []);
  const actualDemoJob = demoJob?.projectId === opened?.id && demoJob ? opened?.jobs[demoJob.id] : undefined;

  useEffect(connectWorkbench, []);
  useReviewNotifications(setNotice);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNoticeEntry(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => { setCommonTab(false); }, [opened?.id, angle]);

  const dismissFailure = () => useWorkbench.setState({ failure: null });
  const close = () => { setModal(null); dismissFailure(); };
  const open = (next: Modal) => { dismissFailure(); setModal(next); };

  async function run(title: string, action: () => Promise<void>) {
    if (busy) return;
    dismissFailure();
    setBusy(true);
    try { await action(); } catch (error) { reportFailure(title, error); }
    finally { setBusy(false); }
  }

  function changeAngle(next: Angle) {
    setCommonTab(false);
    selectAngle(next);
  }

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (modal || gpuScan || optimizer.dialog || event.defaultPrevented || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
          event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable], [role="separator"]')) return;
      const key = event.key.toLowerCase();
      if (opened && !busy && (key === 'a' || key === 'r')) {
        const state = opened.angles[angle];
        const working = queue.items.some((item) => item.projectId === opened.id && item.angle === angle && item.kind === 'fitting' &&
          (item.status === 'queued' || item.status === 'preparing' || item.status === 'running'));
        if (!state.enabled || !selectedResult(opened, angle) || working) return;
        event.preventDefault();
        if (key === 'a' && state.review !== 'approved') edit({ type: 'setReview', angle, review: 'approved' });
        if (key === 'r' && specs?.readiness?.angles[angle].ready) generate([angle]);
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest('button, summary')) return;
      const index = ['1', '2', '3'].indexOf(event.key);
      if (index >= 0) {
        event.preventDefault();
        setCommonTab(false);
        selectAngle(ANGLES[index]);
      }
      if (event.key === ' ' && project) {
        event.preventDefault();
        setModal({ type: 'compare' });
      }
    }
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  });

  function switchProject(id: Id) {
    setApprovedSceneId(undefined);
    setCommonTab(false);
    dismissFailure();
    return openProject(id);
  }

  function restoreDamaged(id: Id) {
    void run('恢复任务失败', async () => {
      const restored = await window.api.projects.restoreBackup(id);
      setApprovedSceneId(undefined);
      await activateProject(restored);
      await refreshDamagedProjects();
      setNotice('任务已从备份恢复');
    });
  }

  function removeDamaged(item: DamagedProject) {
    open({
      type: 'confirm', title: '将损坏任务移到回收站',
      description: `将「${item.name ?? item.id}」及其素材和备份移到系统回收站？`,
      action: '移到回收站',
      run: () => void run('移到回收站失败', async () => {
        await window.api.projects.remove(item.id);
        await refreshDamagedProjects();
      }),
    });
  }

  function edit(command: EditCommand, onSuccess?: () => void) {
    if (opened) void run('更新任务失败', async () => {
      if (command.type === 'setOutfitType') await promptEditor.flush(opened.id);
      await window.api.edit.apply(opened.id, command);
      onSuccess?.();
    });
  }

  function staleFor(item: Angle) {
    const result = opened && selectedResult(opened, item);
    return staleReasons(result || undefined, result && opened ? opened.jobs[result.jobId]?.spec : undefined, specs?.previews[item], demo);
  }

  function changeOutfit(outfit: OutfitType) {
    if (!opened || opened.outfitType === outfit) return;
    const apply = () => { setApprovedSceneId(undefined); edit({ type: 'setOutfitType', outfitType: outfit }); };
    if (DOUBLE_OUTFITS.includes(opened.outfitType) && !DOUBLE_OUTFITS.includes(outfit)) {
      open({ type: 'confirm', title: '切换为单件', description: '切换后将移除服装 B 的槽位设置。已导入的素材文件仍保留。',
        action: '切换为单件', run: apply });
    } else apply();
  }

  async function enqueue(target: Project, angles: Angle[], simulateBack = false) {
    await promptEditor.flush(target.id);
    return window.api.generation.enqueue(target.id, { kind: 'fitting', angles, ...(simulateBack && { candidates: 1 }) });
  }

  function generate(angles: Angle[]) {
    if (!opened || !angles.length) return;
    function submit(target: Project) {
      setApprovedSceneId(undefined);
      void run('生成请求失败', async () => { await enqueue(target, angles); });
    }
    const target = opened;
    if (angles.some((item) => target.angles[item].review === 'approved')) {
      open({ type: 'confirm', title: '重新生成已通过的角度', description: '新结果到达后，该角度会回到待审核。',
        action: '重新生成', run: () => submit(target) });
    } else submit(target);
  }


  function checkConnection() {
    void run('测试连接失败', async () => {
      const connection = await window.api.comfy.check();
      useWorkbench.setState({ connection });
    });
  }

  async function checkGpu() {
    const gpuScan = await window.api.gpu.scan();
    useWorkbench.setState({ gpuScan });
  }

  function updateNanoBananaQuick(patch: Partial<NanoBananaSettings>) {
    if (!settings) return;
    const merged: NanoBananaSettings = { ...settings.imageGen.nanobanana, ...patch };
    const spec = getNanoBananaModelSpec(merged.model);
    if (spec.imageSizes.length > 0 && !spec.imageSizes.includes(merged.imageSize)) {
      merged.imageSize = spec.imageSizes.includes('2K') ? '2K' : spec.imageSizes[0]!;
    }
    if (merged.aspectRatio !== 'auto' && !spec.aspectRatios.includes(merged.aspectRatio)) {
      merged.aspectRatio = 'auto';
    }
    if (merged.thinkingLevel !== 'auto' && !spec.thinkingLevels.includes(merged.thinkingLevel)) {
      merged.thinkingLevel = 'auto';
    }
    if (!spec.supportsGoogleSearch) merged.googleSearch = false;

    void run('更新生图参数失败', async () => {
      const next = await window.api.settings.update({
        imageGen: {
          nanobanana: {
            model: merged.model,
            imageSize: merged.imageSize,
            aspectRatio: merged.aspectRatio,
            thinkingLevel: merged.thinkingLevel,
            googleSearch: merged.googleSearch,
          },
        },
      });
      useWorkbench.setState({ settings: next });
    });
  }

  function saveSettings(patch: DeepPartial<AppSettings>, nanoBananaKey?: string | null) {
    void run('保存设置失败', async () => {
      let next = await window.api.settings.update(patch);
      if (!demo && nanoBananaKey !== undefined) {
        next = await window.api.settings.setNanoBananaKey(nanoBananaKey);
      }
      useWorkbench.setState({ settings: next });
      if (demo) {
        close();
      } else {
        useWorkbench.setState({ connection: null });
        const connection = await window.api.comfy.check();
        useWorkbench.setState({ connection });
      }
      setNotice('设置已保存');
    });
  }

  function releaseGpu(ids: Id[], mode: 'free' | 'close') {
    void run('处理显存占用失败', async () => {
      let scan: GpuScan | null = useWorkbench.getState().gpuScan;
      for (const id of ids) {
        if (mode === 'close') {
          // A prior release refreshes the scan. Only close the targets from the original confirmation.
          const expected = gpuScan?.occupants.find((occupant) => occupant.id === id);
          const current = scan?.occupants.find((occupant) => occupant.id === id);
          if (!expected || expected.pid === null || !current || expected.pid !== current.pid ||
            expected.name !== current.name || expected.port !== current.port) {
            throw new StudioError(makeError('GPU_RELEASE_FAILED', '占用进程已变化，请重新扫描并确认'));
          }
        }
        scan = await window.api.gpu.release(id, mode, true);
        useWorkbench.setState({ gpuScan: scan });
      }
    });
  }

  async function sampleProject(type: 'design' | 'double') {
    const sample = projects.find(({ name, outfitType }) => type === 'design'
      ? name === '白蓝连衣裙（演示）' : outfitType === 'top+pants' && name === '丝绒上衣 + 牛仔短裤（演示）');
    if (!sample) throw new StudioError(makeError('PROJECT_NOT_FOUND', '未找到预置演示任务'));
    const target = await window.api.projects.open(sample.id);
    showProject(target);
    return target;
  }

  async function simulateBack(target: Project) {
    const [job] = await enqueue(target, ['back'], true);
    if (job) setDemoJob({ projectId: target.id, id: job.id });
  }

  function selectScene(scene: DemoScene) {
    setApprovedSceneId(undefined);
    setCommonTab(false);
    if (scene === 'new' || scene === 'settings') { open({ type: scene }); return; }
    void run('打开演示状态失败', async () => {
      if (scene === 'gpu') { await checkGpu(); return; }
      if (scene === 'empty') {
        const target = emptySceneId ? await window.api.projects.open(emptySceneId)
          : await window.api.projects.create({ name: '空任务（演示）', outfitType: 'dress' });
        setEmptySceneId(target.id);
        showProject(target);
        return;
      }
      const target = await sampleProject(scene === 'double' ? 'double' : 'design');
      switch (scene) {
        case 'approved': setApprovedSceneId(target.id); break;
        case 'running': await simulateBack(target); break;
        case 'error':
          await window.api.exporter.run(target.id, { angles: [], dir: null, contactSheet: false, allowUnapproved: false });
          break;
        case 'compare': open({ type: 'compare' }); break;
        case 'duplicate': open({ type: 'duplicate' }); break;
      }
    });
  }

  function selectTab(tab: PromptTab) {
    if (tab === 'common') setCommonTab(true);
    else changeAngle(tab);
  }

  const preview = <DemoPreview onScene={selectScene} busy={busy || !initialized} onGenerateBack={() => {
    if (!opened) return;
    setApprovedSceneId(undefined);
    const target = opened;
    void run('模拟生成失败', () => simulateBack(target));
  }} />;
  const forModal = gpuScan || modal ? failure : null;
  let overlay: ReactNode = null;
  if (gpuScan) {
    overlay = <GpuDialog scan={gpuScan} demo={demo} busy={busy} failure={forModal} onRelease={releaseGpu}
      close={() => { dismissFailure(); useWorkbench.setState({ gpuScan: null }); }} />;
  } else if (modal?.type === 'settings' && settings) {
    overlay = <SettingsDialog settings={settings} demo={demo} connection={connection} failure={forModal} busy={busy} close={close}
      onCheck={checkConnection} onScan={() => void run('检查显存失败', checkGpu)} onSave={saveSettings} />;
  } else if (modal?.type === 'cloudVideo' && settings) {
    overlay = <CloudVideoDialog project={project} initialAngle={modal.angle} settings={settings} machine={cloudMachine}
      jobs={videoJobs} failure={forModal} demo={demo} close={close} />;
  } else if (modal?.type === 'new') {
    overlay = <ProjectDialog key="new" close={close} busy={busy} failure={forModal} onCreate={(input) =>
      void run('新建任务失败', async () => { setApprovedSceneId(undefined); const project = await window.api.projects.create(input); close(); await activateProject(project); })} />;
  } else if (modal?.type === 'duplicate' && opened) {
    overlay = <ProjectDialog key="duplicate" close={close} busy={busy} failure={forModal} existingName={opened.name} onDuplicate={(input) =>
      void run('复制任务失败', async () => { setApprovedSceneId(undefined); const project = await window.api.projects.duplicate(opened.id, input); close(); await activateProject(project); })} />;
  } else if (modal?.type === 'confirm') {
    overlay = <ConfirmDialog title={modal.title} action={modal.action} onConfirm={() => { close(); modal.run(); }}
      onClose={close}>{modal.description}</ConfirmDialog>;
  } else if (modal?.type === 'compare' && project) {
    overlay = <Dialog title="全屏对照" close={close} wide>
      <Comparison project={project} angle={angle} busy={busy} failure={forModal} onAngle={changeAngle}
        onCheck={(item, checked) => {
          if (opened) edit({ type: 'setReview', angle, review: opened.angles[angle].review, checklist: { [item]: checked } });
        }} />
    </Dialog>;
  } else if (modal?.type === 'repair' && opened) {
    const item = modal.angle;
    overlay = <RepairDialog project={opened} angle={item} busy={busy} failure={forModal} close={close}
      onConfirm={(note) => edit({ type: 'setReview', angle: item, review: 'needs_fix', note }, close)} />;
  } else if (modal?.type === 'history' && opened) {
    const item = modal.angle;
    overlay = <VersionHistory project={opened} angle={item} busy={busy} failure={forModal} close={close}
      current={specs?.previews[item]} demo={demo} onChoose={(id) => {
        setApprovedSceneId(undefined);
        edit({ type: 'selectResult', angle: item, resultId: id }, close);
      }} />;
  } else if (modal?.type === 'export' && opened && settings) {
    overlay = <ExportDialog project={opened} prefs={settings.export} stale={staleFor} close={close}
      onExported={({ dir }) => useWorkbench.setState(({ settings }) => settings
        ? { settings: { ...settings, export: { ...settings.export, lastDir: dir } } } : {})} />;
  } else if (modal?.type === 'image') {
    overlay = <Dialog title={modal.label} close={close}><ReferenceInspection src={modal.src} label={modal.label} /></Dialog>;
  }

  return <div className={styles.shell}>
    <TopBar project={project} projects={projects} damaged={damaged} opening={opening} engine={settings?.imageGen.engine}
      connection={connection} cloudPhase={cloudMachine?.phase} queue={queue} demo={demo}
      preview={preview} onOpen={(id) => void switchProject(id)} onNew={() => open({ type: 'new' })}
      onDuplicate={() => open({ type: 'duplicate' })} onRestore={restoreDamaged} onRemoveDamaged={removeDamaged}
      onOutfit={changeOutfit} onCloudVideo={() => {
        if (settings) open({ type: 'cloudVideo', angle: null });
      }} onSettings={() => {
        if (settings) open({ type: 'settings' });
      }} />
    {((failure && !gpuScan && !modal) || notice) && <div className={`${styles.notification} ${styles.noticeStack}`}>
      {failure && !gpuScan && !modal && <ErrorNotice {...failure} onClose={dismissFailure} />}
      {notice && <Toast onClose={() => setNotice('')}>{notice.message}</Toast>}
    </div>}
    {project ? <main className={styles.main}>
      <ReferenceMatrix key={project.id} project={project} selected={slot} onSelect={selectSlot}
        onError={reportFailure} onNotice={setNotice}
        onInspect={(src, label) => open({ type: 'image', src, label })} />
      <section className={styles.workspace} aria-label="试穿工作区">
        <div className={styles.previews}>
          {ANGLES.map((item) => {
            const state = project.angles[item];
            const result = selectedResult(project, item);
            const savedJob = result ? project.jobs[result.jobId] : undefined;
            const resultJob = savedJob?.spec.angle === item ? savedJob : undefined;
            const candidates = (resultJob?.resultIds ?? []).flatMap((id) => project.results[id] ? [project.results[id]] : []);
            const job = queue.items.find((entry) => entry.projectId === project.id && entry.angle === item && entry.kind === 'fitting' &&
              (entry.status === 'queued' || entry.status === 'preparing' || entry.status === 'running'));
            return <PreviewCard key={item} angle={item} projectId={project.id} active={angle === item} angleState={state}
              readiness={specs?.readiness?.angles[item]} preview={specs?.previews[item]} result={result} resultSpec={resultJob?.spec}
              job={job && { ...job, progress: progress[job.jobId] ?? job.progress }} candidates={candidates} busy={busy} stale={staleFor(item)}
              frontReference={item !== 'front' && opened ? {
                included: includesFront(opened.angles[item].refOverrides),
                available: opened.angles.front.review === 'approved' && !!selectedResult(opened, 'front'),
                onChange: (include) => edit({
                  type: 'setRefOverrides', angle: item, overrides: withFrontReference(opened.angles[item].refOverrides, include),
                }),
              } : undefined}
              onSelect={() => changeAngle(item)}
              onCandidate={(id) => {
                changeAngle(item);
                setApprovedSceneId(undefined);
                edit({ type: 'selectResult', angle: item, resultId: id });
              }}
              onRepair={() => { changeAngle(item); open({ type: 'repair', angle: item }); }}
              onHistory={() => { changeAngle(item); open({ type: 'history', angle: item }); }}
              onApprove={() => edit({ type: 'setReview', angle: item, review: 'approved' })} onRegenerate={() => generate([item])}
              onCancel={(id) => void run('取消作业失败', () => window.api.generation.cancel(id))}
              onCompare={() => { changeAngle(item); open({ type: 'compare' }); }}
              onMakeVideo={() => { changeAngle(item); if (settings) open({ type: 'cloudVideo', angle: item }); }} />;
          })}
        </div>
        <PromptPanel key={project.id} project={project} angle={angle} editor={promptEditor}
          tab={commonTab ? 'common' : angle} height={promptHeight.height} maxHeight={promptHeight.maxHeight} onTab={selectTab}
          onResize={promptHeight.resize}
          canOptimize={!opening && !busy && !!readyOptimizerProfile(settings?.optimizer)}
          onOptimize={(action, garmentId, text) => optimizer.start(action, project.id, garmentId, text)} />
        <div className={styles.bottom}>
          {settings?.imageGen.engine === 'nanobanana' && (() => {
            const nb = settings.imageGen.nanobanana;
            const nbSpec = getNanoBananaModelSpec(nb.model);
            const isPreset = NANOBANANA_MODELS.some((m) => m.id === nb.model);
            return <div className={styles.nbQuickBar} aria-label="Nano Banana 快捷参数">
              <select aria-label="快捷生图模型" title={nbSpec.summary} disabled={busy} value={nb.model}
                onChange={(event) => updateNanoBananaQuick({ model: event.currentTarget.value })}>
                {!isPreset && <option value={nb.model}>{nb.model}</option>}
                {NANOBANANA_MODELS.map((m) => <option key={m.id} value={m.id}>{m.shortLabel}</option>)}
              </select>
              {nbSpec.imageSizes.length > 0 && (
                <select aria-label="快捷画质" title="输出画质分辨率档位" disabled={busy}
                  value={nbSpec.imageSizes.includes(nb.imageSize) ? nb.imageSize : nbSpec.imageSizes[0]}
                  onChange={(event) => updateNanoBananaQuick({ imageSize: event.currentTarget.value as NanoBananaImageSize })}>
                  {nbSpec.imageSizes.map((sz) => <option key={sz} value={sz}>{sz === '512' ? '512px' : sz}</option>)}
                </select>
              )}
              <select aria-label="快捷比例" title="输出画幅比例" disabled={busy}
                value={nb.aspectRatio === 'auto' || nbSpec.aspectRatios.includes(nb.aspectRatio) ? nb.aspectRatio : 'auto'}
                onChange={(event) => updateNanoBananaQuick({ aspectRatio: event.currentTarget.value as NanoBananaAspectRatio })}>
                <option value="auto">比例:自动</option>
                {nbSpec.aspectRatios.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              {nbSpec.thinkingLevels.length > 0 && (
                <select aria-label="快捷思考深度" title="模型思考深度（复杂蕾丝/双件套建议选深度）" disabled={busy}
                  value={nb.thinkingLevel === 'auto' || nbSpec.thinkingLevels.includes(nb.thinkingLevel) ? nb.thinkingLevel : 'auto'}
                  onChange={(event) => updateNanoBananaQuick({ thinkingLevel: event.currentTarget.value as NanoBananaThinkingLevel })}>
                  <option value="auto">思考:默认</option>
                  {nbSpec.thinkingLevels.map((lv) => (
                    <option key={lv} value={lv}>
                      {lv === 'MINIMAL' ? '思考:极速' : lv === 'MEDIUM' ? '思考:均衡' : '思考:深度'}
                    </option>
                  ))}
                </select>
              )}
            </div>;
          })()}
          {waitingCount(queue, project.id) > 0 && <span role="status">等待 ComfyUI 恢复</span>}
          {actualDemoJob && <span data-testid="gen-status" className={styles.srOnly} role="status">
            {actualDemoJob.status === 'done' ? '背面已完成' : actualDemoJob.status === 'running' ? '背面生成中'
              : actualDemoJob.status === 'failed' ? '背面生成失败' : actualDemoJob.status === 'canceled' ? '背面生成已取消' : '背面排队'}
          </span>}
          <div className={styles.generate} tabIndex={blockers.length ? 0 : undefined} aria-describedby={blockers.length ? blockerId : undefined}>
            <Button variant="primary" disabled={busy || !ready.length} onClick={() => generate(ready)}>
              {ready.length > 0 && ready.length < ANGLES.length ? `生成已就绪的 ${ready.length} 个角度` : '生成试穿三视图'}
            </Button>
            {blockers.length > 0 && <div className={styles.blockers} id={blockerId} role="tooltip"><strong>生成条件</strong><ul>
              {blockers.map((blocker, index) => <li key={index}>{blocker.message}</li>)}
            </ul></div>}
          </div>
          <Button disabled={busy || !settings} onClick={() => open({ type: 'export' })}><Download size={18} />导出 PNG</Button>
        </div>
      </section>
    </main> : <main className={`${styles.main} ${styles.emptyMain}`}>
      <section>
        <h2>{initialized ? '暂无任务' : '正在打开工作台…'}</h2>
        {initialized && <Button variant="primary" onClick={() => open({ type: 'new' })}><Plus size={17} />新建任务</Button>}
      </section>
    </main>}
    {overlay ?? optimizer.dialog}
  </div>;
}
