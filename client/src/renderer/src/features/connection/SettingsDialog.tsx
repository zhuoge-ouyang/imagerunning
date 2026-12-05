import { useState } from 'react';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import { CLOUD_GPU_OPTIONS, getNanoBananaModelSpec, NANOBANANA_MODELS } from '@shared/constants';
import type { DeepPartial } from '@shared/ipc';
import type {
  AppSettings,
  CloudGpuType,
  ConnectionReport,
  ImageGenEngine,
  NanoBananaAspectRatio,
  NanoBananaAuthMode,
  NanoBananaImageSize,
  NanoBananaResponseMode,
  NanoBananaThinkingLevel,
} from '@shared/types';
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
  onSave: (patch: DeepPartial<AppSettings>, nanoBananaKey?: string | null) => void;
}

const RATIO_LABELS: Partial<Record<NanoBananaAspectRatio, string>> = {
  auto: '自动（跟随出片尺寸 / 模特底图）',
  '3:4': '3:4（服装竖图推荐）',
  '1:1': '1:1（方图）',
  '9:16': '9:16（全屏竖图）',
  '16:9': '16:9（宽屏横图）',
  '1:4': '1:4（超长竖图）',
  '4:1': '4:1（超宽横幅）',
  '1:8': '1:8（极长详情条）',
  '8:1': '8:1（极宽横幅）',
};

const SIZE_LABELS: Record<NanoBananaImageSize, string> = {
  '512': '512px（极低成本试稿）',
  '1K': '1K（快速省费）',
  '2K': '2K（推荐 · 均衡）',
  '4K': '4K（高细节精修）',
};

const THINKING_LABELS: Record<NanoBananaThinkingLevel, string> = {
  auto: '模型默认',
  MINIMAL: '极速（Minimal · 最快）',
  MEDIUM: '均衡（Medium）',
  HIGH: '深度（High · 复杂服装细节更稳）',
};

export function SettingsDialog({ settings, connection, failure, busy, demo, close, onCheck, onScan, onSave }: SettingsProps) {
  const [engine, setEngine] = useState<ImageGenEngine>(settings.imageGen.engine);
  const [nbBaseUrl, setNbBaseUrl] = useState(settings.imageGen.nanobanana.baseUrl);
  const [nbModel, setNbModel] = useState(settings.imageGen.nanobanana.model);
  const [nbCustomModelMode, setNbCustomModelMode] = useState(
    !NANOBANANA_MODELS.some((m) => m.id === settings.imageGen.nanobanana.model),
  );
  const [nbAuthMode, setNbAuthMode] = useState<NanoBananaAuthMode>(settings.imageGen.nanobanana.authMode);
  const [nbImageSize, setNbImageSize] = useState<NanoBananaImageSize>(settings.imageGen.nanobanana.imageSize);
  const [nbAspectRatio, setNbAspectRatio] = useState<NanoBananaAspectRatio>(settings.imageGen.nanobanana.aspectRatio);
  const [nbThinking, setNbThinking] = useState<NanoBananaThinkingLevel>(settings.imageGen.nanobanana.thinkingLevel);
  const [nbResponseMode, setNbResponseMode] = useState<NanoBananaResponseMode>(settings.imageGen.nanobanana.responseMode);
  const [nbGoogleSearch, setNbGoogleSearch] = useState<boolean>(settings.imageGen.nanobanana.googleSearch);
  const [nbDefaultKeyFile, setNbDefaultKeyFile] = useState(settings.imageGen.nanobanana.defaultKeyFile);
  const [nbTimeout, setNbTimeout] = useState(String(settings.imageGen.nanobanana.timeoutSec));
  // undefined: 不改密钥；string: 保存新自定义密钥；null: 清除自定义密钥并回退默认文件
  const [nbKeyDraft, setNbKeyDraft] = useState<string | null | undefined>(undefined);

  const modelSpec = getNanoBananaModelSpec(nbModel);

  function handleModelChange(nextModel: string) {
    setNbModel(nextModel);
    const nextSpec = getNanoBananaModelSpec(nextModel);
    if (nextSpec.imageSizes.length > 0 && !nextSpec.imageSizes.includes(nbImageSize)) {
      setNbImageSize(nextSpec.imageSizes.includes('2K') ? '2K' : nextSpec.imageSizes[0]!);
    }
    if (nbAspectRatio !== 'auto' && !nextSpec.aspectRatios.includes(nbAspectRatio)) {
      setNbAspectRatio('auto');
    }
    if (nbThinking !== 'auto' && !nextSpec.thinkingLevels.includes(nbThinking)) {
      setNbThinking('auto');
    }
    if (!nextSpec.supportsGoogleSearch && nbGoogleSearch) {
      setNbGoogleSearch(false);
    }
  }

  const [url, setUrl] = useState(settings.comfy.url);
  const [checkOnStartup, setCheckOnStartup] = useState(settings.gpu.checkOnStartup);
  const [exportSettings, setExport] = useState(settings.export);

  const [cloudGpu, setCloudGpu] = useState<CloudGpuType>(settings.cloudVideo.gpu);
  const [cloudHighMem, setCloudHighMem] = useState(settings.cloudVideo.highMem);
  const [cloudAutoStart, setCloudAutoStart] = useState(settings.cloudVideo.autoStartOnTask);
  const [cloudIdleMin, setCloudIdleMin] = useState(String(settings.cloudVideo.idleShutdownMinutes));
  const [cloudStopOnExit, setCloudStopOnExit] = useState(settings.cloudVideo.autoStopOnExit);
  const [cloudDistro, setCloudDistro] = useState(settings.cloudVideo.wslDistro);
  const [cloudSession, setCloudSession] = useState(settings.cloudVideo.sessionName);
  const [cloudManualUrl, setCloudManualUrl] = useState(settings.cloudVideo.manualComfyUrl);

  const [installDir, setInstallDir] = useState(settings.comfy.installDir);
  const [pythonExe, setPythonExe] = useState(settings.comfy.pythonExe);
  const [mainPy, setMainPy] = useState(settings.comfy.mainPy);
  const [autoStart, setAutoStart] = useState(settings.comfy.autoStart);
  const [timeout, setTimeoutSec] = useState(String(settings.comfy.jobTimeoutSec));
  const [operation, setOperation] = useState(false);

  const [log, setLog] = useState<string>();

  const nbSaved = settings.imageGen.nanobanana;
  const nbDirty = engine !== settings.imageGen.engine ||
    nbBaseUrl.trim() !== nbSaved.baseUrl ||
    nbModel.trim() !== nbSaved.model ||
    nbAuthMode !== nbSaved.authMode ||
    nbImageSize !== nbSaved.imageSize ||
    nbAspectRatio !== nbSaved.aspectRatio ||
    nbThinking !== nbSaved.thinkingLevel ||
    nbResponseMode !== nbSaved.responseMode ||
    nbGoogleSearch !== nbSaved.googleSearch ||
    nbDefaultKeyFile.trim() !== nbSaved.defaultKeyFile ||
    Number(nbTimeout) !== nbSaved.timeoutSec ||
    nbKeyDraft !== undefined;
  const comfyDirty = engine !== settings.imageGen.engine ||
    url.trim() !== settings.comfy.url || installDir.trim() !== settings.comfy.installDir ||
    pythonExe.trim() !== settings.comfy.pythonExe || mainPy.trim() !== settings.comfy.mainPy;
  const connectionDirty = engine === 'nanobanana' ? nbDirty : comfyDirty;

  const pending = busy || operation;
  const timeoutSec = Number(timeout);
  const validComfyTimeout = Number.isFinite(timeoutSec) && timeoutSec > 0 && timeoutSec * 1000 <= 2 ** 31 - 1;
  const nbTimeoutSec = Number(nbTimeout);
  const validNbTimeout = Number.isFinite(nbTimeoutSec) && nbTimeoutSec > 0 && nbTimeoutSec * 1000 <= 2 ** 31 - 1;
  const idleMinutesNum = Number(cloudIdleMin);
  const validCloud = Number.isFinite(idleMinutesNum) && idleMinutesNum >= 0 && Boolean(cloudDistro.trim()) && Boolean(cloudSession.trim());
  const canSave = validCloud && (engine === 'nanobanana'
    ? Boolean(nbBaseUrl.trim() && nbModel.trim() && validNbTimeout)
    : Boolean(url.trim() && validComfyTimeout));

  const keyStatusText = nbKeyDraft === null
    ? (nbSaved.hasDefaultKeyFile ? '保存后清除自定义密钥，改用默认密钥文件' : '保存后清除自定义密钥')
    : nbKeyDraft
      ? '已输入新密钥，保存后加密生效'
      : nbSaved.hasCustomKey
        ? '当前使用已加密保存的自定义密钥'
        : nbSaved.hasDefaultKeyFile
          ? '当前自动读取默认密钥文件（无需手填）'
          : '未找到可用密钥，请填写自定义密钥或检查密钥文件路径';

  async function runConnection(title: string, action: () => Promise<void>) {
    useWorkbench.setState({ failure: null });
    setOperation(true);
    try { await action(); }
    catch (error) { reportFailure(title, error); }
    finally { setOperation(false); }
  }

  function save() {
    const patch: DeepPartial<AppSettings> = {
      imageGen: {
        engine,
        nanobanana: {
          baseUrl: nbBaseUrl.trim(),
          model: nbModel.trim(),
          authMode: nbAuthMode,
          imageSize: nbImageSize,
          aspectRatio: nbAspectRatio,
          thinkingLevel: nbThinking,
          responseMode: nbResponseMode,
          googleSearch: nbGoogleSearch,
          defaultKeyFile: nbDefaultKeyFile.trim(),
          timeoutSec: nbTimeoutSec,
        },
      },
      comfy: {
        url: url.trim(), installDir: installDir.trim(), pythonExe: pythonExe.trim(), mainPy: mainPy.trim(),
        autoStart, jobTimeoutSec: timeoutSec,
      },
      cloudVideo: {
        gpu: cloudGpu,
        highMem: cloudHighMem,
        autoStartOnTask: cloudAutoStart,
        idleShutdownMinutes: idleMinutesNum,
        autoStopOnExit: cloudStopOnExit,
        wslDistro: cloudDistro.trim(),
        sessionName: cloudSession.trim(),
        manualComfyUrl: cloudManualUrl.trim(),
      },
      gpu: { checkOnStartup }, export: { naming: exportSettings.naming, keepMetadata: exportSettings.keepMetadata },
    };
    const keyAction = nbKeyDraft;
    setNbKeyDraft(undefined);
    onSave(patch, keyAction);
  }

  return <Dialog title="全局设置" close={close} footer={<>
    <Button onClick={close}>取消</Button>
    <Button variant="primary" disabled={pending || !canSave} onClick={save}>保存设置</Button>
  </>}>
    <div className={styles.form}>
      <h3>生图模型</h3>
      <label className={styles.field}>
        <span>运行方式</span>
        <select value={engine} onChange={(event) => setEngine(event.currentTarget.value as ImageGenEngine)}>
          <option value="nanobanana">云端 · Nano Banana（推荐）</option>
          <option value="comfy">本地 · ComfyUI</option>
        </select>
      </label>

      {engine === 'nanobanana' ? <>
        <label className={styles.field}>
          <span>接口地址</span>
          <input value={nbBaseUrl} onChange={(event) => {
            const next = event.currentTarget.value;
            setNbBaseUrl(next);
            if (next.trim() && !/googleapis\.com/i.test(next)) setNbAuthMode('bearer');
            else if (/googleapis\.com/i.test(next)) setNbAuthMode('google');
          }} placeholder="https://generativelanguage.googleapis.com" />
        </label>
        <label className={styles.field}>
          <span>生图模型</span>
          <select
            value={nbCustomModelMode ? '__custom__' : nbModel}
            onChange={(event) => {
              const val = event.currentTarget.value;
              if (val === '__custom__') {
                setNbCustomModelMode(true);
              } else {
                setNbCustomModelMode(false);
                handleModelChange(val);
              }
            }}
          >
            {NANOBANANA_MODELS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            <option value="__custom__">自定义模型 ID…</option>
          </select>
        </label>
        {nbCustomModelMode && (
          <label className={styles.field}>
            <span>自定义模型 ID</span>
            <input value={nbModel} onChange={(event) => handleModelChange(event.currentTarget.value)}
              placeholder="例如 gemini-nano-banana-2.1" />
          </label>
        )}
        <p style={{ margin: 0, fontSize: 12, opacity: 0.78 }}>{modelSpec.summary}</p>

        {modelSpec.imageSizes.length > 0 ? (
          <label className={styles.field}>
            <span>画质档位</span>
            <select value={modelSpec.imageSizes.includes(nbImageSize) ? nbImageSize : modelSpec.imageSizes[0]}
              onChange={(event) => setNbImageSize(event.currentTarget.value as NanoBananaImageSize)}>
              {modelSpec.imageSizes.map((sz) => <option key={sz} value={sz}>{SIZE_LABELS[sz]}</option>)}
            </select>
          </label>
        ) : (
          <p style={{ margin: 0, fontSize: 12, opacity: 0.78 }}>画质档位：该型号仅固定输出约 1K，不支持切换画质档位。</p>
        )}

        <label className={styles.field}>
          <span>画幅比例</span>
          <select
            value={nbAspectRatio === 'auto' || modelSpec.aspectRatios.includes(nbAspectRatio) ? nbAspectRatio : 'auto'}
            onChange={(event) => setNbAspectRatio(event.currentTarget.value as NanoBananaAspectRatio)}
          >
            <option value="auto">{RATIO_LABELS.auto}</option>
            {modelSpec.aspectRatios.map((r) => <option key={r} value={r}>{RATIO_LABELS[r] ?? r}</option>)}
          </select>
        </label>

        {modelSpec.thinkingLevels.length > 0 ? (
          <label className={styles.field}>
            <span>思考深度</span>
            <select
              value={nbThinking === 'auto' || modelSpec.thinkingLevels.includes(nbThinking) ? nbThinking : 'auto'}
              onChange={(event) => setNbThinking(event.currentTarget.value as NanoBananaThinkingLevel)}
            >
              <option value="auto">{THINKING_LABELS.auto}</option>
              {modelSpec.thinkingLevels.map((lv) => <option key={lv} value={lv}>{THINKING_LABELS[lv]}</option>)}
            </select>
          </label>
        ) : (
          <p style={{ margin: 0, fontSize: 12, opacity: 0.78 }}>
            思考深度：{nbModel.includes('pro') ? 'Nano Banana Pro 已内置自动深度思考，无需手调。' : '该型号不支持思考深度调节。'}
          </p>
        )}

        <label className={styles.field}>
          <span>返回模式</span>
          <select value={nbResponseMode} onChange={(event) => setNbResponseMode(event.currentTarget.value as NanoBananaResponseMode)}>
            <option value="image_only">仅返回图片（推荐，省文字费）</option>
            <option value="text_and_image">图文一起返回</option>
          </select>
        </label>

        {modelSpec.supportsGoogleSearch && (
          <label className={styles.checkbox}>
            <input type="checkbox" checked={nbGoogleSearch}
              onChange={(event) => setNbGoogleSearch(event.currentTarget.checked)} />
            开启谷歌搜索参考（默认关；换装一般无需开启，做真实地标/热点背景图时可用）
          </label>
        )}
        <label className={styles.field}>
          <span>鉴权方式</span>
          <select value={nbAuthMode} onChange={(event) => setNbAuthMode(event.currentTarget.value as NanoBananaAuthMode)}>
            <option value="google">x-goog-api-key（谷歌官方）</option>
            <option value="bearer">Bearer（中转常用）</option>
          </select>
        </label>
        <label className={styles.field}>
          <span>默认密钥文件</span>
          <input value={nbDefaultKeyFile} onChange={(event) => setNbDefaultKeyFile(event.currentTarget.value)}
            placeholder="D:\project\chaichai\key\nanobanana_key.txt" />
        </label>
        {!demo && <>
          <label className={styles.field}>
            <span>自定义生图密钥</span>
            <input type="password" autoComplete="off" value={nbKeyDraft ?? ''}
              placeholder={nbSaved.hasCustomKey ? '已加密保存（留空保持不变）' : '留空则自动读取默认密钥文件'}
              onChange={(event) => setNbKeyDraft(event.currentTarget.value.trim() || undefined)} />
          </label>
          <div className={styles.connectionActions}>
            <span>{keyStatusText}</span>
            {(nbSaved.hasCustomKey || nbKeyDraft !== undefined) && nbKeyDraft !== null && (
              <Button disabled={pending} onClick={() => setNbKeyDraft(nbSaved.hasCustomKey ? null : undefined)}>
                恢复默认密钥文件
              </Button>
            )}
          </div>
        </>}
        <label className={styles.field}>
          <span>生图时限（秒）</span>
          <input type="number" min="1" value={nbTimeout} onChange={(event) => setNbTimeout(event.currentTarget.value)} />
        </label>
        <p style={{ margin: 0, fontSize: 12, opacity: 0.78 }}>
          国内直连谷歌需开启系统代理，或在下方「提示词优化 › 代理」里配置代理 / 换用支持 Gemini 原生格式的中转地址。
        </p>
      </> : <>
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
      </>}

      <div className={styles.connectionActions}>
        <Button disabled={pending || connectionDirty} onClick={onCheck}>测试连接</Button>
        {connectionDirty ? <span>保存连接设置后可测试</span>
          : connection?.ok ? <strong className={styles.connected}><CheckCircle2 size={17} />已连接</strong>
            : <span>{connection ? '连接异常' : '未检查'}</span>}
      </div>

      {!demo && engine === 'comfy' && <div className={styles.connectionActions}>
        <Button disabled={pending || connectionDirty || connection?.checks.some((check) => check.id === 'service' && check.ok)}
          onClick={() => runConnection('启动 ComfyUI 失败', async () => { await window.api.comfy.start(); })}>启动本地 ComfyUI</Button>
        <Button disabled={pending || !connection?.managedByApp}
          onClick={() => runConnection('停止 ComfyUI 失败', () => window.api.comfy.stop())}>停止本软件启动的 ComfyUI</Button>
        <Button disabled={pending} onClick={() => runConnection('读取启动日志失败', async () => {
          setLog(await window.api.comfy.logTail(50));
        })}>查看启动日志</Button>
      </div>}
      {engine === 'comfy' && log !== undefined && <pre className={styles.finalText}>{log || '暂无启动日志'}</pre>}

      {connection && !connectionDirty && <details className={styles.connectionDetails}>
        <summary>连接检查</summary>
        <ul>{connection.checks.map((check) => <li key={check.id}><strong>{check.ok ? '通过' : '异常'}</strong> · {check.message}
          {check.detail && <p>{check.detail}</p>}</li>)}</ul>
      </details>}
      <details className={styles.settingGroup}>
        <summary><ChevronRight size={16} />云端视频机器（Colab）</summary>
        <div className={styles.form}>
          <label className={styles.field}>
            <span>云端显卡</span>
            <select value={cloudGpu} onChange={(event) => setCloudGpu(event.currentTarget.value as CloudGpuType)}>
              {CLOUD_GPU_OPTIONS.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
            </select>
          </label>
          <label className={styles.checkbox}>
            <input type="checkbox" checked={cloudHighMem} onChange={(event) => setCloudHighMem(event.currentTarget.checked)} />
            申请高 RAM 机型（推荐，加载 64GB 满血模型更稳）
          </label>
          <label className={styles.checkbox}>
            <input type="checkbox" checked={cloudAutoStart} onChange={(event) => setCloudAutoStart(event.currentTarget.checked)} />
            有视频任务入队时自动开机并部署
          </label>
          <label className={styles.field}>
            <span>空闲自动关机（分钟）</span>
            <input type="number" min="0" value={cloudIdleMin} onChange={(event) => setCloudIdleMin(event.currentTarget.value)} />
          </label>
          <p style={{ margin: 0, fontSize: 12, opacity: 0.78 }}>
            填 0 表示队列跑完立刻关机；推荐填 5 分钟，避免连续出片反复等待 4–6 分钟冷启动。
          </p>
          <label className={styles.checkbox}>
            <input type="checkbox" checked={cloudStopOnExit} onChange={(event) => setCloudStopOnExit(event.currentTarget.checked)} />
            关闭工作台时自动停机释放云端算力
          </label>
          <label className={styles.field}>
            <span>WSL 发行版</span>
            <input value={cloudDistro} onChange={(event) => setCloudDistro(event.currentTarget.value)} />
          </label>
          <label className={styles.field}>
            <span>云端会话名</span>
            <input value={cloudSession} onChange={(event) => setCloudSession(event.currentTarget.value)} />
          </label>
          <label className={styles.field}>
            <span>手动远程地址（可选）</span>
            <input value={cloudManualUrl} onChange={(event) => setCloudManualUrl(event.currentTarget.value)}
              placeholder="留空则由管家自动通过 Colab 开机拉起隧道" />
          </label>
        </div>
      </details>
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
