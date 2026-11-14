import { useState } from 'react';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import type { DeepPartial } from '@shared/ipc';
import type { AppSettings, ConnectionReport, OptimizerProvider } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import type { Failure } from '../../state/workbench';
import styles from '../../app/dialogs.module.css';

interface SettingsProps {
  settings: AppSettings;
  connection: ConnectionReport | null;
  failure: Failure | null;
  busy: boolean;
  close: () => void;
  onCheck: () => void;
  onScan: () => void;
  onSave: (patch: DeepPartial<AppSettings>) => void;
}

export function SettingsDialog({ settings, connection, failure, busy, close, onCheck, onScan, onSave }: SettingsProps) {
  const [url, setUrl] = useState(settings.comfy.url);
  const [optimizer, setOptimizer] = useState(settings.optimizer);
  const [checkOnStartup, setCheckOnStartup] = useState(settings.gpu.checkOnStartup);
  const [exportSettings, setExport] = useState(settings.export);

  return <Dialog title="全局设置" close={close} footer={<>
    <Button onClick={close}>取消</Button>
    <Button variant="primary" disabled={busy || !url.trim()} onClick={() => onSave({
      comfy: { url: url.trim() },
      optimizer: { provider: optimizer.provider, baseUrl: optimizer.baseUrl, model: optimizer.model },
      gpu: { checkOnStartup }, export: { naming: exportSettings.naming, keepMetadata: exportSettings.keepMetadata },
    })}>保存设置</Button>
  </>}>
    <div className={styles.form}>
      <h3>生图模型</h3>
      <label className={styles.field}><span>运行方式</span><select defaultValue="local"><option value="local">本地 · ComfyUI</option></select></label>
      <label className={styles.field}><span>服务地址</span><input value={url} onChange={(event) => setUrl(event.currentTarget.value)} /></label>
      <label className={styles.field}><span>生图模型</span><select defaultValue="h3"><option value="h3">MiniMax H3 Image</option></select></label>
      <div className={styles.connectionActions}>
        <Button disabled={busy || url.trim() !== settings.comfy.url} onClick={onCheck}>测试连接</Button>
        {url.trim() !== settings.comfy.url ? <span>保存服务地址后可测试</span>
          : connection?.ok ? <strong className={styles.connected}><CheckCircle2 size={17} />已连接</strong>
            : <span>{connection ? '连接异常' : '未检查'}</span>}
      </div>
      {connection && url.trim() === settings.comfy.url && <details className={styles.connectionDetails}>
        <summary>连接检查</summary>
        <ul>{connection.checks.map((check) => <li key={check.id}><strong>{check.ok ? '通过' : '异常'}</strong> · {check.message}
          {check.detail && <p>{check.detail}</p>}</li>)}</ul>
      </details>}
      <details className={styles.settingGroup}>
        <summary><ChevronRight size={16} />提示词优化</summary>
        <div className={styles.form}>
          <label className={styles.field}><span>服务商</span><select value={optimizer.provider}
            onChange={(event) => setOptimizer({ ...optimizer, provider: event.currentTarget.value as OptimizerProvider })}>
            <option value="none">未配置</option><option value="openai_compatible">OpenAI 兼容</option><option value="anthropic">Anthropic</option>
          </select></label>
          <label className={styles.field}><span>接口地址</span><input value={optimizer.baseUrl}
            onChange={(event) => setOptimizer({ ...optimizer, baseUrl: event.currentTarget.value })} /></label>
          <label className={styles.field}><span>模型名称</span><input value={optimizer.model}
            onChange={(event) => setOptimizer({ ...optimizer, model: event.currentTarget.value })} /></label>
          <div className={styles.field}><span>API Key</span><span>{optimizer.hasKey ? '已配置' : '未配置'}</span></div>
        </div>
      </details>
      <details className={styles.settingGroup}>
        <summary><ChevronRight size={16} />显存</summary>
        <div className={styles.form}>
          <label className={styles.checkbox}><input type="checkbox" checked={checkOnStartup}
            onChange={(event) => setCheckOnStartup(event.currentTarget.checked)} />启动时检查显存占用</label>
          <p>检查端口 {settings.gpu.watchPorts.join('、') || '无'}</p>
          <Button disabled={busy} onClick={onScan}>检查显存占用</Button>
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
