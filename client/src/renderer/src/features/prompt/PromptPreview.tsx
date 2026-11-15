import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { ANGLE_LABEL } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import { assetUrl } from '@shared/ipc';
import type { Angle, Id, TemplatePreview } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import styles from './prompt.module.css';

export function promptError(error: unknown) {
  return error instanceof StudioError ? error.appError : makeError('UNKNOWN', String(error));
}

export function PromptPreview({ projectId, preview }: { projectId: Id; preview: TemplatePreview }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<ReturnType<typeof promptError>>();
  if (!preview.inputs.some(({ picture, role }) => picture === 1 && role === 'model_base')) {
    return <p>当前角度缺少模特底图。添加底图后可查看 Picture 编号和提示词原文。</p>;
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(preview.prompt);
      setCopied(true);
    } catch (failure) {
      setError(promptError(failure));
    }
  }
  return <div className={styles.preview}>
    {preview.warnings.map(({ code, message }) => <p key={code} className={styles.warning} role="status">{message}</p>)}
    <ul className={styles.references} aria-label="Picture 参考图">
      {preview.inputs.map(({ picture, assetId, label, mirrored }) => <li key={picture}>
        <img src={assetUrl(projectId, assetId)} alt="" className={mirrored ? styles.mirrored : undefined} />
        <span><strong>{'<Picture ' + picture + '>'}</strong><br /><span>{label}</span></span>
      </li>)}
    </ul>
    <pre className={styles.finalText} tabIndex={0} aria-label="提示词原文">{preview.prompt}</pre>
    <div className={styles.dialogActions}>
      <Button onClick={() => void copy()}><Copy size={15} />{copied ? '已复制' : '复制提示词'}</Button>
    </div>
    {error && <ErrorNotice title="复制提示词失败" error={error} onClose={() => setError(undefined)} />}
  </div>;
}

export async function readFinalPrompt(projectId: Id, angle: Angle): Promise<TemplatePreview> {
  const api = window.api.generation;
  const [spec, readiness] = await Promise.all([api.preview(projectId, angle), api.readiness(projectId)]);
  return {
    prompt: spec.prompt,
    inputs: spec.inputs,
    warnings: readiness.angles[angle].warnings.filter(({ code }) =>
      code === 'PROMPT_SOFT_LENGTH' || code === 'LOW_RES_REF' || code === 'ASPECT_MISMATCH'),
  };
}

export function FinalPromptDialog({ projectId, angle, close }: { projectId: Id; angle: Angle; close: () => void }) {
  const [preview, setPreview] = useState<TemplatePreview>();
  const [error, setError] = useState<ReturnType<typeof promptError>>();

  useEffect(() => {
    let alive = true;
    void readFinalPrompt(projectId, angle).then((final) => {
      if (alive) setPreview(final);
    }, (error: unknown) => {
      if (alive) setError(promptError(error));
    });
    return () => { alive = false; };
  }, [projectId, angle]);

  return <Dialog title={'最终提示词 · ' + ANGLE_LABEL[angle]} close={close}>
    {error ? <ErrorNotice title="读取最终提示词失败" error={error} /> : preview
      ? <PromptPreview projectId={projectId} preview={preview} /> : <p role="status">正在读取提示词…</p>}
  </Dialog>;
}
