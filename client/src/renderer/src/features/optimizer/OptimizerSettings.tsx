import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { OPTIMIZER_PRESETS } from '@shared/constants';
import type { AppSettings, Id, OptimizerPreset, OptimizerProfile, OptimizerProxy } from '@shared/types';
import { Button, IconButton, Popup } from '../../components/controls';
import { reportFailure, useWorkbench } from '../../state/workbench';
import shared from '../../app/dialogs.module.css';
import styles from './optimizer.module.css';

interface ProfileEditorProps {
  profile: OptimizerProfile;
  demo: boolean;
  onChange: (patch: Pick<Partial<OptimizerProfile>, 'name' | 'baseUrl' | 'model'>) => void;
}

function ProfileEditor({ profile, demo, onChange }: ProfileEditorProps) {
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [testMessage, setTestMessage] = useState('');

  async function run(action: 'models' | 'test') {
    if (!demo || busy) return;
    setBusy(true);
    setTestMessage('');
    useWorkbench.setState({ failure: null });
    try {
      if (action === 'models') setModels(await window.api.optimizer.listModels(profile.id));
      else {
        const result = await window.api.optimizer.test(profile.id);
        setTestMessage(`测试通过 · ${result.model} · ${result.tookMs} ms`);
      }
    } catch (error) {
      reportFailure(action === 'models' ? '获取模型列表失败' : '测试提示词优化失败', error);
    } finally {
      setBusy(false);
    }
  }

  return <div className={styles.profileEditor}>
    <label className={shared.field}><span>配置名称</span><input value={profile.name} readOnly={!demo}
      onChange={(event) => onChange({ name: event.currentTarget.value })} /></label>
    <label className={shared.field}><span>接口地址</span><input value={profile.baseUrl} readOnly={!demo}
      onChange={(event) => onChange({ baseUrl: event.currentTarget.value })} /></label>
    <div className={styles.fieldWithActions}>
      <label className={styles.inlineField}><span>API Key</span><input type="password" autoComplete="off" disabled
        placeholder={profile.hasKey ? '已设置' : '未设置'} /></label>
      <Button disabled>清除</Button>
    </div>
    <div className={styles.fieldWithActions}>
      <label className={styles.inlineField}><span>模型</span><select aria-label="模型" value={profile.model} disabled={!demo}
        onChange={(event) => onChange({ model: event.currentTarget.value })}>
        <option value="">选择模型</option>
        {Array.from(new Set([profile.model, ...models])).filter(Boolean).map((model) => <option key={model}>{model}</option>)}
      </select></label>
      <Button disabled={!demo || busy} onClick={() => void run('models')}>获取模型列表</Button>
      <Button disabled={!demo || busy} onClick={() => void run('test')}>测试</Button>
    </div>
    {testMessage && <p role="status" className={shared.connected}>{testMessage}</p>}
  </div>;
}

export function OptimizerSettings({ settings, demo }: { settings: AppSettings['optimizer']; demo: boolean }) {
  const group = useId();
  const [profiles, setProfiles] = useState(settings.profiles);
  const [active, setActive] = useState(settings.activeProfileId);
  const [proxy, setProxy] = useState(settings.proxy);
  const [timeout, setTimeoutSec] = useState(String(settings.timeoutSec));

  function addProfile(preset: OptimizerPreset) {
    const id = crypto.randomUUID();
    setProfiles((items) => [...items, { ...preset, id, model: '', hasKey: false, uploadConsented: false }]);
    setActive(id);
  }

  function removeProfile(id: Id) {
    // Draft profiles exist only in the open demo dialog. T10 owns persisted configuration and keys.
    setProfiles((items) => items.filter((item) => item.id !== id));
    if (active === id) setActive(null);
  }

  const shownProfiles = demo ? profiles : settings.profiles;
  const shownActive = demo ? active : settings.activeProfileId;
  const shownProxy = demo ? proxy : settings.proxy;
  const selected = shownProfiles.find(({ id }) => id === shownActive);

  return <div className={styles.optimizer}>
    <fieldset className={styles.profiles}>
      <legend>服务配置</legend>
      <label className={styles.noProfile}><input type="radio" name={group} checked={shownActive === null} disabled={!demo}
        onChange={() => setActive(null)} /><span>不使用</span></label>
      {shownProfiles.map((profile) => <div className={styles.profile} key={profile.id}>
        <label><input type="radio" name={group} checked={shownActive === profile.id} disabled={!demo}
          onChange={() => setActive(profile.id)} />
          <span>{profile.name || '未命名配置'}<small>{profile.model || '未选择模型'} · {profile.hasKey ? '已设置密钥' : '未设置密钥'}</small></span>
        </label>
        <IconButton label={`删除配置 ${profile.name}`} disabled={!demo} onClick={() => removeProfile(profile.id)}><Trash2 size={15} /></IconButton>
      </div>)}
      {demo ? <Popup label="添加配置" trigger={<><Plus size={15} />添加配置</>}>
        {(close) => OPTIMIZER_PRESETS.map((preset) => <Button key={preset.kind} onClick={() => { close(); addProfile(preset); }}>{preset.name}</Button>)}
      </Popup> : <Button disabled><Plus size={15} />添加配置</Button>}
    </fieldset>
    {selected && <ProfileEditor key={selected.id} profile={selected} demo={demo} onChange={(patch) =>
      setProfiles((items) => items.map((item) => item.id === selected.id ? { ...item, ...patch } : item))} />}
    <label className={shared.field}><span>代理</span><select aria-label="代理" value={shownProxy.mode} disabled={!demo}
      onChange={(event) => setProxy({ ...proxy, mode: event.currentTarget.value as OptimizerProxy['mode'] })}>
      <option value="system">跟随系统代理（默认）</option>
      <option value="direct">不使用代理</option><option value="manual">手动</option>
    </select></label>
    {shownProxy.mode === 'manual' && <label className={shared.field}><span>代理地址</span><input readOnly={!demo} value={shownProxy.url}
      onChange={(event) => setProxy({ ...proxy, url: event.currentTarget.value })} /></label>}
    <p className={styles.note}>代理仅用于云端提示词优化。</p>
    <label className={shared.field}><span>超时（秒）</span><input type="number" min="1" readOnly={!demo}
      value={demo ? timeout : settings.timeoutSec} onChange={(event) => setTimeoutSec(event.currentTarget.value)} /></label>
    {demo && <p className={styles.note}>演示配置仅在当前弹窗内生效。</p>}
  </div>;
}
