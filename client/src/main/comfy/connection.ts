import { COMFY_DEFAULTS } from '@shared/constants';
import { makeError, StudioError, type ErrorCode } from '@shared/errors';
import type { ConnectionCheck, ConnectionReport, GpuDevice, ModelConfig } from '@shared/types';
import { ComfyClient, describeError, type ComfyStats, type ObjectInfo } from './client';

const MODEL_LOADERS = [
  ['UNETLoader', 'unet_name', 'unet'],
  ['CLIPLoader', 'clip_name', 'clip'],
  ['VAELoader', 'vae_name', 'vae'],
] as const;

export function deviceFromStats(stats: ComfyStats): GpuDevice | null {
  const device = stats.devices.find((entry) =>
    typeof entry.name === 'string' && Number.isFinite(entry.vram_total) && Number.isFinite(entry.vram_free));
  if (!device) return null;
  return {
    name: device.name,
    vramTotalMB: Math.round(device.vram_total / 1024 ** 2),
    vramFreeMB: Math.round(device.vram_free / 1024 ** 2),
  };
}

function success(id: ConnectionCheck['id'], message: string): ConnectionCheck {
  return { id, ok: true, message, detail: null };
}

function failure(id: ConnectionCheck['id'], code: ErrorCode, detail: string): ConnectionCheck {
  const error = makeError(code, detail);
  // ConnectionCheck has no error-code field. Keep the code in the diagnostic detail.
  return { id, ok: false, message: error.message, detail: code + '：' + detail };
}

function options(info: ObjectInfo, field: string): unknown[] {
  const input = info.input?.required?.[field] ?? info.input?.optional?.[field];
  if (!Array.isArray(input)) return [];
  if (Array.isArray(input[0])) return input[0];
  // V3 combo schema can supply the choices as metadata.
  return input[0] === 'COMBO' && Array.isArray(input[1]?.options) ? input[1].options : [];
}

export async function inspectConnection(url: string, model: ModelConfig, managedByApp: boolean): Promise<ConnectionReport> {
  const report: ConnectionReport = {
    at: new Date().toISOString(),
    ok: false,
    checks: [],
    device: null,
    comfyVersion: null,
    managedByApp,
    engine: 'comfy',
    model: model.unet,
  };

  let client: ComfyClient;
  try {
    client = new ComfyClient(url, 3000);
    const stats = await client.systemStats();
    report.device = deviceFromStats(stats);
    report.comfyVersion = stats.system.comfyui_version ?? null;
    report.checks.push(success('service', 'ComfyUI 服务可达。'));
  } catch (error) {
    report.checks.push(
      failure('service', 'COMFY_UNREACHABLE', describeError(error)),
      { id: 'nodes', ok: false, message: '服务不可达，未检查节点。', detail: null },
      { id: 'models', ok: false, message: '服务不可达，未检查模型。', detail: null },
    );
    return report;
  }

  const nodes = await Promise.allSettled(COMFY_DEFAULTS.requiredNodes.map(async (name) => {
    const info = await client.objectInfo(name);
    if (!info || typeof info !== 'object' || Array.isArray(info)) {
      throw new StudioError(makeError('COMFY_UNREACHABLE', '/object_info/' + name + ' 响应格式无效'));
    }
    return { name, info: info[name] };
  }));
  const missing = nodes.flatMap((result) => result.status === 'fulfilled' && !result.value.info ? [result.value.name] : []);
  const failed = nodes.flatMap((result) => result.status === 'rejected' ? [describeError(result.reason)] : []);
  if (missing.length) {
    report.checks.push(failure('nodes', 'COMFY_NODE_MISSING', [...missing, ...failed].join('\n')));
  } else if (failed.length) {
    report.checks.push(failure('nodes', 'COMFY_UNREACHABLE', failed.join('\n')));
  } else {
    report.checks.push(success('nodes', '所需节点齐全。'));
  }

  const infoByNode = new Map(nodes.flatMap((result) => result.status === 'fulfilled' && result.value.info
    ? [[result.value.name, result.value.info] as const]
    : []));
  const missingWeights: string[] = [];
  const missingLoaders: string[] = [];
  for (const [loader, field, key] of MODEL_LOADERS) {
    const info = infoByNode.get(loader);
    if (!info) missingLoaders.push(loader);
    else if (!options(info, field).includes(model[key])) missingWeights.push(loader + '：' + model[key]);
  }

  if (missingWeights.length) {
    report.checks.push(failure('models', 'COMFY_MODEL_MISSING',
      [...missingWeights, ...missingLoaders.map((loader) => '未能检查 ' + loader),
        '请检查模型目录和 shared-models.yaml（文本编码器位于兄弟目录）。'].join('\n')));
  } else if (missingLoaders.length) {
    report.checks.push({ id: 'models', ok: false, message: '部分加载器不可用，未能完成权重检查。', detail: missingLoaders.join('\n') });
  } else {
    report.checks.push(success('models', '所需模型权重齐全。'));
  }
  report.ok = report.checks.every((item) => item.ok);
  return report;
}
