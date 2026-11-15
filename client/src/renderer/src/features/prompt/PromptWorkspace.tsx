import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { ANGLE_LABEL, ANGLES, GARMENT_DESCRIPTION_SECTIONS, LIMITS } from '@shared/constants';
import type { Angle, Id } from '@shared/types';
import { Button, ErrorNotice, IconButton } from '../../components/controls';
import { countEquivalentCharacters, descriptionSuggestions } from './descriptionGuide';
import { PromptAiActions, shownValue, type GarmentField, type OptimizeProps, type PromptInput } from './PromptFields';
import { promptError, readFinalPrompt } from './PromptPreview';
import type { PromptEditor, PromptField } from './usePromptEdits';
import styles from './prompt.module.css';

export type WorkspaceEntry = { field: PromptField; start: number; end: number; opener: HTMLElement };

export function PromptWorkspace({ projectId, inputs, angle, editor, entry, close, canOptimize, onOptimize }: OptimizeProps & {
  projectId: Id;
  inputs: PromptInput[];
  angle: Angle;
  editor: PromptEditor;
  entry: WorkspaceEntry;
  close: () => void;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fields = useRef<Partial<Record<PromptField, HTMLTextAreaElement | null>>>({});
  const garments = inputs.filter((input): input is GarmentField => 'category' in input);
  const [garmentKey, setGarmentKey] = useState(entry.field);
  const garment = garments.find(({ key }) => key === garmentKey) ?? garments[0];
  const garmentText = shownValue(projectId, garment, editor);
  const suggestions = descriptionSuggestions(garment.category, garmentText);
  const [previewAngle, setPreviewAngle] = useState(angle);
  const [result, setResult] = useState<{ angle: Angle; prompt: string }>();
  const [error, setError] = useState<ReturnType<typeof promptError>>();
  const [composing, setComposing] = useState(false);
  const textRevision = JSON.stringify(inputs.map((input) => shownValue(projectId, input, editor)));
  const read = useEffectEvent(async () => {
    await editor.flush(projectId);
    const preview = await readFinalPrompt(projectId, previewAngle);
    return { angle: previewAngle, prompt: preview.prompt };
  });

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    const field = fields.current[entry.field];
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(entry.start, entry.end);
    field?.scrollIntoView({ block: 'nearest' });
    return () => {
      dialog.close();
      entry.opener.focus({ preventScroll: true });
    };
  }, [entry]);

  useEffect(() => {
    if (composing) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void read().then((latest) => {
        if (!active) return;
        setResult(latest);
        setError(undefined);
      }, (failure: unknown) => {
        if (active) setError(promptError(failure));
      });
    }, 500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [previewAngle, textRevision, composing]);

  const currentPrompt = result?.angle === previewAngle ? result.prompt : undefined;
  const length = currentPrompt === undefined ? undefined : countEquivalentCharacters(currentPrompt);

  function insert(label: string) {
    const breakLine = garmentText && !garmentText.endsWith('\n') ? '\n' : '';
    const next = garmentText + breakLine + label + ': ';
    editor.change(projectId, garment.key, garment.saved, next);
    requestAnimationFrame(() => {
      const field = fields.current[garment.key];
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(next.length, next.length);
      field?.scrollIntoView({ block: 'end' });
    });
  }

  return <dialog ref={dialogRef} className={styles.workspaceDialog} aria-labelledby={id} data-prompt-workspace
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    onKeyDown={(event) => {
      // Only the prompt undo/redo shortcuts should reach the workbench while this panel is open.
      if (!event.ctrlKey || !['z', 'y'].includes(event.key.toLowerCase())) event.stopPropagation();
    }}>
    <header className={styles.workspaceHeader}>
      <h2 id={id}>提示词编辑</h2>
      <IconButton label="关闭" onClick={close}><X size={20} /></IconButton>
    </header>
    <div className={styles.workspaceColumns}>
      <div className={styles.workspaceEditors}>
        {inputs.map((input) => {
          const { key, label, saved } = input;
          const fieldId = id + '-' + key;
          const text = shownValue(projectId, input, editor);
          return <section key={key} className={styles.workspaceField}>
            <div className={styles.fieldHeading}>
              <label htmlFor={fieldId}>{label}</label>
              {'category' in input &&
                <PromptAiActions field={input.key} text={text} canOptimize={canOptimize} onOptimize={onOptimize} />}
            </div>
            <textarea id={fieldId} value={text} ref={(field) => { fields.current[key] = field; }}
              onFocus={() => { if ('category' in input) setGarmentKey(input.key); }}
              onChange={(event) => editor.change(projectId, key, saved, event.currentTarget.value,
                (event.nativeEvent as InputEvent).isComposing)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={(event) => {
                editor.change(projectId, key, saved, event.currentTarget.value);
                setComposing(false);
              }} />
          </section>;
        })}
      </div>
      <aside className={styles.workspaceTools} aria-label="提示词辅助">
        <section className={styles.workspaceSection}>
          <div className={styles.fieldHeading}>
            <h3>最终提示词</h3>
            <select aria-label="最终提示词角度" value={previewAngle} onChange={(event) => setPreviewAngle(event.currentTarget.value as Angle)}>
              {ANGLES.map((item) => <option key={item} value={item}>{ANGLE_LABEL[item]}</option>)}
            </select>
          </div>
          {error ? <ErrorNotice title="读取最终提示词失败" error={error} />
            : currentPrompt === undefined ? <p role="status">正在读取提示词…</p>
              : <pre className={styles.finalText} tabIndex={0} aria-label="提示词原文">{currentPrompt}</pre>}
          {length !== undefined && <p className={length > LIMITS.promptSoftLength ? styles.warning : styles.length}>
            {length.toLocaleString('zh-CN')} / {LIMITS.promptSoftLength.toLocaleString('zh-CN')} 英文等效字符
            {length > LIMITS.promptSoftLength && ' · 已超过建议长度，生成可能更慢'}
          </p>}
        </section>
        <section className={styles.workspaceSection}>
          <div className={styles.fieldHeading}>
            <h3>分节填写提示</h3>
            {garments.length > 1 && <select aria-label="填写提示对应的服装" value={garment.key}
              onChange={(event) => setGarmentKey(event.currentTarget.value as PromptField)}>
              {garments.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>}
          </div>
          <p className={styles.guideNote}>第一行写明品类、主色、长度和廓形。</p>
          <ul className={styles.sectionTips}>
            {GARMENT_DESCRIPTION_SECTIONS[garment.category].map(({ id: sectionId, zh, en, hint }) => <li key={sectionId}>
              <div><strong>{zh}</strong><p>{hint}</p></div>
              <Button variant="text" aria-label={'插入' + zh} onClick={() => insert(en)}>插入</Button>
            </li>)}
          </ul>
          <p className={styles.guideNote}>服装参考是人台照或平铺图时，模型看不出长度和蓬度，要在描述里写清。</p>
        </section>
        {suggestions.length > 0 && <section className={styles.workspaceSection}>
          <h3>描述建议</h3>
          <ul className={styles.descriptionWarnings} aria-label="描述建议">
            {suggestions.map((message) => <li key={message}>{message}</li>)}
          </ul>
        </section>}
      </aside>
    </div>
  </dialog>;
}
