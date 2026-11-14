/**
 * 主进程入口（T0 第 1 段：最小可运行版，下一段扩展 IPC、自定义协议与业务服务）
 */
import { join } from 'node:path';
import { app, BrowserWindow, dialog, Menu } from 'electron';

const APP_TITLE = '服装换装工作台';

/*
 * 未打包运行（npm run dev / 本地测试）时，把 userData 固定到 client/.dev-userdata，不写系统 AppData。
 * 必须在 app ready 与单实例锁之前设置：单实例锁基于 userData 目录。
 * 构建产物位于 client/out/main/index.js，所以 client 目录是 __dirname 的上两级。
 */
if (!app.isPackaged) {
  app.setPath('userData', join(__dirname, '..', '..', '.dev-userdata'));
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

  app
    .whenReady()
    .then(() => {
      createMainWindow();
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
      });
    })
    .catch((error: unknown) => {
      dialog.showErrorBox('启动失败', `主窗口创建失败：${describeError(error)}\n请关闭后重新启动；如仍失败，请把这段信息反馈给开发者。`);
      app.quit();
    });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
