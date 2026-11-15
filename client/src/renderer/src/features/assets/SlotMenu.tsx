import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import styles from './assets.module.css';

export interface SlotMenuAction {
  label: string;
  run: () => void;
  checked?: boolean;
}

export function SlotMenu({ x, y, anchor, actions, close }: {
  x: number;
  y: number;
  anchor: HTMLButtonElement;
  actions: SlotMenuAction[];
  close: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menu.current!;
    const margin = 8;
    element.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - element.offsetWidth - margin))}px`;
    element.style.top = `${Math.max(margin, Math.min(y, window.innerHeight - element.offsetHeight - margin))}px`;
    element.querySelector('button')?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!element.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', close);
    };
  }, [anchor, close, x, y]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      anchor.focus();
      return;
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const active = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const last = buttons.length - 1;
    const next = event.key === 'ArrowDown' ? (active + 1) % buttons.length :
      event.key === 'ArrowUp' ? (active + last) % buttons.length :
      event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  return createPortal(<div ref={menu} role="menu" aria-label="素材操作" className={styles.contextMenu}
    onKeyDown={navigate} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
    }}>
    {actions.map(({ label, run, checked }) =>
      <button key={label} type="button" role={checked === undefined ? 'menuitem' : 'menuitemradio'}
        aria-checked={checked} onClick={() => {
          close();
          anchor.focus();
          run();
        }}>{label}{checked && <span aria-hidden="true">✓</span>}</button>)}
  </div>, document.body);
}
