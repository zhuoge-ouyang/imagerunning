/**
 * 路径约定（主进程）
 *
 * 开发（未打包）：构建产物位于 client/out/main/index.js，client 目录是 __dirname 的上两级。
 * 打包后：任务数据默认放在「文档\服装换装工作台」，资源在 process.resourcesPath。
 */
import { join, resolve } from 'node:path';
import { app } from 'electron';

/** 未打包运行（npm run dev / 本地测试） */
export const isDev = !app.isPackaged;

/** client 目录（开发时有意义）：out/main 往上两级 */
export function clientDir(): string {
  return resolve(__dirname, '..', '..');
}

/** 开发时的 userData：client/.dev-userdata，不写系统 AppData */
export function devUserDataDir(): string {
  return join(clientDir(), '.dev-userdata');
}

/** 任务数据目录的默认值：开发时 client/data-dev，打包后「文档\服装换装工作台」 */
export function defaultDataDir(): string {
  return isDev ? join(clientDir(), 'data-dev') : join(app.getPath('documents'), '服装换装工作台');
}

/** 随程序发布的资源目录（模板、工作流等）：开发时 client/resources，打包后 process.resourcesPath */
export function resourcesDir(): string {
  return isDev ? join(clientDir(), 'resources') : process.resourcesPath;
}

/** 仓库根目录（client 的上一级）；打包后没有仓库，返回 null */
export function repoRootDir(): string | null {
  return isDev ? resolve(clientDir(), '..') : null;
}

/** 演示模式：环境变量 STUDIO_DEMO=1，或启动参数含 --demo */
export function isDemo(): boolean {
  return process.env['STUDIO_DEMO'] === '1' || process.argv.includes('--demo');
}
