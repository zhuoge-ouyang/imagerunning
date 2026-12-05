import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';
import { startMockComfy } from '../../mock-comfy/server.mjs';
import type { GarmentStudioApi } from '../../src/shared/ipc';

const CLIENT_DIR = fileURLToPath(new URL('../..', import.meta.url));

test('真实模式通过 IPC 检查和复用模拟 ComfyUI', async ({}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'T3-electron-'));
  const appDir = join(root, 'app');
  const mock = await startMockComfy({ port: 0, dir: join(root, 'comfy') });
  try {
    // The unpackaged app derives userData from its build directory. Isolate the settings this test saves.
    await cp(join(CLIENT_DIR, 'out'), join(appDir, 'out'), { recursive: true });
    await cp(join(CLIENT_DIR, 'package.json'), join(appDir, 'package.json'));
    await symlink(join(CLIENT_DIR, 'node_modules'), join(appDir, 'node_modules'), 'junction');
    const userData = join(appDir, '.dev-userdata');
    await mkdir(userData);
    await writeFile(join(userData, 'config.json'), JSON.stringify({
      imageGen: { engine: 'comfy' },
      comfy: { url: mock.url }, gpu: { checkOnStartup: false },
    }));
    const app = await electron.launch({
      args: [appDir],
      env: { ...(process.env as Record<string, string>), STUDIO_DEMO: '0' },
    });
    try {
      const page = await app.firstWindow();
      await page.waitForFunction(() => Boolean((globalThis as { api?: GarmentStudioApi }).api));
      const reports = await page.evaluate(async (url) => {
        const api = (globalThis as unknown as { api: GarmentStudioApi }).api;
        const status = new Promise<boolean>((resolve) => {
          const off = api.on('comfy:status', (report) => {
            off();
            resolve(report.ok);
          });
        });
        await api.settings.update({ comfy: { url } });
        const report = await api.comfy.check();
        const started = await api.comfy.start();
        return { report, started, eventOk: await status };
      }, mock.url);
      expect(reports).toMatchObject({
        report: { ok: true, comfyVersion: '0.45.0-mock', managedByApp: false },
        started: { ok: true, managedByApp: false },
        eventOk: true,
      });
      expect(reports.report.checks.map(({ id, ok }) => [id, ok])).toEqual([
        ['service', true], ['nodes', true], ['models', true],
      ]);
      const evidence = join(CLIENT_DIR, '..', 'evidence', 'T3');
      const update = process.env.UPDATE_EVIDENCE === '1';
      if (update) await mkdir(evidence, { recursive: true });
      await writeFile(update ? join(evidence, 'T3R-connection.json') : testInfo.outputPath('connection.json'),
        JSON.stringify(reports, null, 2) + '\n');
    } finally {
      await app.close();
    }
  } finally {
    await mock.close();
    await rm(root, { recursive: true });
  }
});
