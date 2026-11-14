/**
 * 主进程入口（T0：素材协议、IPC 与各工作包门面；演示模式使用内存存储与样例任务）
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, Menu } from 'electron';
import { createRealBackend, type MainBackend } from './backend';
import { createDemoBackend } from './demo/backend';
import { seedDemoProjects } from './demo/data';
import { broadcast } from './ipc/events';
import { registerIpc } from './ipc/register';
import { devUserDataDir, isDemo, resourcesDir } from './paths';
import { handleAssetProtocol, registerAssetSchemePrivileges } from './protocol';
import { setStore } from './store';
import { MemoryProjectStore } from './store/memory';

const APP_TITLE = '服装换装工作台';

/*
 * 未打包运行（npm run dev / 本地测试）时，把 userData 固定到 client/.dev-userdata，不写系统 AppData。
 * 必须在 app ready 与单实例锁之前设置：单实例锁基于 userData 目录。
 * 构建产物位于 client/out/main/index.js，所以 client 目录是 __dirname 的上两级（见 paths.ts）。
 */
if (!app.isPackaged) {
  app.setPath('userData', devUserDataDir());
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reportLoadFailure(target: string, error: unknown): void {
  dialog.showErrorBox(
    '界面加载失败',
    `无法加载界面：${target}\n原因：${describeError(error)}\n\n` +
      '开发时请确认 npm run dev 仍在运行；直接启动构建产物前请先执行 npm run build。',
  );
}

/**
 * 演示模式：任务只存在内存里，不读写真实数据目录；样例任务来自 resources/demo。
 * 素材文件写在系统临时目录，每次启动先清掉上次的（单实例锁保证没有别的实例在用）。
 */
async function setupDemoMode(): Promise<MainBackend> {
  const rootDir = join(app.getPath('temp'), 'garment-studio-demo');
  await rm(rootDir, { recursive: true, force: true });
  const store: MemoryProjectStore = new MemoryProjectStore([], {
    rootDir,
    onProjectChange: (project) => broadcast('project:changed', { project }),
    onListChange: () => {
      store.list().then(
        (projects) => broadcast('projects:listChanged', { projects }),
        (error: unknown) => console.warn('[demo] 读取任务列表失败：', describeError(error)),
      );
    },
  });
  await seedDemoProjects(store, join(resourcesDir(), 'demo'));
  setStore(store);
  return createDemoBackend(store);
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1487,
    height: 1058,
    minWidth: 1280,
    minHeight: 800,
    title: APP_TITLE,
    show: false,
    backgroundColor: '#f4f5f7',
    webPreferences: {
      // sandbox 模式下 preload 必须是 CommonJS 单文件；electron-vite 输出为 out/preload/index.js
      preload: join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  // 页面不能自行打开新窗口
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devServerUrl) {
    win.loadURL(devServerUrl).catch((error: unknown) => reportLoadFailure(devServerUrl, error));
  } else {
    const indexHtml = join(__dirname, '..', 'renderer', 'index.html');
    win.loadFile(indexHtml).catch((error: unknown) => reportLoadFailure(indexHtml, error));
  }

  return win;
}

if (!app.requestSingleInstanceLock()) {
  // 已有实例在运行：本实例直接退出，由已有实例在 second-instance 中把窗口带到前台
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  // 不使用默认菜单；在 ready 之前设置，Electron 就不会创建默认菜单
  Menu.setApplicationMenu(null);

  // 素材协议的特权必须在 app ready 之前注册
  registerAssetSchemePrivileges();

  app
    .whenReady()
    .then(async () => {
      handleAssetProtocol();
      // 演示数据必须在建窗口之前准备好：界面一加载就会读任务列表
      const backend = isDemo() ? await setupDemoMode() : createRealBackend();
      // 每个 IPC 通道都必须有对应的后端函数；缺失时这里直接抛错，由下面的 catch 报告
      registerIpc(backend);
      createMainWindow();
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
      });
    })
    .catch((error: unknown) => {
      dialog.showErrorBox(
        '启动失败',
        `程序初始化失败：${describeError(error)}\n请关闭后重新启动；如仍失败，请把这段信息反馈给开发者。`,
      );
      app.quit();
    });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
