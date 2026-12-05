/**
 * 主进程后端：把 GarmentStudioApi 的各命名空间转发到对应门面（不含 on；事件广播见 ipc/events.ts）
 */
import { join } from 'node:path';
import { app } from 'electron';
import { makeError, StudioError } from '@shared/errors';
import type { GarmentStudioApi } from '@shared/ipc';
import { CONTRACT_VERSION } from '@shared/types';
import * as comfy from './comfy';
import * as exporter from './export';
import * as generation from './generation';
import * as optimizer from './optimizer';
import { isDemo } from './paths';
import * as prompt from './prompt';
import * as settingsService from './settings';
import { getStore } from './store';
import * as video from './video';

export type MainBackend = Omit<GarmentStudioApi, 'on'>;

export function createRealBackend(): MainBackend {
  return {
    app: {
      info: async () => {
        const { dataDir } = await settingsService.getSettings();
        return {
          version: app.getVersion(),
          contractVersion: CONTRACT_VERSION,
          dataDir,
          logDir: join(dataDir, 'logs'),
          isPackaged: app.isPackaged,
          demo: isDemo(),
        };
      },
      // T8 实现（日志归 T8）
      openLogDir: () => Promise.reject(new StudioError(makeError('NOT_IMPLEMENTED', 'app.openLogDir 由 T8 实现'))),
    },
    settings: {
      get: () => settingsService.getSettings(),
      update: (patch) => settingsService.updateSettings(patch),
      setOptimizerKey: (profileId, key) => settingsService.setOptimizerKey(profileId, key),
      setNanoBananaKey: (key) => settingsService.setNanoBananaKey(key),
      pickDirectory: (title, defaultPath) => settingsService.pickDirectory(title, defaultPath),
    },
    projects: {
      list: () => getStore().list(),
      listDamaged: () => getStore().listDamaged(),
      restoreBackup: (id) => getStore().restoreFromBackup(id),
      create: (input) => getStore().create(input),
      open: (id) => getStore().open(id),
      duplicate: (id, input) => getStore().duplicate(id, input),
      rename: (id, name) => getStore().rename(id, name),
      remove: (id) => getStore().remove(id),
    },
    edit: {
      apply: (projectId, command) => getStore().applyEdit(projectId, command),
    },
    assets: {
      pickAndImport: (projectId) => getStore().pickAndImport(projectId),
      importFiles: (projectId, paths) => getStore().importFiles(projectId, paths),
      importClipboard: (projectId) => getStore().importClipboard(projectId),
      importBytes: (projectId, data, fileName) => getStore().importBytes(projectId, data, fileName),
    },
    templates: prompt.realTemplateHandlers(settingsService.getLoadedDataDir, settingsService.getSettings, getStore),
    generation: {
      readiness: (projectId) => generation.readiness(projectId),
      preview: (projectId, angle) => generation.preview(projectId, angle),
      enqueue: (projectId, request) => generation.enqueue(projectId, request),
      cancel: (jobId) => generation.cancel(jobId),
      queue: () => generation.queue(),
    },
    exporter: {
      run: (projectId, request) => exporter.run(projectId, request),
      openFolder: (dir) => exporter.openFolder(dir),
    },
    comfy: {
      check: () => comfy.check(),
      start: () => comfy.start(),
      stop: () => comfy.stop(),
      logTail: (lines) => comfy.logTail(lines),
    },
    gpu: {
      scan: () => comfy.gpuScan(),
      release: (occupantId, mode, confirmed) => comfy.gpuRelease(occupantId, mode, confirmed),
    },
    optimizer: {
      test: (profileId) => optimizer.test(profileId),
      listModels: (profileId) => optimizer.listModels(profileId),
      describeGarment: (projectId, garmentId, hint) => optimizer.describeGarment(projectId, garmentId, hint),
      refineText: (projectId, garmentId, text) => optimizer.refineText(projectId, garmentId, text),
    },
    video: {
      status: () => video.status(),
      refresh: () => video.refresh(),
      beginAuth: () => video.beginAuth(),
      completeAuth: (code) => video.completeAuth(code),
      startMachine: () => video.startMachine(),
      stopMachine: () => video.stopMachine(),
      restartMachine: (mode) => video.restartMachine(mode),
      listJobs: (projectId) => video.listJobs(projectId),
      enqueue: (input) => video.enqueue(input),
      cancelJob: (jobId) => video.cancelJob(jobId),
      openVideoFolder: (projectId) => video.openVideoFolder(projectId),
    },
  };
}
