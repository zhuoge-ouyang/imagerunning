import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Braces, FileText } from 'lucide-react';
import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import type { Angle, GarmentId, Project } from '@shared/types';
import { Button } from '../../components/controls';
import { reportFailure } from '../../state/workbench';
import type { OptimizerAction } from '../optimizer/GarmentOptimizer';
import { GarmentDescriptionGuide } from './GarmentDescriptionGuide';
import { OutputSettingsDialog } from './OutputSettingsDialog';
import { FinalPromptDialog } from './PromptPreview';
import { TemplateDialog } from './TemplateDialog';
import type { PromptEditor, PromptField } from './usePromptEdits';
import styles from './prompt.module.css';

export type PromptTab = 'common' | Angle;
const tabs: PromptTab[] = ['common', ...ANGLES];

export function PromptPanel({ project, angle, editor, tab, height, onTab, onResize, canOptimize, onOptimize }: {
  project: Project;
  angle: Angle;
  editor: PromptEditor;
  tab: PromptTab;
  height: number;
  onTab: (tab: PromptTab) => void;
  onResize: (height: number) => void;
  canOptimize: boolean;
  onOptimize: (action: OptimizerAction, garmentId: GarmentId, text: string) => void;
}) {
  const id = useId();
  const drag = useRef<{ y: number; height: number }>(null);
  const tabRefs = useRef<Partial<Record<PromptTab, HTMLButtonElement | null>>>({});
  const panel = useRef<HTMLElement>(null);
  const [modal, setModal] = useState<'fitting' | 'output' | 'settings' | 'final'>();
  const close = () => setModal(undefined);

  useEffect(() => {
    function shortcuts(event: globalThis.KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat || event.isComposing ||
          event.defaultPrevented || (key !== 'z' && key !== 'y') || document.querySelector('dialog[open]')) return;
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

  function editorField(field: PromptField, label: string, saved: string, garment = false) {
    const fieldId = id + '-field-' + field;
    const text = editor.drafts[project.id]?.[field]?.value ?? saved;
    const category = project.garments.find(({ id }) => id === field)?.category;
    return <div key={field} className={styles.editField}>
      <div className={styles.fieldHeading}>
        <label htmlFor={fieldId}>{label}</label>
        {garment && (field === 'g1' || field === 'g2') && <span className={styles.aiActions}
          title={canOptimize ? undefined : '先在全局设置里配置云端服务'} tabIndex={canOptimize ? undefined : 0}>
          <Button variant="text" disabled={!canOptimize} onClick={() => onOptimize('describe', field, text)}>AI 写描述</Button>
          <Button variant="text" disabled={!canOptimize || !text.trim()} onClick={() => onOptimize('refine', field, text)}>润色</Button>
        </span>}
      </div>
      <textarea id={fieldId} value={text}
        onChange={(event) => editor.change(project.id, field, saved, event.currentTarget.value,
          (event.nativeEvent as InputEvent).isComposing)}
        onCompositionEnd={(event) => editor.change(project.id, field, saved, event.currentTarget.value)} />
      {category && <GarmentDescriptionGuide id={fieldId + '-guide'} category={category} value={text} />}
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
  return <section ref={panel} className={styles.prompt} aria-labelledby={`${id}-heading`} style={{ height }}>
    <div className={styles.grip} tabIndex={0} role="separator" aria-label="调整提示词区高度" aria-orientation="horizontal"
      aria-valuenow={height} aria-valuemin={106} aria-valuemax={340}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { y: event.clientY, height }; }}
      onPointerMove={resize} onLostPointerCapture={() => { drag.current = null; }} onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        onResize(height + (event.key === 'ArrowUp' ? 16 : -16));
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
        {project.garments.map(({ id, description }) => editorField(id,
          project.garments.length === 1 ? '服装描述' : '服装 ' + (id === 'g1' ? 'A' : 'B') + ' 描述', description, true))}
        {editorField('common', '通用补充', project.prompt.common)}
      </div> : editorField(tab, ANGLE_LABEL[tab] + '补充', project.prompt.perAngle[tab])}
    </div>
    {modal === 'final' && <FinalPromptDialog projectId={project.id} angle={angle} close={close} />}
    {(modal === 'fitting' || modal === 'output') && <TemplateDialog project={project} angle={angle} kind={modal}
      apply={(id) => editor.applyTemplate(project, modal, id)} removed={editor.forgetTemplate} close={close} />}
    {modal === 'settings' && <OutputSettingsDialog project={project} close={close} />}
  </section>;
}
