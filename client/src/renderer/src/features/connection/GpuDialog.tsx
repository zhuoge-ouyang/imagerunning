import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { GpuScan, Id } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import type { Failure } from '../../state/workbench';
import styles from '../../app/dialogs.module.css';

export function GpuDialog({ scan, busy, demo, failure, onRelease, close }: {
  scan: GpuScan; busy: boolean; demo: boolean; failure: Failure | null; close: () => void;
  onRelease: (ids: Id[], mode: 'free' | 'close') => void;
}) {
  const [selected, setSelected] = useState<Id[]>([]);
  const [closeScan, setCloseScan] = useState<GpuScan | null>(null);
  const [confirmFree, setConfirmFree] = useState(false);

  const occupants = scan.occupants.filter(({ id }) => selected.includes(id));
  const canFree = occupants.length > 0 && occupants.every(({ canFree }) => canFree);
  const missingPid = occupants.some(({ pid }) => pid === null);
  const canClose = occupants.length > 0 && !missingPid;
  const confirmClose = closeScan === scan;

  function release(mode: 'free' | 'close') {
    onRelease(occupants.map(({ id }) => id), mode);
    setSelected([]);
    setConfirmFree(false);
    setCloseScan(null);
  }

  return <Dialog title={scan.occupants.length ? '检测到显存占用' : '显存检查'} close={close} footer={<>
    <Button disabled={busy} onClick={close}>{scan.occupants.length ? '跳过' : '关闭'}</Button>
    {scan.occupants.length > 0 && <>
      <Button variant={canFree && !confirmClose ? 'primary' : undefined} disabled={!canFree || busy} onClick={() => {
        if (demo || confirmFree) void release('free');
        else { setCloseScan(null); setConfirmFree(true); }
      }}>{confirmFree ? '确认释放所选显存' : '只释放显存'}</Button>
      <span title={missingPid ? '无法确定所选占用者的 PID，不能关闭进程。' : undefined}>
        <Button variant={!canFree || confirmClose ? 'primary' : undefined} disabled={!canClose || busy} onClick={() => {
          if (confirmClose) void release('close');
          else { setConfirmFree(false); setCloseScan(scan); }
        }}>{confirmClose ? '确认关闭所选进程' : '关闭所选进程'}</Button>
      </span>
    </>}
  </>}>
    <div className={styles.form}>
      {scan.device && <p>{scan.device.name} · 可用 {scan.device.vramFreeMB} / {scan.device.vramTotalMB} MB</p>}
      {scan.occupants.length === 0 && <p>未发现其他显存占用。</p>}
      {scan.occupants.map((item) => <label key={item.id} className={styles.occupant}>
        <input type="checkbox" checked={selected.includes(item.id)} disabled={busy} onChange={(event) => {
          setCloseScan(null);
          setConfirmFree(false);
          setSelected(event.currentTarget.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id));
        }} />
        <span><strong>{item.name}</strong><small>端口 {item.port ?? '未知'} · PID {item.pid ?? '未知'} · 显存 {item.vramUsedMB === null ? '未知' : `${item.vramUsedMB} MB`}</small></span>
      </label>)}
      {confirmFree && <p className={styles.caution}><AlertTriangle size={16} />所选 ComfyUI 将卸载模型，进程继续运行。</p>}
      {confirmClose && <p className={styles.caution}><AlertTriangle size={16} />关闭进程会中断该进程正在执行的作业。</p>}
      {failure && <ErrorNotice {...failure} />}
    </div>
  </Dialog>;
}
