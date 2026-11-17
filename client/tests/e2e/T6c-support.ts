import { cp, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';

const client = resolve(__dirname, '../..');
const evidence = resolve(client, '../evidence/T6c');
const updateEvidence = process.env['UPDATE_EVIDENCE'] === '1';

export async function isolation(info: TestInfo) {
  // Keep an independent Chromium profile. Module resolution uses this worktree's installed dependencies.
  const root = info.outputPath('app');
  await cp(join(client, 'out'), join(root, 'out'), { recursive: true });
  await cp(join(client, 'resources', 'demo'), join(root, 'resources', 'demo'), { recursive: true });
  await cp(join(client, 'package.json'), join(root, 'package.json'));
  return {
    launch: () => electron.launch({
      args: ['--disable-background-networking', '--disable-component-update', '--no-first-run', root, '--force-device-scale-factor=1'],
      env: { ...process.env, STUDIO_DEMO: '1', STUDIO_USER_DATA_DIR: join(root, '.dev-userdata') } as Record<string, string>,
    }),
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

export async function resize(app: ElectronApplication, width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height });
  await expect.poll(async () => {
    const [actualWidth, actualHeight] = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    return Math.max(Math.abs(actualWidth - width), Math.abs(actualHeight - height));
  }).toBeLessThanOrEqual(1);
}

export async function capture(page: Page, info: TestInfo, name: string) {
  if (updateEvidence) await mkdir(evidence, { recursive: true });
  await page.screenshot({ animations: 'disabled', path: updateEvidence ? join(evidence, name) : info.outputPath(name) });
}
