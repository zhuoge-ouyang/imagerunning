import { app, dialog } from 'electron';
import { broadcast } from '../ipc/events';
import { isDemo } from '../paths';
import { getSettings, updateSettings } from '../settings';
import type { FileProjectStore } from './file';

export function configureElectronStore(store: FileProjectStore): void {
  if (isDemo()) return;
  store.configure({ getSettings, updateSettings, broadcast });
  store.registerQuitHandler(app, dialog);
}
