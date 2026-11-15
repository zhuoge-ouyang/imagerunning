import { useState } from 'react';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import type { DeepPartial } from '@shared/ipc';
import type { AppSettings, ConnectionReport } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import { reportFailure, useWorkbench, type Failure } from '../../state/workbench';
import styles from '../../app/dialogs.module.css';
import { OptimizerSettings } from '../optimizer/OptimizerSettings';

interface SettingsProps {
  settings: AppSettings;
  connection: ConnectionReport | null;
  failure: Failure | null;
  busy: boolean;
  demo: boolean;
  close: () => void;
  onCheck: () => void;
  onScan: () => void;
  onSave: (patch: DeepPartial<AppSettings>) => void;
}

export function SettingsDialog({ settings, connection, failure, busy, demo, close, onCheck, onScan, onSave }: SettingsProps) {
  const [url, setUrl] = useState(settings.comfy.url);
  const [checkOnStartup, setCheckOnStartup] = useState(settings.gpu.checkOnStartup);
  const [exportSettings, setExport] = useState(settings.export);

  const [installDir, setInstallDir] = useState(settings.comfy.installDir);
  const [pythonExe, setPythonExe] = useState(settings.comfy.pythonExe);
  const [mainPy, setMainPy] = useState(settings.comfy.mainPy);
  const [autoStart, setAutoStart] = useState(settings.comfy.autoStart);
  const [timeout, setTimeoutSec] = useState(String(settings.comfy.jobTimeoutSec));
  const [operation, setOperation] = useState(false);

  const [log, setLog] = useState<string>();
  const connectionDirty = url.trim() !== settings.comfy.url || installDir.trim() !== settings.comfy.installDir ||
    pythonExe.trim() !== settings.comfy.pythonExe || mainPy.trim() !== settings.comfy.mainPy;
  const pending = busy || operation;
  const timeoutSec = Number(timeout);
  const validTimeout = Number.isFinite(timeoutSec) && timeoutSec > 0 && timeoutSec * 1000 <= 2 ** 31 - 1;

  async function runConnection(title: string, action: () => Promise<void>) {
    useWorkbench.setState({ failure: null });
    setOperation(true);
    try { await action(); }
    catch (error) { reportFailure(title, error); }
    finally { setOperation(false); }
  }

  function save() {
    const patch: DeepPartial<AppSettings> = {
      comfy: {
        url: url.trim(), installDir: installDir.trim(), pythonExe: pythonExe.trim(), mainPy: mainPy.trim(),
        autoStart, jobTimeoutSec: timeoutSec,
      },
      gpu: { checkOnStartup }, export: { naming: exportSettings.naming, keepMetadata: exportSettings.keepMetadata },
    };
    onSave(patch);
  }

  return <Dialog title="全局设置" close={close} footer={<>
    <Button onClick={close}>取消</Button>
    <Button variant="primary" disabled={pending || !url.trim() || !validTimeout} onClick={save}>保存设置</Button>
  </>}>
    <div className={styles.form}>
      <h3>生图模型</h3>
      <label className={styles.field}><span>运行方式</span><select defaultValue="local"><option value="local">本地 · ComfyUI</option></select></label>
      <label className={styles.field}><span>服务地址</span><input value={url} onChange={(event) => setUrl(event.currentTarget.value)} /></label>
      <label className={styles.field}><span>生图模型</span><select defaultValue="h3"><option value="h3">MiniMax H3 Image</option></select></label>
      {!demo && <details className={styles.settingGroup}>
        <summary><ChevronRight size={16} />本地启动与超时</summary>
        <div className={styles.form}>
          <label className={styles.field}><span>安装目录</span><input value={installDir} onChange={(event) => setInstallDir(event.currentTarget.value)} /></label>
          <label className={styles.field}><span>Python 路径</span><input value={pythonExe} onChange={(event) => setPythonExe(event.currentTarget.value)} /></label>
          <label className={styles.field}><span>main.py 路径</span><input value={mainPy} onChange={(event) => setMainPy(event.currentTarget.value)} /></label>
          <label className={styles.field}><span>单张生成超时（秒）</span><input type="number" min="1" value={timeout}
            onChange={(event) => setTimeoutSec(event.currentTarget.value)} /></label>
          <label className={styles.checkbox}><input type="checkbox" checked={autoStart}
            onChange={(event) => setAutoStart(event.currentTarget.checked)} />启动工作台时启动 ComfyUI</label>
        </div>
      </details>}
      <div className={styles.connectionActions}>
        <Button disabled={pending || connectionDirty} onClick={onCheck}>测试连接</Button>
        {connectionDirty ? <span>保存连接设置后可测试</span>
          : connection?.ok ? <strong className={styles.connected}><CheckCircle2 size={17} />已连接</strong>
            : <span>{connection ? '连接异常' : '未检查'}</span>}
      </div>
      {!demo && <div className={styles.connectionActions}>
        <Button disabled={pending || connectionDirty || connection?.checks.some((check) => check.id === 'service' && check.ok)}
          onClick={() => runConnection('启动 ComfyUI 失败', async () => { await window.api.comfy.start(); })}>启动本地 ComfyUI</Button>
        <Button disabled={pending || !connection?.managedByApp}
          onClick={() => runConnection('停止 ComfyUI 失败', () => window.api.comfy.stop())}>停止本软件启动的 ComfyUI</Button>
        <Button disabled={pending} onClick={() => runConnection('读取启动日志失败', async () => {
          setLog(await window.api.comfy.logTail(50));
        })}>查看启动日志</Button>
      </div>}
      {log !== undefined && <pre className={styles.finalText}>{log || '暂无启动日志'}</pre>}

      {connection && !connectionDirty && <details className={styles.connectionDetails}>
        <summary>连接检查</summary>
        <ul>{connection.checks.map((check) => <li key={check.id}><strong>{check.ok ? '通过' : '异常'}</strong> · {check.message}
          {check.detail && <p>{check.detail}</p>}</li>)}</ul>
      </details>}
      <details className={styles.settingGroup}>
        <summary><ChevronRight size={16} />提示词优化</summary>
        <OptimizerSettings settings={settings.optimizer} demo={demo} />
      </details>
      <details className={styles.settingGroup}>
        <summary><ChevronRight size={16} />显存</summary>
        <div className={styles.form}>
          <label className={styles.checkbox}><input type="checkbox" checked={checkOnStartup}
            onChange={(event) => setCheckOnStartup(event.currentTarget.checked)} />启动时检查显存占用</label>
          <p>检查端口 {settings.gpu.watchPorts.join('、') || '无'}</p>
          <Button disabled={pending} onClick={onScan}>检查显存占用</Button>
        </div>
      </details>
      <details className={styles.settingGroup}>
        <summary><ChevronRight size={16} />导出</summary>
        <div className={styles.form}>
          <label className={styles.field}><span>文件名后缀</span><select value={exportSettings.naming}
            onChange={(event) => setExport({ ...exportSettings, naming: event.currentTarget.value as AppSettings['export']['naming'] })}>
            <option value="zh">中文（正面、侧面、背面）</option><option value="en">英文（front、side、back）</option>
          </select></label>
          <label className={styles.checkbox}><input type="checkbox" checked={exportSettings.keepMetadata}
            onChange={(event) => setExport({ ...exportSettings, keepMetadata: event.currentTarget.checked })} />保留 PNG 生成参数</label>
        </div>
      </details>
      {failure && <ErrorNotice {...failure} />}
    </div>
  </Dialog>;
}
