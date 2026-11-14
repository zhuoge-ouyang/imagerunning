import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { AlertCircle, X } from 'lucide-react';
import type { AppErrorShape } from '@shared/types';
import styles from './controls.module.css';

type Variant = 'primary' | 'secondary' | 'outline' | 'text';
export function Button({ variant = 'secondary', className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type="button" className={[styles.button, styles[variant], className].filter(Boolean).join(' ')} {...props} />;
}

export function IconButton({ label, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <Button variant="text" type="button" className={styles.icon} aria-label={label} title={label} {...props}>{children}</Button>;
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'blue' | 'green' | 'amber' | 'red' }) {
  return <span className={`${styles.badge} ${styles[tone]}`}>{children}</span>;
}

export function Popup({ label, trigger, children, align = 'start' }: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'start' | 'end';
}) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  return <div ref={root} className={styles.popup} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  }}>
    <button type="button" className={styles.popupTrigger} ref={button} aria-label={label} aria-expanded={open}
      aria-controls={panelId} onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <div id={panelId} className={`${styles.popupPanel} ${styles[align]}`}>
      {children(() => { setOpen(false); button.current?.focus(); })}
    </div>}
  </div>;
}

export function Dialog({ title, children, footer, close, wide = false }: {
  title: string; children: ReactNode; footer?: ReactNode; close: () => void; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  return <dialog ref={ref} aria-labelledby={titleId} className={`${styles.dialog} ${wide ? styles.wide : ''}`}
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <header className={styles.dialogHeader}>
      <h2 id={titleId}>{title}</h2>
      <IconButton label="关闭" onClick={close}><X size={20} /></IconButton>
    </header>
    <div className={styles.dialogBody}>{children}</div>
    {footer && <footer className={styles.dialogFooter}>{footer}</footer>}
  </dialog>;
}

export function ConfirmDialog({ title, children, action, onConfirm, onClose }: {
  title: string; children: ReactNode; action: string; onConfirm: () => void; onClose: () => void;
}) {
  return <Dialog title={title} close={onClose} footer={<>
    <Button onClick={onClose}>取消</Button>
    <Button variant="primary" onClick={onConfirm}>{action}</Button>
  </>}>{children}</Dialog>;
}

export function ErrorNotice({ title, error, onClose }: { title: string; error: AppErrorShape; onClose?: () => void }) {
  return <section className={styles.error} role="alert">
    <AlertCircle size={19} aria-hidden="true" />
    <div>
      <strong>{title}</strong>
      <p>{error.message}</p>
      <p>{error.recovery}</p>
      {error.detail && <details><summary>技术细节</summary><pre>{error.detail}</pre></details>}
    </div>
    {onClose && <IconButton label="关闭提示" onClick={onClose}><X size={16} /></IconButton>}
  </section>;
}

export function Toast({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return <div className={styles.toast} role="status">{children}<IconButton label="关闭提示" onClick={onClose}><X size={16} /></IconButton></div>;
}

export function ProgressBar({ value, label }: { value?: number; label: string }) {
  return <progress className={styles.progress} aria-label={label} value={value} max={1} />;
}
