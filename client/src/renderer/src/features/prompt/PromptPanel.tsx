import { useId, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { Braces, FileText, Sparkles } from 'lucide-react';
import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import type { Angle, PromptState } from '@shared/types';
import { Button } from '../../components/controls';
import styles from './prompt.module.css';

export type PromptTab = 'common' | Angle;
const tabs: PromptTab[] = ['common', ...ANGLES];

export function PromptPanel({ prompt, tab, height, onTab, onResize, onTemplate, onOptimize, onFinal }: {
  prompt: PromptState;
  tab: PromptTab;
  height: number;
  onTab: (tab: PromptTab) => void;
  onResize: (height: number) => void;
  onTemplate: (kind: 'fitting' | 'output') => void;
  onOptimize: () => void;
  onFinal: () => void;
}) {
  const id = useId();
  const drag = useRef<{ y: number; height: number }>(null);
  const tabRefs = useRef<Partial<Record<PromptTab, HTMLButtonElement | null>>>({});
  const text = tab === 'common' ? prompt.common : prompt.perAngle[tab];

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
  return <section className={styles.prompt} aria-labelledby={`${id}-heading`} style={{ height }}>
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
        <Button onClick={() => onTemplate('fitting')}><FileText size={15} />换装模板</Button>
        <Button onClick={() => onTemplate('output')}>出片模板</Button>
        <Button onClick={onOptimize}><Sparkles size={15} />AI 优化</Button>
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
      <Button className={styles.final} variant="text" onClick={onFinal}><Braces size={15} />查看最终提示词</Button>
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className={styles.textBox}>
      <textarea readOnly aria-label="提示词内容" value={text} placeholder={tab === 'common' ? '暂无通用补充' : `暂无${ANGLE_LABEL[tab]}补充`} />
    </div>
  </section>;
}
