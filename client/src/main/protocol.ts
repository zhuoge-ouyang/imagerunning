/**
 * 素材协议 studio-asset://local/<projectId>/<assetId>/<variant>
 * 界面用它显示图片，不暴露真实磁盘路径。
 */
import { pathToFileURL } from 'node:url';
import { net, protocol } from 'electron';
import { ASSET_PROTOCOL } from '@shared/ipc';
import { getStore } from './store';

const ASSET_ID_PATTERN = /^[0-9a-f]{64}$/;
const PROJECT_ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;

export interface AssetRequest {
  projectId: string;
  assetId: string;
  variant: 'thumb' | 'full';
}

/** 必须在 app ready 之前调用 */
export function registerAssetSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ASSET_PROTOCOL,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ]);
}

/** 解析素材地址；格式不对返回 null */
export function parseAssetUrl(url: string): AssetRequest | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${ASSET_PROTOCOL}:` || parsed.hostname !== 'local') return null;
  const segments = parsed.pathname.split('/').slice(1);
  if (segments.length !== 3) return null;
  const [rawProjectId, assetId, variant] = segments as [string, string, string];
  let projectId: string;
  try {
    projectId = decodeURIComponent(rawProjectId);
  } catch {
    return null;
  }
  if (!PROJECT_ID_PATTERN.test(projectId) || !ASSET_ID_PATTERN.test(assetId)) return null;
  if (variant !== 'thumb' && variant !== 'full') return null;
  return { projectId, assetId, variant };
}

function notFound(): Response {
  return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

/** app ready 之后调用：把素材地址映射到任务存储里的文件；任何失败都返回 404 */
export function handleAssetProtocol(): void {
  protocol.handle(ASSET_PROTOCOL, async (request) => {
    const asset = parseAssetUrl(request.url);
    if (!asset) return notFound();
    try {
      const file = await getStore().assetPath(asset.projectId, asset.assetId, asset.variant);
      const response = await net.fetch(pathToFileURL(file).toString());
      return response.ok ? response : notFound();
    } catch (err) {
      console.warn(`[${ASSET_PROTOCOL}] ${request.url} 读取失败：`, err instanceof Error ? err.message : err);
      return notFound();
    }
  });
}
