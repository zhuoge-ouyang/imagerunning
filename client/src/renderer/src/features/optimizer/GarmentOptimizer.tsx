import { useRef, useState } from 'react';
import { OPTIMIZER_ENABLED_KINDS } from '@shared/constants';
import { makeError, StudioError, type AppError } from '@shared/errors';
import type { OptimizerSuggestion } from '@shared/ipc';
import type { AppSettings, GarmentCategory, GarmentId, Id } from '@shared/types';
import { garmentImageReferences } from '../../../../main/optimizer/references';
import { Button, ConfirmDialog, Dialog, ErrorNotice } from '../../components/controls';
import { reportFailure, useWorkbench } from '../../state/workbench';
import type { PromptEditor } from '../prompt/usePromptEdits';
import styles from './optimizer.module.css';

export type OptimizerAction = 'describe' | 'refine';

interface Target {
  projectId: Id;
  garmentId: GarmentId;
  category: GarmentCategory;
  profileId: Id;
  address: string;
  action: OptimizerAction;
  text: string;
}

interface Consent {
  profileName: string;
  imageCount: number;
  maxEdge: number;
}

type Flow =
  | { step: 'consent'; target: Target; consent: Consent }
  | { step: 'request'; action: OptimizerAction }
  | { step: 'suggestion'; target: Target; suggestion: OptimizerSuggestion };

export function readyOptimizerProfile(settings: AppSettings['optimizer'] | undefined) {
  return settings?.profiles.find((profile) => profile.id === settings.activeProfileId && profile.hasKey &&
    profile.model.trim() && profile.baseUrl.trim() && OPTIMIZER_ENABLED_KINDS.includes(profile.kind));
}

function currentGarment(target: Target) {
  const { project, opening } = useWorkbench.getState();
  const garment = project?.id === target.projectId && !opening
    ? project.garments.find(({ id, category }) => id === target.garmentId && category === target.category)
    : undefined;
  if (!garment) throw new StudioError(makeError('INVALID_COMMAND', null, {
    message: '当前任务或目标服装已更改。',
    recovery: '在目标服装的描述框旁重新发起优化。',
  }));
  return garment;
}

function SuggestionDialog({ suggestion, close, apply }: {
  suggestion: OptimizerSuggestion;
  close: () => void;
  apply: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(suggestion.text);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<AppError>();

  async function submit() {
    setApplying(true);
    setError(undefined);
    try {
      await apply(text);
    } catch (cause) {
      setError(cause instanceof StudioError ? cause.appError : makeError('UNKNOWN'));
    } finally {
      setApplying(false);
    }
  }

  return <Dialog title="AI 优化建议" close={() => { if (!applying) close(); }} footer={<>
    <Button disabled={applying} onClick={close}>放弃</Button>
    <Button variant="primary" disabled={applying || !text.trim()} onClick={() => void submit()}>应用</Button>
  </>}>
    <div className={styles.suggestion}>
      <p className={styles.note}>{suggestion.provider} · {suggestion.model}</p>
      <label>英文描述<textarea value={text} rows={8} disabled={applying}
        onChange={(event) => setText(event.currentTarget.value)} /></label>
      <div><h3>中文摘要</h3><p className={styles.summary}>{suggestion.summaryZh}</p></div>
      {error && <ErrorNotice title="应用服装描述失败" error={error} />}
    </div>
  </Dialog>;
}

export function useGarmentOptimizer(editor: PromptEditor) {
  const [flow, setFlow] = useState<Flow>();
  const request = useRef(0);

  function close() {
    ++request.current;
    setFlow(undefined);
  }

  async function run(target: Target, confirmed?: Consent) {
    const sequence = ++request.current;
    setFlow({ step: 'request', action: target.action });
    try {
      const settings = await window.api.settings.get();
      if (sequence !== request.current) return;
      const profile = readyOptimizerProfile(settings.optimizer);
      if (!profile || profile.id !== target.profileId || profile.baseUrl !== target.address) {
        throw new StudioError(makeError('OPTIMIZER_NOT_CONFIGURED', null, {
          message: '当前云端服务配置已更改。',
          recovery: '检查全局设置中的服务配置，再发起优化。',
        }));
      }
      const garment = currentGarment(target);
      if (target.action === 'describe' && !profile.uploadConsented) {
        const imageCount = garmentImageReferences(garment).length;
        if (imageCount > 0) {
          const consent = { profileName: profile.name, imageCount, maxEdge: Math.floor(settings.optimizer.maxImageEdge) };
          if (confirmed?.imageCount !== consent.imageCount || confirmed.maxEdge !== consent.maxEdge ||
              confirmed.profileName !== consent.profileName) {
            setFlow({ step: 'consent', target, consent });
            return;
          }
          const saved = await window.api.settings.update({ optimizer: {
            profiles: settings.optimizer.profiles.map((item) =>
              item.id === profile.id ? { ...item, uploadConsented: true } : item),
          } });
          useWorkbench.setState({ settings: saved });
          if (sequence !== request.current) return;
          currentGarment(target);
        }
      }
      const suggestion = target.action === 'describe'
        ? await window.api.optimizer.describeGarment(target.projectId, target.garmentId, target.text)
        : await window.api.optimizer.refineText(target.projectId, target.garmentId, target.text);
      if (sequence === request.current) {
        currentGarment(target);
        setFlow({ step: 'suggestion', target, suggestion });
      }
    } catch (error) {
      if (sequence !== request.current) return;
      close();
      reportFailure(target.action === 'describe' ? 'AI 写描述失败' : '润色失败', error);
    }
  }

  function start(action: OptimizerAction, projectId: Id, garmentId: GarmentId, text: string) {
    const { project, settings } = useWorkbench.getState();
    const garment = project?.id === projectId && project.garments.find(({ id }) => id === garmentId);
    const profile = readyOptimizerProfile(settings?.optimizer);
    if (!garment || !profile || (action === 'refine' && !text.trim())) return;
    useWorkbench.setState({ failure: null });
    void run({ action, projectId, garmentId, category: garment.category, profileId: profile.id, address: profile.baseUrl, text });
  }

  let dialog;
  if (flow?.step === 'consent') {
    const { consent, target } = flow;
    dialog = <ConfirmDialog title="上传服装参考图" action="同意并继续" onClose={close}
      onConfirm={() => void run(target, consent)}>
      <div className={styles.suggestion}>
        <p>本次将向「{consent.profileName}」上传 {consent.imageCount} 张服装参考图。</p>
        <p>视角图、辅助参考和特写在上传前会缩小至长边不超过 {consent.maxEdge} 像素。</p>
        <p>可在全局设置中撤回此配置的上传同意。</p>
      </div>
    </ConfirmDialog>;
  } else if (flow?.step === 'request') {
    dialog = <Dialog title={flow.action === 'describe' ? 'AI 写描述' : '润色'} close={close}>
      <p role="status">正在准备服装描述建议…</p>
    </Dialog>;
  } else if (flow?.step === 'suggestion') {
    const { target, suggestion } = flow;
    dialog = <SuggestionDialog suggestion={suggestion} close={close} apply={async (text) => {
      // 先保存用户原有草稿，应用建议单独记入 T6 撤销栈。
      await editor.flush(target.projectId);
      const garment = currentGarment(target);
      editor.change(target.projectId, target.garmentId, garment.description, text);
      await editor.flush(target.projectId);
      close();
    }} />;
  }
  return { start, dialog };
}
