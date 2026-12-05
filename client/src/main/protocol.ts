/**
 * 素材协议 studio-asset://local/<projectId>/<assetId>/<variant>
 * 界面用它显示图片，不暴露真实磁盘路径。
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { net, protocol } from 'electron';
import { ASSET_PROTOCOL } from '@shared/ipc';
import { getSettings } from './settings';
import { getStore } from './store';

const ASSET_ID_PATTERN = /^[0-9a-f]{64}$/;
const PROJECT_ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;
const VIDEO_FILE_PATTERN = /^[0-9A-Za-z._-]{1,128}\.(mp4|webm|mov)$/i;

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

export interface VideoAssetRequest {
  projectId: string;
  fileName: string;
}

/** 解析视频素材地址 studio-asset://video/<projectId>/<fileName>；格式不对返回 null */
export function parseVideoAssetUrl(url: string): VideoAssetRequest | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${ASSET_PROTOCOL}:` || parsed.hostname !== 'video') return null;
  const segments = parsed.pathname.split('/').slice(1);
  if (segments.length !== 2) return null;
  const [rawProjectId, rawFileName] = segments as [string, string];
  let projectId: string;
  let fileName: string;
  try {
    projectId = decodeURIComponent(rawProjectId);
    fileName = decodeURIComponent(rawFileName);
  } catch {
    return null;
  }
  if (!PROJECT_ID_PATTERN.test(projectId) || !VIDEO_FILE_PATTERN.test(fileName)) return null;
  return { projectId, fileName };
}

function notFound(): Response {
  return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

/** app ready 之后调用：把素材地址映射到任务存储里的文件；任何失败都返回 404 */
export function handleAssetProtocol(): void {
  protocol.handle(ASSET_PROTOCOL, async (request) => {
    const video = parseVideoAssetUrl(request.url);
    if (video) {
      try {
        const { dataDir } = await getSettings();
        const file = join(dataDir, 'projects', video.projectId, 'videos', video.fileName);
        const response = await net.fetch(pathToFileURL(file).toString());
        return response.ok ? response : notFound();
      } catch (err) {
        console.warn(`[${ASSET_PROTOCOL}] ${request.url} 读取视频失败：`, err instanceof Error ? err.message : err);
        return notFound();
      }
    }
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
