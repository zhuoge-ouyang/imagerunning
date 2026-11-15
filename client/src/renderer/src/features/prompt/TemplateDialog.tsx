import { useEffect, useState } from 'react';
import type { Angle, Project, TemplatePreview, TemplateSummary } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import { PromptPreview, promptError } from './PromptPreview';
import styles from './prompt.module.css';

export function TemplateDialog({ project, angle, kind, apply, removed, close }: {
  project: Project;
  angle: Angle;
  kind: TemplateSummary['kind'];
  apply: (id: string) => Promise<void>;
  removed: (id: string) => void;
  close: () => void;
}) {
  const api = window.api.templates;
  const currentId = kind === 'fitting' ? project.prompt.fittingTemplateId : project.prompt.outputPresetId;
  const [templates, setTemplates] = useState<TemplateSummary[]>();
  const [selectedId, setSelectedId] = useState(currentId);
  const [preview, setPreview] = useState<TemplatePreview>();
  const [name, setName] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; error: ReturnType<typeof promptError> }>();
  const items = templates?.filter((template) => template.kind === kind &&
    (template.outfitTypes === null || template.outfitTypes.includes(project.outfitType)));
  const selected = items?.find(({ id }) => id === selectedId) ?? items?.[0];

  useEffect(() => {
    let alive = true;
    void api.list().then((list) => { if (alive) setTemplates(list); },
      (failure: unknown) => { if (alive) setError({ title: '读取模板失败', error: promptError(failure) }); });
    return () => { alive = false; };
  }, [api]);

  async function run(title: string, action: () => Promise<void>) {
    setError(undefined);
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError({ title, error: promptError(failure) });
    } finally {
      setBusy(false);
    }
  }

  function choose(id: string) {
    setSelectedId(id);
    setPreview(undefined);
    setName(undefined);
    setConfirmDelete(false);
    setError(undefined);
  }

  return <Dialog title={kind === 'fitting' ? '换装模板' : '出片模板'} close={() => { if (!busy) close(); }}
    footer={selected && <>
      <Button disabled={busy} onClick={() => void run('预览模板失败', async () => {
        setPreview(await api.preview(project.id, angle, selected.id));
      })}>预览</Button>
      <Button variant="primary" disabled={busy || selected.id === currentId} onClick={() =>
        void run('应用模板失败', async () => { await apply(selected.id); close(); })}>应用</Button>
    </>}>
    <div className={styles.templateContent}>
      {error && <ErrorNotice {...error} onClose={() => setError(undefined)} />}
      {!templates && !error && <p role="status">正在读取模板…</p>}
      {items?.length === 0 && <p>当前品类暂无可用模板。</p>}
      {selected && <fieldset className={styles.templateChoices} disabled={busy}>
        <legend className={styles.srOnly}>选择模板</legend>
        {items?.map((item) => <label key={item.id}>
          <input type="radio" name="template" checked={selected.id === item.id} onChange={() => choose(item.id)} />
          <span>{item.name}</span>
          {item.id === currentId && <small>当前使用</small>}
        </label>)}
      </fieldset>}
      {selected && <div className={styles.dialogActions}>
        <Button disabled={busy} onClick={() => { setName(selected.name + ' 副本'); setConfirmDelete(false); }}>另存为自定义模板</Button>
        {!selected.builtin && <Button disabled={busy} onClick={() => { setConfirmDelete(true); setName(undefined); }}>删除自定义模板</Button>}
        {selected.defaultOutput && <Button disabled={busy} onClick={() => void run('应用默认出片设置失败', async () => {
          const patch = selected.defaultOutput!;
          await window.api.edit.apply(project.id, { type: 'setOutput', patch });
          close();
        })}>使用模板默认出片设置</Button>}
      </div>}
      {name !== undefined && selected && <form className={styles.dialogActions} onSubmit={(event) => {
        event.preventDefault();
        void run('保存自定义模板失败', async () => {
          const saved = await api.saveAs(selected.id, name);
          setTemplates((list) => [...(list ?? []), saved]);
          choose(saved.id);
        });
      }}>
        <label className={styles.templateName}>模板名称<input value={name} required maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
        <Button disabled={busy || !name.trim()} type="submit">保存模板</Button>
        <Button disabled={busy} onClick={() => setName(undefined)}>取消</Button>
      </form>}
      {confirmDelete && selected && <div className={styles.confirmDelete}>
        <p>删除「{selected.name}」？</p>
        <div className={styles.dialogActions}>
          <Button disabled={busy} variant="primary" onClick={() => void run('删除模板失败', async () => {
            await api.remove(selected.id);
            setTemplates((list) => list?.filter(({ id }) => id !== selected.id));
            removed(selected.id);
            choose(currentId);
          })}>确认删除</Button>
          <Button disabled={busy} onClick={() => setConfirmDelete(false)}>取消</Button>
        </div>
      </div>}
      {preview && <PromptPreview key={preview.prompt} projectId={project.id} preview={preview} />}
    </div>
  </Dialog>;
}
