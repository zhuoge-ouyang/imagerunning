import { makeError, StudioError } from '@shared/errors';
import type { AppSettings, GpuOccupant, GpuScan } from '@shared/types';
import { ComfyClient, describeError } from './client';
import { deviceFromStats } from './connection';
import { managedPid, managesUrl, systemCommand, taskkill } from './process';

interface ComputeProcess {
  pid: number;
  name: string;
  vramUsedMB: number | null;
}

export function parseComputeProcesses(output: string): ComputeProcess[] {
  const processes: ComputeProcess[] = [];
  for (const line of output.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
    if (/^No running processes found\.?$/i.test(line)) continue;
    // Process paths can contain commas; PID and VRAM are the first and last columns.
    const fields = /^(\d+)\s*,\s*(.+)\s*,\s*(\d+|\[N\/A\]|\[Not Supported\])$/i.exec(line);
    if (!fields || Number(fields[1]) < 1) throw new Error('nvidia-smi 返回无法识别的计算进程行');
    const name = fields[2].trim().replace(/^"|"$/g, '').split(/[\\/]/).at(-1)!;
    processes.push({ pid: Number(fields[1]), name, vramUsedMB: /^\d+$/.test(fields[3]) ? Number(fields[3]) : null });
  }
  return processes;
}

export function parseListeningPorts(output: string): Map<number, Set<number>> {
  const ports = new Map<number, Set<number>>();
  for (const line of output.split(/\r?\n/)) {
    // Match a TCP row with a wildcard remote port; established connections have a concrete remote port.
    const fields = /^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/i.exec(line);
    if (!fields || Number(fields[2]) < 1) continue;
    const port = Number(fields[1]);
    const pids = ports.get(port) ?? new Set();
    pids.add(Number(fields[2]));
    ports.set(port, pids);
  }
  return ports;
}

function clientOnPort(port: number): ComfyClient {
  return new ComfyClient('http://127.0.0.1:' + port, 1500);
}

export async function scanGpu(settings: AppSettings): Promise<GpuScan> {
  try {
    const configured = new URL(settings.comfy.url);
    const configuredPort = Number(configured.port || (configured.protocol === 'https:' ? 443 : 80));
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(configured.hostname);
    const ports = [...new Set(settings.gpu.watchPorts)];
    if (!ports.every((port) => Number.isInteger(port) && port > 0 && port <= 65535)) {
      throw new Error('显存检查端口必须是 1–65535 的整数');
    }

    const [compute, network, watched, localStats] = await Promise.all([
      systemCommand('nvidia-smi.exe', ['--query-compute-apps=pid,process_name,used_memory', '--format=csv,noheader,nounits']),
      systemCommand('netstat.exe', ['-ano', '-p', 'TCP']),
      Promise.all(ports.map(async (port) => ({ port, stats: await tryStats(clientOnPort(port)) }))),
      tryStats(new ComfyClient(settings.comfy.url, 1500)),
    ]);
    const listeners = parseListeningPorts(network);
    const excluded = new Set([process.pid, managedPid()]);
    // A Windows venv launcher can delegate the actual listening socket to its child.
    if (local && localStats && managesUrl(settings.comfy.url)) {
      for (const pid of listeners.get(configuredPort) ?? []) excluded.add(pid);
    }
    const computing = new Map(parseComputeProcesses(compute).filter(({ pid }) => !excluded.has(pid)).map((item) => [item.pid, item]));
    const occupants: GpuOccupant[] = [];
    for (const { port, stats } of watched) {
      if (!stats) continue;
      const pids = [...(listeners.get(port) ?? [])];
      if (pids.some((pid) => excluded.has(pid))) continue;
      const pid = pids.length === 1 ? pids[0] : null;
      const info = pid === null ? undefined : computing.get(pid);
      occupants.push({
        id: 'port:' + port,
        kind: 'comfyui',
        port,
        pid,
        name: 'ComfyUI',
        vramUsedMB: info?.vramUsedMB ?? null,
        canFree: true,
      });
      if (pid !== null) computing.delete(pid);
    }
    for (const item of computing.values()) {
      occupants.push({ ...item, id: 'pid:' + item.pid, kind: 'process', port: null, canFree: false });
    }
    const stats = localStats ?? watched.find((item) => item.stats)?.stats;
    return { at: new Date().toISOString(), device: stats ? deviceFromStats(stats) : null, occupants };
  } catch (error) {
    throw new StudioError(makeError('GPU_SCAN_FAILED', describeError(error)));
  }
}

async function tryStats(client: ComfyClient) {
  try {
    return await client.systemStats();
  } catch (error) {
    if (error instanceof StudioError && error.appError.code === 'COMFY_UNREACHABLE') return null;
    throw error;
  }
}

export async function releaseOccupant(occupant: GpuOccupant, mode: 'free' | 'close'): Promise<void> {
  try {
    if (mode === 'free') {
      if (!occupant.canFree || occupant.port === null) throw new Error('这个进程不支持 /free');
      await clientOnPort(occupant.port).free();
    } else if (mode === 'close') {
      if (occupant.pid === null || occupant.pid === process.pid || occupant.pid === managedPid()) {
        throw new Error('无法确定要关闭的其他进程');
      }
      await taskkill(occupant.pid);
    } else {
      throw new Error('不支持的释放方式');
    }
  } catch (error) {
    throw new StudioError(makeError('GPU_RELEASE_FAILED', describeError(error)));
  }
}
