import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudMachineStatus, VideoJob } from '@shared/types';
import { defaultSettings, mergeSettings } from '../../src/main/settings/pure';
import { MemoryProjectStore } from '../../src/main/store/memory';
import {
  parseBootstrapOutput,
  parseSessionsOutput,
  parseUsageOutput,
  parseWhoamiOutput,
  toWslPath,
  type ColabRunner,
} from '../../src/main/video/colabCli';
import { CloudMachineManager } from '../../src/main/video/machine';
import { buildVideoWorkflow, CloudVideoQueue, extractVideoFile } from '../../src/main/video/queue';

const WORKFLOW_TEMPLATE = resolve(__dirname, '..', '..', 'workflows', 'video.h3.i2v@1.json');

interface FakeRemoteComfy {
  url: string;
  uploads: number;
  prompts: Array<Record<string, unknown>>;
  close(): Promise<void>;
}

async function startFakeVideoComfy(): Promise<FakeRemoteComfy> {
  const prompts: Array<Record<string, unknown>> = [];
  let uploads = 0;
  const fakeMp4 = Buffer.from('00000018667479706d703432', 'hex');

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/system_stats') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        system: { comfyui_version: '0.45.0-cloud' },
        devices: [{ name: 'NVIDIA RTX PRO 6000', vram_total: 96 * 1024 ** 3, vram_free: 90 * 1024 ** 3 }],
      }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      uploads += 1;
      for await (const _chunk of req) {
        // consume multipart body
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: `frame_${uploads}.png`, subfolder: 'garment-video', type: 'input' }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Record<string, unknown>; prompt_id?: string };
      prompts.push(payload.prompt);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: payload.prompt_id ?? `p-${prompts.length}` }));
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      const id = decodeURIComponent(url.pathname.slice('/history/'.length));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        [id]: {
          status: { status_str: 'success', completed: true, messages: [] },
          outputs: {
            '92': {
              videos: [{ filename: `out_${id}.mp4`, subfolder: 'video', type: 'output' }],
            },
          },
        },
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(fakeMp4);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('listen failed');
  return {
    url: `http://127.0.0.1:${address.port}`,
    get uploads() {
      return uploads;
    },
    prompts,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

describe('云端图生视频与 PRO 6000 自动开关机管家', () => {
  let dir: string;
  let store: MemoryProjectStore;
  let remote: FakeRemoteComfy;
  let settings: ReturnType<typeof defaultSettings>;
  let samplePng: Buffer;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cloud-video-unit-'));
    store = new MemoryProjectStore([], { rootDir: join(dir, 'projects') });
    remote = await startFakeVideoComfy();
    settings = defaultSettings({ dataDir: dir, comfyInstallDir: '' });
    samplePng = await sharp({ create: { width: 120, height: 180, channels: 3, background: '#aa5577' } }).png().toBuffer();
  });

  afterEach(async () => {
    await remote?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('Colab CLI 输出解析与路径转换准确无误', () => {
    expect(toWslPath('D:\\project\\chaichai\\视频工作台\\script.py')).toBe('/mnt/d/project/chaichai/视频工作台/script.py');
    expect(parseUsageOutput('Current balance: 995.40 compute units\nUsage rate: 8.92/hr\nActive assignments: 1')).toMatchObject({
      balance: 995.4,
      rateHourly: 8.92,
      activeAssignments: 1,
    });
    expect(parseWhoamiOutput('Email: user@gmail.com\nStatus: OK', 0)).toMatchObject({
      authenticated: true,
      email: 'user@gmail.com',
    });
    expect(parseSessionsOutput('Session   GPU\ngarment-video  G4\n')).toEqual([
      { name: 'garment-video', rawLine: 'garment-video  G4' },
    ]);
    expect(parseBootstrapOutput('CLOUD_GPU_NAME=NVIDIA RTX PRO 6000\nCLOUD_GPU_VRAM_GB=96.0\nREADY_COMFY_URL=https://abc.trycloudflare.com\n')).toEqual({
      comfyUrl: 'https://abc.trycloudflare.com',
      gpuName: 'NVIDIA RTX PRO 6000',
      vramGB: 96,
    });
  });

  it('cloudVideo 默认配置与非法参数校验正确', () => {
    expect(settings.cloudVideo).toMatchObject({
      gpu: 'G4',
      highMem: true,
      autoStartOnTask: true,
      idleShutdownMinutes: 5,
      autoStopOnExit: true,
    });
    const updated = mergeSettings(settings, { cloudVideo: { gpu: 'A100', idleShutdownMinutes: 0 } });
    expect(updated.cloudVideo.gpu).toBe('A100');
    expect(updated.cloudVideo.idleShutdownMinutes).toBe(0);
    expect(() => mergeSettings(settings, { cloudVideo: { gpu: 'RTX4090' } } as never)).toThrow();
    expect(() => mergeSettings(settings, { cloudVideo: { idleShutdownMinutes: -2 } })).toThrow();
  });

  it('工作流注入参数并根据步数切换 4 步 / 8 步 Turbo LoRA', async () => {
    const raw = JSON.parse(await readFile(WORKFLOW_TEMPLATE, 'utf8'));
    const wf4 = buildVideoWorkflow(raw, {
      uploadedImage: 'garment-video/a.png',
      prompt: '微笑转身',
      width: 768,
      height: 1152,
      length: 76,
      steps: 4,
      seed: 12345,
      filenamePrefix: 'video/test',
    });
    expect(wf4['114']?.inputs['image']).toBe('garment-video/a.png');
    expect(wf4['104']?.inputs['prompt']).toBe('微笑转身');
    expect(wf4['121']?.inputs['lora_name']).toContain('4step');
    expect(wf4['9']?.inputs['steps']).toBe(4);
    expect(extractVideoFile({ '92': { videos: [{ filename: 'clip.mp4', subfolder: 'video', type: 'output' }] } })?.filename).toBe('clip.mp4');
  });

  it('有任务自动开机 PRO 6000 → 连跑两条视频并下载到本地 → 队列空后自动关机', async () => {
    settings.cloudVideo.idleShutdownMinutes = 0; // 测试用 0 分钟立即关机验证闭环
    let sessionActive = false;
    const calls = { start: 0, stop: 0, restartKernel: 0, bootstrap: 0 };

    const runner: ColabRunner = {
      whoami: async () => ({ authenticated: true, email: 'boss@gmail.com', detail: null }),
      usage: async () => ({
        balance: 1000,
        rateHourly: sessionActive ? 8.9 : 0,
        activeAssignments: sessionActive ? 1 : 0,
        fetchedAt: new Date().toISOString(),
      }),
      sessions: async () => (sessionActive ? [{ name: 'garment-video', rawLine: 'garment-video G4' }] : []),
      beginAuth: async () => 'https://accounts.google.com/o/oauth2/auth',
      completeAuth: async () => undefined,
      startSession: async () => {
        calls.start += 1;
        sessionActive = true;
      },
      stopSession: async () => {
        calls.stop += 1;
        sessionActive = false;
      },
      restartKernel: async () => {
        calls.restartKernel += 1;
      },
      bootstrapComfy: async () => {
        calls.bootstrap += 1;
        return { comfyUrl: remote.url, gpuName: 'NVIDIA RTX PRO 6000', vramGB: 96 };
      },
    };

    const machineEvents: CloudMachineStatus[] = [];
    const jobSnapshots: VideoJob[][] = [];
    const machine = new CloudMachineManager(
      async () => settings,
      runner,
      (event, payload) => {
        if (event === 'video:machine') machineEvents.push(payload as CloudMachineStatus);
      },
      { bootstrapScriptPath: () => 'bootstrap_h3_video.py' },
    );
    const queue = new CloudVideoQueue(
      store,
      async () => settings,
      machine,
      (event, payload) => {
        if (event === 'video:jobs') jobSnapshots.push((payload as { jobs: VideoJob[] }).jobs);
      },
      { workflowTemplatePath: () => WORKFLOW_TEMPLATE, pollIntervalMs: 30 },
    );

    const { id: projectId } = await store.create({ name: '视频闭环测试', outfitType: 'dress' });
    const imported = await store.importBytes(projectId, samplePng, 'front.png');
    const assetId = imported.assets[0]!.id;

    // 连续丢进 2 条视频任务
    const job1 = await queue.enqueue({ projectId, sourceAssetId: assetId, prompt: '第一条展示视频', steps: 8 });
    const job2 = await queue.enqueue({ projectId, sourceAssetId: assetId, prompt: '第二条极速视频', steps: 4 });

    // 等两条视频全完成，且云端机器自动关机回 stopped 状态
    await vi.waitFor(async () => {
      const list = await queue.list(projectId);
      expect(list.find((j) => j.id === job1.id)?.status).toBe('done');
      expect(list.find((j) => j.id === job2.id)?.status).toBe('done');
      expect(machine.snapshot().phase).toBe('stopped');
    }, { timeout: 6000 });

    // 核心省钱指标：两条任务只开机 1 次、部署 1 次，全跑完自动关机 1 次！
    expect(calls).toEqual({ start: 1, stop: 1, restartKernel: 0, bootstrap: 1 });
    expect(remote.uploads).toBe(2);
    expect(remote.prompts).toHaveLength(2);

    const finalJobs = await queue.list(projectId);
    const done1 = finalJobs.find((j) => j.id === job1.id)!;
    expect(done1.outputFile).toBeTruthy();
    expect(done1.videoUrl).toContain(`studio-asset://video/${projectId}/`);
    expect((await stat(done1.outputFile!)).size).toBeGreaterThan(0);

    // 验证重启（kernel 快速重启 + vm 换机重开）以及退出兜底关机
    await machine.ensureReady();
    expect(calls.start).toBe(2);
    await machine.restart('kernel');
    expect(calls.restartKernel).toBe(1);
    expect(machine.snapshot().phase).toBe('ready');

    await machine.restart('vm');
    expect(calls.stop).toBe(2);
    expect(calls.start).toBe(3);
    expect(machine.snapshot().phase).toBe('ready');

    await machine.shutdownOnExit();
    expect(calls.stop).toBe(3);
    expect(machine.snapshot().phase).toBe('stopped');
    expect(machineEvents.length).toBeGreaterThan(0);
    expect(jobSnapshots.length).toBeGreaterThan(0);
  });
});
