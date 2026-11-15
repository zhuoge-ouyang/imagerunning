import { randomUUID } from 'node:crypto';
import { makeError, StudioError } from '@shared/errors';
import type { GarmentStudioApi } from '@shared/ipc';
import type { Angle, AppSettings, Project, TemplatePreview } from '@shared/types';
import { compileSpec, validateAngle } from '../generation/spec';
import type { ProjectStore } from '../store';
import { CUSTOM_ID, fitsTemplate, getTemplate, listBuiltins, summarize, templateNotFound, setCustomTemplateLookup } from './catalog';
import { fileTemplates, type TemplateStorage } from './storage';

export { compilePrompt } from './compile';
export { memoryTemplates } from './storage';

function invalid(message: string, recovery: string): StudioError {
  return new StudioError(makeError('INVALID_COMMAND', null, { message, recovery }));
}

export function templateHandlers(
  storage: TemplateStorage,
  getStore: () => ProjectStore,
  render: (project: Project, angle: Angle) => Promise<TemplatePreview>,
  prepare?: () => Promise<unknown>,
): GarmentStudioApi['templates'] {
  setCustomTemplateLookup(storage.read);
  return {
    async list() {
      await prepare?.();
      return [...listBuiltins(), ...storage.list().sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))].map(summarize);
    },
    async preview(projectId, angle, templateId) {
      validateAngle(angle);
      await prepare?.();
      const template = getTemplate(templateId);
      const project = await getStore().get(projectId);
      if (template.kind === 'fitting' && !fitsTemplate(template, project.outfitType)) throw templateNotFound(templateId);
      const prompt = { ...project.prompt };
      if (template.kind === 'fitting') prompt.fittingTemplateId = template.id;
      else prompt.outputPresetId = template.id;
      return render({ ...project, prompt }, angle);
    },
    async saveAs(templateId, name) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
        throw invalid('模板名称须为 1–80 个字符。', '输入模板名称后重新保存。');
      }
      await prepare?.();
      const source = getTemplate(templateId);
      const template = { ...source, id: 'custom/' + randomUUID(), name: name.trim() };
      storage.write(template);
      return summarize(template);
    },
    async remove(templateId) {
      if (!CUSTOM_ID.test(templateId)) throw invalid('只可删除自定义模板。', '请选择自定义模板。');
      await prepare?.();
      if (!storage.read(templateId)) throw templateNotFound(templateId);
      const store = getStore();
      for (const { id, name } of await store.list()) {
        const { prompt } = await store.get(id);
        if (prompt.fittingTemplateId === templateId || prompt.outputPresetId === templateId) {
          throw invalid('模板正在被「' + name + '」使用。', '先在该任务应用其他模板，再删除此模板。');
        }
      }
      storage.remove(templateId);
    },
  };
}

export function realTemplateHandlers(
  getDataDir: () => string, getSettings: () => Promise<AppSettings>, getStore: () => ProjectStore,
): GarmentStudioApi['templates'] {
  return templateHandlers(fileTemplates(getDataDir), getStore, async (project, angle) => {
    const { spec, warnings } = compileSpec(project, angle, (await getSettings()).comfy.model);
    return { prompt: spec.prompt, inputs: spec.inputs, warnings };
  }, getSettings);
}
