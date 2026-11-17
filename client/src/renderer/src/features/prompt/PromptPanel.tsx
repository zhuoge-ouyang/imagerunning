import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Braces, FileText } from 'lucide-react';
import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import type { Angle, Project } from '@shared/types';
import { Button } from '../../components/controls';
import { reportFailure } from '../../state/workbench';
import { PromptWorkspace, type WorkspaceEntry } from './PromptWorkspace';
import { inputsFor, PromptAiActions, shownValue, type OptimizeProps, type PromptInput } from './PromptFields';
import { GarmentDescriptionGuide } from './GarmentDescriptionGuide';
import { OutputSettingsDialog } from './OutputSettingsDialog';
import { FinalPromptDialog } from './PromptPreview';
import { TemplateDialog } from './TemplateDialog';
import type { PromptEditor } from './usePromptEdits';
import { MIN_PROMPT_HEIGHT } from './usePromptHeight';
import styles from './prompt.module.css';

export type PromptTab = 'common' | Angle;
const tabs: PromptTab[] = ['common', ...ANGLES];

export function PromptPanel({ project, angle, editor, tab, height, maxHeight, onTab, onResize, canOptimize, onOptimize }: {
  project: Project;
  angle: Angle;
  editor: PromptEditor;
  tab: PromptTab;
  height: number;
  maxHeight: number;
  onTab: (tab: PromptTab) => void;
  onResize: (height: number) => void;
} & OptimizeProps) {
  const id = useId();
  const drag = useRef<{ y: number; height: number }>(null);
  const tabRefs = useRef<Partial<Record<PromptTab, HTMLButtonElement | null>>>({});
  const panel = useRef<HTMLElement>(null);
  const [modal, setModal] = useState<'fitting' | 'output' | 'settings' | 'final'>();
  const close = () => setModal(undefined);
  const [workspace, setWorkspace] = useState<WorkspaceEntry>();
  const inputs = inputsFor(project);

  useEffect(() => {
    function shortcuts(event: globalThis.KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat || event.isComposing ||
          event.defaultPrevented || (key !== 'z' && key !== 'y') ||
          document.querySelector('dialog[open]:not([data-prompt-workspace])')) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable="true"]') &&
          !panel.current?.contains(event.target)) return;
      event.preventDefault();
      void editor.move(project.id, key === 'z' ? 'undo' : 'redo');
    }
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, [editor, project.id]);

  async function open(next: NonNullable<typeof modal>) {
    try {
      await editor.flush(project.id);
      setModal(next);
    } catch (error) {
      reportFailure('保存提示词失败', error);
    }
  }

  function editorField(input: PromptInput) {
    const { key, label, saved } = input;
    const fieldId = id + '-field-' + key;
    const text = shownValue(project.id, input, editor);
    return <div key={key} className={styles.editField}>
      <div className={styles.fieldHeading}>
        <label htmlFor={fieldId}>{label}</label>
        <div className={styles.fieldTools}>
          {'category' in input && <PromptAiActions field={input.key} text={text} canOptimize={canOptimize} onOptimize={onOptimize} />}
          <Button variant="text" aria-label={'展开 · ' + label} onClick={(event) => {
            setWorkspace({ field: key, start: text.length, end: text.length, opener: event.currentTarget });
          }}>展开</Button>
        </div>
      </div>
      <textarea id={fieldId} value={text} onClick={(event) => {
        const opener = event.currentTarget;
        setWorkspace({ field: key, start: opener.selectionStart, end: opener.selectionEnd, opener });
      }} onChange={(event) => editor.change(project.id, key, saved, event.currentTarget.value,
        (event.nativeEvent as InputEvent).isComposing)}
        onCompositionEnd={(event) => editor.change(project.id, key, saved, event.currentTarget.value)} />
      {'category' in input && <div className={styles.guideSlot}>
        <GarmentDescriptionGuide id={fieldId + '-guide'} category={input.category} value={text} />
      </div>}
    </div>;
  }

  function resize(event: PointerEvent<HTMLDivElement>) {
    if (drag.current) onResize(drag.current.height + drag.current.y - event.clientY);
  }
  function navigate(event: KeyboardEvent, index: number) {
    const target = event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
    if (target === null) return;
    event.preventDefault();
    onTab(tabs[target]);
    tabRefs.current[tabs[target]]?.focus();
  }
  const sizing = { '--prompt-height': height + 'px', '--prompt-max-height': maxHeight + 'px' } as CSSProperties;
  return <section ref={panel} className={styles.prompt} aria-labelledby={`${id}-heading`} style={sizing}>
    <div className={styles.grip} tabIndex={0} role="separator" aria-label="调整提示词区高度" aria-orientation="horizontal"
      aria-valuenow={height} aria-valuemin={MIN_PROMPT_HEIGHT} aria-valuemax={maxHeight}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { y: event.clientY, height }; }}
      onPointerMove={resize} onLostPointerCapture={() => { drag.current = null; }} onKeyDown={(event) => {
        const next = event.key === 'ArrowUp' ? height + 16 : event.key === 'ArrowDown' ? height - 16
          : event.key === 'Home' ? MIN_PROMPT_HEIGHT : event.key === 'End' ? maxHeight : undefined;
        if (next === undefined) return;
        event.preventDefault();
        onResize(next);
      }} />
    <div className={styles.row}>
      <h2 id={`${id}-heading`}>提示词</h2>
      <div className={styles.actions}>
        <Button onClick={() => void open('fitting')}><FileText size={15} />换装模板</Button>
        <Button onClick={() => void open('output')}>出片模板</Button>
        <Button onClick={() => void open('settings')}>出片设置</Button>
      </div>
    </div>
    <div className={styles.row}>
      <div className={styles.tabs} role="tablist" aria-label="提示词角度">
        {tabs.map((item, index) => <button type="button" key={item} role="tab" id={`${id}-${item}`}
          ref={(button) => { tabRefs.current[item] = button; }} aria-selected={tab === item} aria-controls={`${id}-panel`}
          tabIndex={tab === item ? 0 : -1} onClick={() => onTab(item)} onKeyDown={(event) => navigate(event, index)}>
          {item === 'common' ? '通用' : ANGLE_LABEL[item]}
        </button>)}
      </div>
      <Button className={styles.final} variant="text" onClick={() => void open('final')}><Braces size={15} />查看最终提示词</Button>
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className={styles.textBox}>
      {tab === 'common' ? <div className={styles.commonFields} style={{ gridTemplateColumns: 'repeat(' + (project.garments.length + 1) + ', minmax(0, 1fr))' }}>
        {inputs.filter((input) => 'category' in input || input.key === 'common').map(editorField)}
      </div> : inputs.filter((input) => input.key === tab).map(editorField)}
    </div>
    {modal === 'final' && <FinalPromptDialog projectId={project.id} angle={angle} close={close} />}
    {(modal === 'fitting' || modal === 'output') && <TemplateDialog project={project} angle={angle} kind={modal}
      apply={(id) => editor.applyTemplate(project, modal, id)} removed={editor.forgetTemplate} close={close} />}
    {modal === 'settings' && <OutputSettingsDialog project={project} close={close} />}
    {workspace && <PromptWorkspace projectId={project.id} inputs={inputs} angle={angle} editor={editor} entry={workspace}
      close={() => setWorkspace(undefined)} canOptimize={canOptimize} onOptimize={onOptimize} />}
  </section>;
}
