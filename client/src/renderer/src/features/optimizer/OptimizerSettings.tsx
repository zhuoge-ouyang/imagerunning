import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { OPTIMIZER_PRESETS } from '@shared/constants';
import { makeError, StudioError, type AppError } from '@shared/errors';
import type { AppSettings, Id, OptimizerPreset, OptimizerProfile, OptimizerProxy } from '@shared/types';
import { Button, ErrorNotice, IconButton, Popup } from '../../components/controls';
import { useWorkbench } from '../../state/workbench';
import shared from '../../app/dialogs.module.css';
import styles from './optimizer.module.css';

export function OptimizerSettings({ settings, demo }: { settings: AppSettings['optimizer']; demo: boolean }) {
  const group = useId();
  const [profiles, setProfiles] = useState(settings.profiles);
  const [active, setActive] = useState(settings.activeProfileId);
  const [proxy, setProxy] = useState(settings.proxy);
  const [timeout, setTimeoutSec] = useState(String(settings.timeoutSec));
  const [keys, setKeys] = useState<Partial<Record<Id, string | null>>>({});
  const [models, setModels] = useState<{ profileId: Id; address: string; ids: string[] }>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState<{ title: string; error: AppError }>();

  const selected = profiles.find(({ id }) => id === active);
  const timeoutSec = Number(timeout);
  const draft = { profiles, activeProfileId: active, proxy, timeoutSec };
  const saved = { profiles: settings.profiles, activeProfileId: settings.activeProfileId,
    proxy: settings.proxy, timeoutSec: settings.timeoutSec };
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  const dirty = changed || Object.keys(keys).length > 0;
  const valid = profiles.every(({ name, baseUrl }) => name.trim() && baseUrl.trim()) &&
    (proxy.mode !== 'manual' || !!proxy.url.trim()) && Number.isFinite(timeoutSec) && timeoutSec > 0;
  const selectedModels = models && models.profileId === selected?.id && models.address === selected?.baseUrl ? models.ids : [];
  const canRequest = selected && (demo || (!dirty && selected.hasKey));

  function resetFeedback() {
    setStatus('');
    setFailure(undefined);
  }

  function addProfile(preset: OptimizerPreset) {
    const id = crypto.randomUUID();
    setProfiles((items) => [...items, { ...preset, id, model: '', hasKey: false, uploadConsented: false }]);
    setActive(id);
    resetFeedback();
  }

  function selectProfile(id: Id | null) {
    setActive(id);
    resetFeedback();
  }

  function removeProfile(id: Id) {
    setProfiles((items) => items.filter((item) => item.id !== id));
    setKey(id, undefined);
    if (active === id) setActive(null);
  }

  function changeProfile(patch: Partial<Pick<OptimizerProfile, 'name' | 'baseUrl' | 'model' | 'uploadConsented'>>) {
    setProfiles((items) => items.map((profile) => profile.id === active ? { ...profile, ...patch } : profile));
    resetFeedback();
  }

  function setKey(id: Id, value: string | null | undefined) {
    setKeys((current) => {
      const next = { ...current };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
    resetFeedback();
  }

  async function run(title: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    resetFeedback();
    try {
      await action();
    } catch (error) {
      setFailure({ title, error: error instanceof StudioError ? error.appError : makeError('UNKNOWN') });
    } finally {
      setBusy(false);
    }
  }

  function publish(next: AppSettings) {
    useWorkbench.setState({ settings: next });
    setProfiles(next.optimizer.profiles);
    setActive(next.optimizer.activeProfileId);
    setProxy(next.optimizer.proxy);
    setTimeoutSec(String(next.optimizer.timeoutSec));
  }

  function save() {
    void run('保存优化配置失败', async () => {
      if (changed) {
        const next = await window.api.settings.update({ optimizer: {
          ...draft,
          profiles: profiles.map((profile) => {
            const baseUrl = profile.baseUrl.trim();
            const previous = settings.profiles.find(({ id }) => id === profile.id);
            return { ...profile, name: profile.name.trim(), baseUrl, model: profile.model.trim(),
              // 同意属于已确认的服务地址。更换地址后须重新确认。
              uploadConsented: profile.uploadConsented && previous?.baseUrl === baseUrl };
          }),
        } });
        publish(next);
      }
      // 先保存配置，再走只写 IPC 保存或清除该配置的密钥。
      for (const [id, key] of Object.entries(keys)) {
        if (key === undefined) continue;
        publish(await window.api.settings.setOptimizerKey(id, key));
        if (models?.profileId === id) setModels(undefined);
        setKey(id, undefined);
      }
      setStatus('优化配置已保存');
    });
  }

  return <fieldset className={styles.optimizer} disabled={busy} aria-busy={busy}>
    <fieldset className={styles.profiles}>
      <legend>服务配置</legend>
      <label className={styles.noProfile}><input type="radio" name={group} checked={active === null}
        onChange={() => selectProfile(null)} /><span>不使用</span></label>
      {profiles.map((profile) => <div className={styles.profile} key={profile.id}>
        <label><input type="radio" name={group} checked={active === profile.id} onChange={() => selectProfile(profile.id)} />
          <span>{profile.name || '未命名配置'}<small>{profile.model || '未选择模型'} · {profile.hasKey ? '已设置密钥' : '未设置密钥'}</small></span>
        </label>
        <IconButton label={'删除配置 ' + profile.name} onClick={() => removeProfile(profile.id)}><Trash2 size={15} /></IconButton>
      </div>)}
      <Popup label="添加配置" trigger={<><Plus size={15} />添加配置</>}>
        {(close) => OPTIMIZER_PRESETS.map((preset) => <Button key={preset.name}
          onClick={() => { close(); addProfile(preset); }}>{preset.name}</Button>)}
      </Popup>
    </fieldset>
    {selected && <div className={styles.profileEditor}>
      <label className={shared.field}><span>配置名称</span><input value={selected.name}
        onChange={(event) => changeProfile({ name: event.currentTarget.value })} /></label>
      <label className={shared.field}><span>接口地址</span><input value={selected.baseUrl}
        onChange={(event) => changeProfile({ baseUrl: event.currentTarget.value })} /></label>
      <div className={styles.fieldWithActions}>
        <label className={styles.inlineField}><span>API Key</span><input key={selected.id} type="password" autoComplete="off"
          disabled={demo} value={keys[selected.id] ?? ''} placeholder={keys[selected.id] === null ? '保存后清除' : selected.hasKey ? '已设置' : '未设置'}
          onChange={(event) => setKey(selected.id, event.currentTarget.value.trim() || undefined)} /></label>
        <Button disabled={demo || (!selected.hasKey && keys[selected.id] === undefined) || keys[selected.id] === null}
          onClick={() => setKey(selected.id, selected.hasKey ? null : undefined)}>清除</Button>
      </div>
      <div className={styles.fieldWithActions}>
        <label className={styles.inlineField}><span>模型</span><select aria-label="模型" value={selected.model}
          onChange={(event) => changeProfile({ model: event.currentTarget.value })}>
          <option value="">选择模型</option>
          {Array.from(new Set([selected.model, ...selectedModels])).filter(Boolean).map((model) => <option key={model}>{model}</option>)}
        </select></label>
        <Button disabled={!canRequest} onClick={() => void run('获取模型列表失败', async () => {
          const ids = await window.api.optimizer.listModels(selected.id);
          setModels({ profileId: selected.id, address: selected.baseUrl, ids });
        })}>获取模型列表</Button>
        <Button disabled={!canRequest || !selected.model} onClick={() => void run('测试提示词优化失败', async () => {
          const result = await window.api.optimizer.test(selected.id);
          setStatus('测试通过 · ' + result.model + ' · ' + result.tookMs + ' ms');
        })}>测试</Button>
      </div>
      <div className={styles.fieldWithActions}>
        <span>上传参考图 · {selected.uploadConsented ? '已同意' : '未同意'}</span>
        {selected.uploadConsented && <Button onClick={() => changeProfile({ uploadConsented: false })}>撤回上传同意</Button>}
      </div>
    </div>}
    <label className={shared.field}><span>代理</span><select aria-label="代理" value={proxy.mode}
      onChange={(event) => { setProxy({ ...proxy, mode: event.currentTarget.value as OptimizerProxy['mode'] }); resetFeedback(); }}>
      <option value="system">跟随系统代理（默认）</option>
      <option value="direct">不使用代理</option><option value="manual">手动</option>
    </select></label>
    {proxy.mode === 'manual' && <label className={shared.field}><span>代理地址</span><input value={proxy.url}
      onChange={(event) => { setProxy({ ...proxy, url: event.currentTarget.value }); resetFeedback(); }} /></label>}
    <p className={styles.note}>代理仅用于云端提示词优化。</p>
    <label className={shared.field}><span>超时（秒）</span><input type="number" min="1" value={timeout}
      onChange={(event) => { setTimeoutSec(event.currentTarget.value); resetFeedback(); }} /></label>
    {demo ? <p className={styles.note}>演示配置仅在当前弹窗内生效。</p> : <div className={styles.fieldWithActions}>
      <Button variant="primary" disabled={!dirty || !valid} onClick={save}>保存优化配置</Button>
      {dirty && <span className={styles.note}>保存后可获取模型和测试</span>}
    </div>}
    {status && <p role="status" className={shared.connected}>{status}</p>}
    {failure && <ErrorNotice {...failure} onClose={() => setFailure(undefined)} />}
  </fieldset>;
}
