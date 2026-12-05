/**
 * 云端 GPU 机器生命周期管家（Google Colab PRO 6000 / G4）
 *
 * 职责：
 * 1. 串行控制云端机器的 开机 / 关机 / 重启（kernel 级快速重启 & vm 级整机重开），防止并发重复开机；
 * 2. 管理有任务自动开机、队列清空后按设定宽限期自动关机（idleShutdownMinutes=0 则立即关机）；
 * 3. 软件退出时按 autoStopOnExit 兜底停机，杜绝后台忘关白扣算力单位。
 */
import { makeError, StudioError } from '@shared/errors';
import type { StudioEvents } from '@shared/ipc';
import type { AppSettings, CloudMachinePhase, CloudMachineStatus, CloudVideoSettings } from '@shared/types';
import { describeError, probeStats } from '../comfy/client';
import { toAppError } from '../ipc/channels';
import type { ColabRunner } from './colabCli';

type Publish = <E extends keyof StudioEvents>(event: E, payload: StudioEvents[E]) => void;

const MAX_LOGS = 120;

export interface CloudMachineOptions {
  bootstrapScriptPath: () => string;
  probeComfy?: (url: string) => Promise<{ gpuName: string | null; vramGB: number | null } | null>;
}

async function defaultProbeComfy(url: string): Promise<{ gpuName: string | null; vramGB: number | null } | null> {
  const stats = await probeStats(url, 8000);
  if (!stats) return null;
  const dev = stats.devices[0];
  return {
    gpuName: dev?.name ?? null,
    vramGB: dev && Number.isFinite(dev.vram_total) ? Math.round((dev.vram_total / 1024 ** 3) * 10) / 10 : null,
  };
}

export class CloudMachineManager {
  private state: CloudMachineStatus;
  private lock: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private managedRuntime = false;
  private busyCount = 0;

  constructor(
    private readonly getSettings: () => Promise<AppSettings>,
    private readonly runner: ColabRunner,
    private readonly publish: Publish,
    private readonly options: CloudMachineOptions,
  ) {
    this.state = {
      phase: 'stopped',
      sessionName: 'garment-video',
      gpu: 'G4',
      highMem: true,
      comfyUrl: null,
      gpuDeviceName: null,
      gpuVramGB: null,
      usage: null,
      auth: null,
      idleShutdownAt: null,
      message: '已关机（未计费）',
      lastError: null,
      logs: [],
      updatedAt: new Date().toISOString(),
    };
  }

  snapshot(): CloudMachineStatus {
    return structuredClone(this.state);
  }

  isManagedRunning(): boolean {
    return this.managedRuntime && this.state.phase !== 'stopped';
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.lock.then(task, task);
    this.lock = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private patch(update: Partial<CloudMachineStatus>): CloudMachineStatus {
    this.state = {
      ...this.state,
      ...update,
      updatedAt: new Date().toISOString(),
    };
    this.publish('video:machine', this.snapshot());
    return this.snapshot();
  }

  private pushLog(line: string): void {
    const stamp = new Date().toTimeString().slice(0, 8);
    const logs = [...this.state.logs, `[${stamp}] ${line}`].slice(-MAX_LOGS);
    this.patch({ logs });
  }

  private syncConfigFields(cfg: CloudVideoSettings): void {
    this.state.sessionName = cfg.sessionName;
    this.state.gpu = cfg.gpu;
    this.state.highMem = cfg.highMem;
  }

  private async probe(url: string): Promise<{ gpuName: string | null; vramGB: number | null } | null> {
    const fn = this.options.probeComfy ?? defaultProbeComfy;
    return fn(url).catch(() => null);
  }

  /** 刷新账号登录态、算力单位余额及云端机器运行状态 */
  async refresh(): Promise<CloudMachineStatus> {
    return this.serialize(async () => {
      const { cloudVideo: cfg } = await this.getSettings();
      this.syncConfigFields(cfg);

      if (cfg.manualComfyUrl) {
        const info = await this.probe(cfg.manualComfyUrl);
        if (info) {
          this.managedRuntime = false;
          return this.patch({
            phase: this.busyCount > 0 ? 'busy' : 'ready',
            comfyUrl: cfg.manualComfyUrl,
            gpuDeviceName: info.gpuName,
            gpuVramGB: info.vramGB,
            message: '已连接手动配置的远程 ComfyUI',
            lastError: null,
          });
        }
      }

      const auth = await this.runner.whoami(cfg);
      if (!auth.authenticated) {
        return this.patch({
          auth,
          usage: null,
          phase: this.busyCount > 0 ? 'busy' : 'stopped',
          message: '尚未登录谷歌 Colab 账号（点下方「获取谷歌授权链接」完成一次授权即可）',
        });
      }

      let usage = this.state.usage;
      try {
        usage = await this.runner.usage(cfg);
      } catch (err) {
        this.pushLog(`读取余额失败：${describeError(err)}`);
      }

      let sessions: Array<{ name: string; rawLine: string }> = [];
      try {
        sessions = await this.runner.sessions(cfg);
      } catch (err) {
        this.pushLog(`查询活跃机器失败：${describeError(err)}`);
      }

      const hasSession = sessions.some((s) => s.name === cfg.sessionName);
      if (hasSession) {
        this.managedRuntime = true;
        if (this.state.comfyUrl) {
          const info = await this.probe(this.state.comfyUrl);
          if (info) {
            return this.patch({
              auth,
              usage,
              phase: this.busyCount > 0 ? 'busy' : 'ready',
              gpuDeviceName: info.gpuName ?? this.state.gpuDeviceName,
              gpuVramGB: info.vramGB ?? this.state.gpuVramGB,
              message: this.busyCount > 0 ? '云端机器运行中（正在生成视频）' : '云端机器已开机就绪（计费中）',
              lastError: null,
            });
          }
        }
        return this.patch({
          auth,
          usage,
          phase: this.busyCount > 0 ? 'busy' : 'ready',
          message: `检测到云端会话 ${cfg.sessionName} 正在运行（计费中），需要生视频时将自动拉起 ComfyUI 服务`,
          lastError: null,
        });
      }

      this.cancelIdleShutdown(false);
      this.managedRuntime = false;
      const otherCount = usage && usage.activeAssignments > 0 ? usage.activeAssignments : 0;
      return this.patch({
        auth,
        usage,
        phase: 'stopped',
        comfyUrl: null,
        gpuDeviceName: null,
        gpuVramGB: null,
        idleShutdownAt: null,
        message: otherCount > 0
          ? `本工作台机器已关机（注意：账户下仍有 ${otherCount} 个其他 Colab 会话在线）`
          : '已关机（0 计费）',
        lastError: null,
      });
    });
  }

  async beginAuth(): Promise<{ authUrl: string }> {
    const { cloudVideo: cfg } = await this.getSettings();
    const authUrl = await this.runner.beginAuth(cfg);
    this.pushLog('已生成谷歌 OAuth 授权链接，请在浏览器授权后粘贴授权码。');
    return { authUrl };
  }

  async completeAuth(code: string): Promise<CloudMachineStatus> {
    const { cloudVideo: cfg } = await this.getSettings();
    await this.runner.completeAuth(cfg, code);
    this.pushLog('谷歌账号授权成功，凭证已持久化保存。');
    return this.refresh();
  }

  /** 确保云端机器开机且 ComfyUI 服务可达（有任务自动调用，也可手动点开机） */
  async ensureReady(): Promise<CloudMachineStatus> {
    return this.serialize(async () => {
      this.cancelIdleShutdown(false);
      const { cloudVideo: cfg } = await this.getSettings();
      this.syncConfigFields(cfg);

      // 若用户手动填了远程地址，直接探测使用，不触发 Colab 开机
      if (cfg.manualComfyUrl) {
        const info = await this.probe(cfg.manualComfyUrl);
        if (!info) {
          const err = makeError('CLOUD_MACHINE_START_FAILED', `无法连接手动配置的远程 ComfyUI：${cfg.manualComfyUrl}`);
          this.patch({ phase: 'error', lastError: err, message: '手动远程地址不可达' });
          throw new StudioError(err);
        }
        this.managedRuntime = false;
        return this.patch({
          phase: this.busyCount > 0 ? 'busy' : 'ready',
          comfyUrl: cfg.manualComfyUrl,
          gpuDeviceName: info.gpuName,
          gpuVramGB: info.vramGB,
          message: '已连接手动配置的远程 ComfyUI',
          lastError: null,
        });
      }

      // 如果当前记录的地址已经健康，秒复用
      if (this.state.comfyUrl && (this.state.phase === 'ready' || this.state.phase === 'busy')) {
        const alive = await this.probe(this.state.comfyUrl);
        if (alive) {
          return this.patch({
            gpuDeviceName: alive.gpuName ?? this.state.gpuDeviceName,
            gpuVramGB: alive.vramGB ?? this.state.gpuVramGB,
            lastError: null,
          });
        }
      }

      try {
        const auth = await this.runner.whoami(cfg);
        if (!auth.authenticated) {
          throw new StudioError(makeError('CLOUD_AUTH_REQUIRED'));
        }
        this.patch({ auth, lastError: null });

        const sessions = await this.runner.sessions(cfg);
        const alreadyOnline = sessions.some((s) => s.name === cfg.sessionName);
        if (!alreadyOnline) {
          this.patch({
            phase: 'starting',
            message: `正在向谷歌申请 ${cfg.gpu} GPU 开机（会话：${cfg.sessionName}）…`,
            lastError: null,
          });
          this.pushLog(`正在开机：GPU=${cfg.gpu}，高内存=${cfg.highMem ? '是' : '否'}`);
          await this.runner.startSession(cfg, (line) => this.pushLog(line));
        } else {
          this.pushLog(`复用已在线的云端会话 ${cfg.sessionName}`);
        }
        this.managedRuntime = true;

        this.patch({
          phase: 'bootstrapping',
          message: '云端已开机，正在自动部署 ComfyUI & MiniMax-H3 模型并拉起访问隧道（首次约 4–6 分钟）…',
        });
        const boot = await this.runner.bootstrapComfy(cfg, this.options.bootstrapScriptPath(), (line) => this.pushLog(line));
        const info = await this.probe(boot.comfyUrl);
        if (!info) {
          throw new StudioError(makeError('CLOUD_MACHINE_START_FAILED', `隧道 ${boot.comfyUrl} 启动后无法通过 /system_stats 健康检查`));
        }

        const usage = await this.runner.usage(cfg).catch(() => this.state.usage);
        this.pushLog(`云端视频服务已就绪：${boot.comfyUrl}`);
        return this.patch({
          phase: this.busyCount > 0 ? 'busy' : 'ready',
          comfyUrl: boot.comfyUrl,
          gpuDeviceName: boot.gpuName ?? info.gpuName,
          gpuVramGB: boot.vramGB ?? info.vramGB,
          usage,
          message: '云端机器已开机就绪（计费中）',
          lastError: null,
        });
      } catch (error) {
        const appErr = toAppError(error);
        this.pushLog(`开机/部署失败：${appErr.detail ?? appErr.message}`);
        this.patch({
          phase: 'error',
          lastError: appErr,
          message: `云端开机失败：${appErr.message}`,
        });
        throw error instanceof StudioError ? error : new StudioError(appErr);
      }
    });
  }

  /** 立刻关机释放云端 GPU，停止计费 */
  async stop(reason = '已手动关机'): Promise<CloudMachineStatus> {
    return this.serialize(async () => {
      this.cancelIdleShutdown(false);
      const { cloudVideo: cfg } = await this.getSettings();
      this.syncConfigFields(cfg);

      if (cfg.manualComfyUrl && !this.managedRuntime) {
        return this.patch({
          phase: 'stopped',
          comfyUrl: null,
          gpuDeviceName: null,
          gpuVramGB: null,
          idleShutdownAt: null,
          message: '已断开手动远程地址',
          lastError: null,
        });
      }

      this.patch({ phase: 'stopping', message: '正在关闭云端 GPU 机器并释放算力…', lastError: null });
      this.pushLog(`执行关机（${reason}）：colab stop -s ${cfg.sessionName}`);
      try {
        await this.runner.stopSession(cfg, (line) => this.pushLog(line));
        this.managedRuntime = false;
        const usage = await this.runner.usage(cfg).catch(() => this.state.usage);
        this.pushLog('云端机器已彻底关机释放，停止计费。');
        return this.patch({
          phase: 'stopped',
          comfyUrl: null,
          gpuDeviceName: null,
          gpuVramGB: null,
          usage,
          idleShutdownAt: null,
          message: `${reason}，已释放显卡（0 计费）`,
          lastError: null,
        });
      } catch (error) {
        const appErr = toAppError(error);
        this.pushLog(`关机报错：${appErr.detail ?? appErr.message}`);
        this.patch({
          phase: 'error',
          lastError: appErr,
          message: `关机失败：${appErr.message}`,
        });
        throw error instanceof StudioError ? error : new StudioError(appErr);
      }
    });
  }

  /** 重启云端机器：kernel（快速重启服务，保留模型）；vm（彻底关机换新机） */
  async restart(mode: 'kernel' | 'vm'): Promise<CloudMachineStatus> {
    if (mode === 'vm') {
      await this.stop('准备换机重启');
      return this.ensureReady();
    }
    return this.serialize(async () => {
      this.cancelIdleShutdown(false);
      const { cloudVideo: cfg } = await this.getSettings();
      this.syncConfigFields(cfg);
      this.patch({ phase: 'restarting', message: '正在快速重启云端内核与 ComfyUI 服务（保留已下载模型）…', lastError: null });
      this.pushLog(`执行快速重启内核：colab restart-kernel -s ${cfg.sessionName}`);
      try {
        await this.runner.restartKernel(cfg, (line) => this.pushLog(line));
        const boot = await this.runner.bootstrapComfy(cfg, this.options.bootstrapScriptPath(), (line) => this.pushLog(line));
        const info = await this.probe(boot.comfyUrl);
        const usage = await this.runner.usage(cfg).catch(() => this.state.usage);
        this.managedRuntime = true;
        this.pushLog(`快速重启完成，新隧道地址：${boot.comfyUrl}`);
        return this.patch({
          phase: this.busyCount > 0 ? 'busy' : 'ready',
          comfyUrl: boot.comfyUrl,
          gpuDeviceName: boot.gpuName ?? info?.gpuName ?? this.state.gpuDeviceName,
          gpuVramGB: boot.vramGB ?? info?.vramGB ?? this.state.gpuVramGB,
          usage,
          message: '云端服务已快速重启就绪（计费中）',
          lastError: null,
        });
      } catch (error) {
        const appErr = toAppError(error);
        this.pushLog(`重启失败：${appErr.detail ?? appErr.message}`);
        this.patch({ phase: 'error', lastError: appErr, message: `重启失败：${appErr.message}` });
        throw error instanceof StudioError ? error : new StudioError(appErr);
      }
    });
  }

  /** 任务队列通知开始/结束占用机器，用于触发/取消空闲自动关机 */
  markBusy(active: boolean): void {
    if (active) {
      this.busyCount += 1;
      this.cancelIdleShutdown(false);
      if (this.state.phase === 'ready') {
        this.patch({ phase: 'busy', message: '正在云端生成视频…' });
      }
      return;
    }
    this.busyCount = Math.max(0, this.busyCount - 1);
    if (this.busyCount === 0 && this.state.phase === 'busy') {
      this.patch({ phase: 'ready', message: '视频任务已结束，等待自动关机或下个任务' });
    }
  }

  /** 队列清空时调用：按设定分钟数自动关机（0 分钟立即关机；非托管手动地址不关机） */
  scheduleIdleShutdown(idleMinutes: number): void {
    this.cancelIdleShutdown(false);
    if (!this.managedRuntime || this.busyCount > 0) return;
    if (this.state.phase !== 'ready' && this.state.phase !== 'error') return;

    const delayMs = Math.max(0, Math.round(idleMinutes * 60_000));
    if (delayMs === 0) {
      this.pushLog('队列已空且空闲关机设为 0 分钟，立即自动关机省算力。');
      void this.stop('任务全部完成，已自动关机').catch((err) => {
        console.warn('[cloud-video] 自动关机失败：', describeError(err));
      });
      return;
    }

    const targetIso = new Date(Date.now() + delayMs).toISOString();
    this.pushLog(`队列已空，若 ${idleMinutes} 分钟内无新任务将于 ${targetIso.slice(11, 19)} 自动关机释放算力。`);
    this.patch({
      idleShutdownAt: targetIso,
      message: `任务已完成，无新任务将于 ${idleMinutes} 分钟后自动关机省算力`,
    });
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.busyCount > 0 || !this.managedRuntime) return;
      void this.stop('空闲超时，已自动关机').catch((err) => {
        console.warn('[cloud-video] 空闲自动关机失败：', describeError(err));
      });
    }, delayMs);
    this.idleTimer.unref?.();
  }

  cancelIdleShutdown(broadcastChange = true): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    if (this.state.idleShutdownAt !== null) {
      if (broadcastChange) this.patch({ idleShutdownAt: null });
      else this.state.idleShutdownAt = null;
    }
  }

  /** 软件退出前兜底关闭仍在运行的托管云端机器 */
  async shutdownOnExit(): Promise<void> {
    this.cancelIdleShutdown(false);
    const { cloudVideo: cfg } = await this.getSettings();
    const activePhases: CloudMachinePhase[] = ['starting', 'bootstrapping', 'ready', 'busy', 'restarting'];
    if (!cfg.autoStopOnExit || !this.managedRuntime || !activePhases.includes(this.state.phase)) {
      return;
    }
    try {
      await this.stop('软件退出，已自动关机');
    } catch (err) {
      console.warn('[cloud-video] 退出自动关机失败：', describeError(err));
    }
  }
}
