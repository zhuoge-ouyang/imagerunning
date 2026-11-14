/**
 * 主进程 → 界面的事件广播
 */
import { BrowserWindow } from 'electron';
import { eventChannel, type StudioEvents } from '@shared/ipc';

/** 发给所有窗口；通道为 studio-event:<事件名> */
export function broadcast<E extends keyof StudioEvents>(event: E, payload: StudioEvents[E]): void {
  const channel = eventChannel(event);
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}
