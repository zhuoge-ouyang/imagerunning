import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DEFAULT_MODEL_CONFIG } from '../../src/shared/constants';
import { compileSpec } from '../../src/main/generation/spec';
import { templateHandlers } from '../../src/main/prompt';
import { fileTemplates } from '../../src/main/prompt/storage';
import { MemoryProjectStore } from '../../src/main/store/memory';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'garment-studio-t6-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it('内置模板可预览，自定义模板可落盘重载，使用中的模板不可删', async () => {
  const store = new MemoryProjectStore();
  const project = await store.create({ name: 'T6 模板测试', outfitType: 'dress' });
  const handlers = () => templateHandlers(fileTemplates(() => dir), () => store, async (project, angle) => {
    const { spec, warnings } = compileSpec(project, angle, DEFAULT_MODEL_CONFIG);
    return { prompt: spec.prompt, inputs: spec.inputs, warnings };
  });
  const api = handlers();
  const builtins = await api.list();
  expect(builtins.filter(({ kind }) => kind === 'fitting')).toHaveLength(6);
  expect(builtins.filter(({ kind }) => kind === 'output')).toHaveLength(3);
  expect(builtins.find(({ id }) => id === 'output/studio-gray@1')?.defaultOutput).toMatchObject({
    width: 1344, height: 1792, candidates: 2, seedMode: 'fixed',
  });
  await expect(api.preview(project.id, 'front', 'fitting/top@1')).rejects.toMatchObject({ appError: { code: 'TEMPLATE_NOT_FOUND' } });
  const preview = await api.preview(project.id, 'front', 'output/studio-gray@1');
  expect(preview.prompt).toContain('light-gray studio background');
  expect(await store.get(project.id)).toEqual(project);

  const custom = await api.saveAs('output/studio-gray@1', ' 灰底测试 ');
  expect(custom).toMatchObject({ kind: 'output', name: '灰底测试', builtin: false });
  const file = join(dir, 'templates', custom.id.slice('custom/'.length) + '.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  expect(data).toMatchObject({ version: 1, id: custom.id, name: custom.name });
  data.text += ' Keep the floor matte.';
  await writeFile(file, JSON.stringify(data), 'utf8');
  const reopened = handlers();
  expect(await reopened.list()).toContainEqual(custom);
  const changed = await store.applyEdit(project.id, { type: 'setPrompt', outputPresetId: custom.id });
  expect(compileSpec(changed, 'front', DEFAULT_MODEL_CONFIG).spec.prompt).toContain('Keep the floor matte.');
  await expect(reopened.remove(custom.id)).rejects.toMatchObject({ appError: { code: 'INVALID_COMMAND' } });
  await expect(reopened.remove('output/studio-gray@1')).rejects.toMatchObject({ appError: { code: 'INVALID_COMMAND' } });
  await store.applyEdit(project.id, { type: 'setPrompt', outputPresetId: project.prompt.outputPresetId });
  await reopened.remove(custom.id);
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(reopened.preview(project.id, 'front', custom.id)).rejects.toMatchObject({ appError: { code: 'TEMPLATE_NOT_FOUND' } });
});

it('换装自定义 JSON 拒绝无效占位符，错误可定位到文件', async () => {
  const storage = fileTemplates(() => dir);
  const store = new MemoryProjectStore();
  const api = templateHandlers(storage, () => store, async () => ({ prompt: '', inputs: [], warnings: [] }));
  const saved = await api.saveAs('fitting/top+skirt@1', '服装双件模板');
  const file = join(dir, 'templates', saved.id.slice('custom/'.length) + '.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.angles.side = data.angles.side.replace('{{g2}}', '{{invalid}}');
  await writeFile(file, JSON.stringify(data), 'utf8');
  await expect(api.list()).rejects.toMatchObject({
    appError: { code: 'PROJECT_IO', detail: expect.stringContaining('换装模板角度语句或占位符无效：side') },
  });
});
