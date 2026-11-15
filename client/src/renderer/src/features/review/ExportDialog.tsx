import { useRef, useState } from 'react';
import { Download, FolderOpen } from 'lucide-react';
import { ANGLES, ANGLE_LABEL } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { Angle, AppErrorShape, AppSettings, ExportRecord, Project, StaleReason } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import { selectedResult } from './reviewState';
import styles from './review.module.css';

export function ExportDialog({ project, prefs, stale, close, onExported }: {
  project: Project;
  prefs: AppSettings['export'];
  stale: (angle: Angle) => StaleReason[];
  close: () => void;
  onExported: (record: ExportRecord) => void;
}) {
  const [angles, setAngles] = useState(() => ANGLES.filter((angle) => project.angles[angle].review === 'approved'));
  const [dir, setDir] = useState<string | null>(null);
  const [includeSheet, setIncludeSheet] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [record, setRecord] = useState<ExportRecord>();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppErrorShape>();
  const eligible = ANGLES.filter((angle) => project.angles[angle].enabled && selectedResult(project, angle));
  const selected = eligible.filter((angle) => angles.includes(angle));
  const unapproved = selected.filter((angle) => project.angles[angle].review !== 'approved');
  const changed = selected.filter((angle) => stale(angle).length).map((angle) => ANGLE_LABEL[angle]);
  const sheet = selected.length === ANGLES.length;

  function safelyClose() {
    if (!pending.current) close();
  }

  async function act(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (err) {
      setError(err instanceof StudioError ? err.appError : makeError('UNKNOWN', String(err)));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function submit(allowUnapproved: boolean) {
    void act(async () => {
      const result = await window.api.exporter.run(project.id, {
        angles: selected, dir, contactSheet: sheet && includeSheet, allowUnapproved,
      });
      setRecord(result);
      setConfirm(false);
      onExported(result);
    });
  }

  if (record) return <Dialog title="导出完成" close={safelyClose} footer={<>
    <Button disabled={busy} onClick={safelyClose}>完成</Button>
    <Button variant="primary" disabled={busy} onClick={() => void act(() => window.api.exporter.openFolder(record.dir))}>
      <FolderOpen size={17} />打开文件夹
    </Button>
  </>}>
    <div className={styles.exportDone}>
      <p title={record.dir}>{record.dir}</p>
      <ul aria-label="已导出文件">{record.files.map(({ fileName }) => <li key={fileName}>{fileName}</li>)}</ul>
      {error && <ErrorNotice title="打开文件夹失败" error={error} />}
    </div>
  </Dialog>;

  return <Dialog title={confirm ? '确认导出未通过的图片' : '导出 PNG'} close={safelyClose} footer={confirm ? <>
    <Button disabled={busy} onClick={() => { setConfirm(false); setError(undefined); }}>返回</Button>
    <Button variant="primary" disabled={busy || !selected.length} onClick={() => submit(true)}>仍然导出</Button>
  </> : <>
    <Button disabled={busy} onClick={safelyClose}>取消</Button>
    <Button variant="primary" disabled={busy || !selected.length} onClick={() => {
      if (unapproved.length) setConfirm(true);
      else submit(false);
    }}><Download size={17} />导出</Button>
  </>}>
    <div className={styles.exportOptions}>
      {confirm ? <p>{unapproved.map((angle) => ANGLE_LABEL[angle]).join('、') || '所选角度'}将按当前选中的成片导出。请确认其中尚未通过审核的图片可以交付。</p>
        : <>
          <fieldset disabled={busy}>
            <legend>导出角度</legend>
            <div>{ANGLES.map((angle) => {
              const state = project.angles[angle];
              const available = eligible.includes(angle);
              const status = !state.enabled ? '已关闭' : !available ? '无成片' :
                state.review === 'approved' ? '已通过' : state.review === 'needs_fix' ? '需返修' : '待审核';
              return <label key={angle}>
                <input type="checkbox" disabled={!available} checked={selected.includes(angle)} aria-label={ANGLE_LABEL[angle]}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setAngles((previous) => checked ? [...previous, angle] : previous.filter((item) => item !== angle));
                    if (!checked) setIncludeSheet(false);
                  }} />
                {ANGLE_LABEL[angle]} <small>{status}</small>
              </label>;
            })}</div>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>导出目录</legend>
            <p title={dir ?? undefined}>{dir ?? '任务目录下的 exports'}</p>
            <div>
              <Button onClick={() => void act(async () => {
                const chosen = await window.api.settings.pickDirectory('选择导出目录', dir ?? prefs.lastDir ?? undefined);
                if (chosen !== null) setDir(chosen);
              })}>选择目录…</Button>
              {prefs.lastDir && dir !== prefs.lastDir && <Button onClick={() => setDir(prefs.lastDir)}>使用上次目录</Button>}
              {dir !== null && <Button variant="text" onClick={() => setDir(null)}>恢复默认目录</Button>}
            </div>
          </fieldset>
          <label title={sheet ? undefined : '请选中正面、侧面和背面'}>
            <input type="checkbox" checked={sheet && includeSheet} disabled={!sheet || busy}
              onChange={(event) => setIncludeSheet(event.currentTarget.checked)} />同时导出三视图拼板
          </label>
          <small>{prefs.keepMetadata ? '保留单张 PNG 的 ComfyUI 生成参数' : '移除单张 PNG 的生成参数和元数据'}</small>
        </>}
      {changed.length > 0 && <p className={styles.exportWarning}>{changed.join('、')}的生成条件已变更，将导出当前选中的成片。</p>}
      {error && <ErrorNotice title="导出 PNG 失败" error={error} />}
    </div>
  </Dialog>;
}
