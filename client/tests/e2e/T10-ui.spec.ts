import { once } from 'node:events';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { _electron as electron, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import sharp from 'sharp';
import type { GarmentStudioApi } from '../../src/shared/ipc';
import type { OutfitType } from '../../src/shared/types';

const CLIENT = resolve(__dirname, '..', '..');
const EVIDENCE = resolve(CLIENT, '..', 'evidence', 'T10');
const BEARER = 't10c-local-fixture-only';
const MODEL = 'fixture-vision';
const PROFILE = 'T10c 本机假服务';
const DRESS_TEXT = 'Blue-and-white short dress with a fitted bodice.\nNeckline & openings: front keyhole below the stand collar.\nFabric: sheer floral lace on the collar.';
const DRESS_SUMMARY = '蓝白色收腰短连衣裙。\n领口与开口：立领下方为前中钥匙孔。\n面料：领口为透肤花卉蕾丝。';
const PANTS_TEXT = 'Black straight-leg trousers.\nWaistband & closures: back-center zip.\nLegs: full-length straight cut.';
const PANTS_SUMMARY = '黑色直筒长裤。\n腰头与闭合件：后中拉链。\n裤身：直筒长裤。';

interface InputPart { type: string; text?: string; image_url?: string }
interface CapturedRequest {
  path: string;
  authorized: boolean;
  model?: string;
  instructions?: string;
  input?: string | { content: InputPart[] }[];
}

async function fakeOptimizer() {
  const requests: CapturedRequest[] = [];
  let mode: 'success' | 'auth' | 'region' = 'success';
  const server = createServer(async (request, response) => {
    const path = request.url ?? '';
    if (path !== '/v1/models' && path !== '/v1/responses') {
      // Real-mode startup probes ComfyUI at this loopback server as well.
      response.writeHead(404).end();
      return;
    }
    const body = [];
    for await (const chunk of request) body.push(chunk as Buffer);
    const payload = body.length ? JSON.parse(Buffer.concat(body).toString('utf8')) as Omit<CapturedRequest, 'path' | 'authorized'> : {};
    const authorized = request.headers.authorization === 'Bearer ' + BEARER;
    requests.push({ ...payload, path, authorized });
    const json = (result: unknown, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    if (!authorized || mode === 'auth') {
      json({ error: { code: 'invalid_api_key', message: 'Synthetic credential rejected: ' + BEARER } }, 401);
    } else if (mode === 'region') {
      json({ error: { code: 'unsupported_country_region_territory', message: 'Synthetic region block: ' + BEARER } }, 403);
    } else if (path === '/v1/models') {
      json({ data: [{ id: MODEL }, { id: 'fixture-vision-mini' }, { id: 'whisper-1' }] });
    } else if (typeof payload.input === 'string') {
      json({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
    } else {
      const pants = payload.instructions?.includes('服装品类：裤装');
      json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{
        type: 'output_text', text: JSON.stringify({
          description_en: pants ? PANTS_TEXT : DRESS_TEXT, summary_zh: pants ? PANTS_SUMMARY : DRESS_SUMMARY,
        }),
      }] }] });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('需要回环 TCP 地址');
  return {
    origin: 'http://127.0.0.1:' + address.port,
    requests,
    setMode(next: typeof mode) { mode = next; },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
    },
  };
}

async function capture(target: Locator, testInfo: TestInfo, name: string) {
  const update = process.env.UPDATE_EVIDENCE === '1';
  if (update) await mkdir(EVIDENCE, { recursive: true });
  await target.screenshot({ path: update ? join(EVIDENCE, name) : testInfo.outputPath(name) });
}

async function seedProject(page: Page, type: OutfitType, name: string) {
  const bytes = await sharp({ create: { width: 700, height: 350, channels: 3, background: '#546aa4' } }).png().toBuffer();
  const projectId = await page.evaluate(async ({ type, name, bytes }) => {
    const { api } = window as unknown as { api: GarmentStudioApi };
    const project = await api.projects.create({ name, outfitType: type });
    const { assets } = await api.assets.importBytes(project.id, new Uint8Array(bytes), 'fixture.png');
    const assetId = assets[0]!.id;
    await api.edit.apply(project.id, { type: 'assignSlot', target: { type: 'model' }, angle: 'front', assetId });
    await api.edit.apply(project.id, { type: 'assignSlot', target: { type: 'garment', garmentId: 'g1' }, angle: 'front', assetId });
    await api.edit.apply(project.id, { type: 'addAux', garmentId: 'g1', assetId, label: '平铺', useIn: ['front'] });
    await api.edit.apply(project.id, { type: 'addDetail', garmentId: 'g1', assetId, label: '领口', useIn: ['front'] });
    await api.settings.update({ ui: { lastProjectId: project.id } });
    return project.id;
  }, { type, name, bytes: [...bytes] });
  await page.reload();
  await expect(page.getByRole('button', { name: '切换任务', exact: true })).toContainText(name);
  await page.getByRole('tab', { name: '通用', exact: true }).click();
  return projectId;
}

async function openOptimizerSettings(page: Page) {
  await page.getByRole('button', { name: '全局设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '全局设置' });
  await settings.getByText('提示词优化', { exact: true }).click();
  return settings;
}

async function expectNoBearer(page: Page) {
  await expect(page.locator('body')).not.toContainText(BEARER);
  expect(await page.getByLabel('API Key', { exact: true }).all()).toHaveLength(0);
}

test('真实模式配置云端优化、确认上传、应用和撤销分节建议', async ({}, testInfo) => {
  const fake = await fakeOptimizer();
  const testResults = resolve(CLIENT, 'test-results');
  await mkdir(testResults, { recursive: true });
  const parent = await realpath(testResults);
  const root = await mkdtemp(join(parent, 't10c-ui-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    // 放在 client/test-results 下，让应用解析本工作树的依赖，用户目录与真实数据隔离。
    await cp(join(CLIENT, 'out'), join(root, 'out'), { recursive: true });
    await cp(join(CLIENT, 'resources'), join(root, 'resources'), { recursive: true });
    await cp(join(CLIENT, 'package.json'), join(root, 'package.json'));
    await mkdir(join(root, '.dev-userdata'));
    await writeFile(join(root, '.dev-userdata', 'config.json'), JSON.stringify({
      comfy: { url: fake.origin, autoStart: false },
      gpu: { checkOnStartup: false },
      optimizer: { maxImageEdge: 300 },
    }));
    const env: Record<string, string> = { STUDIO_DATA_DIR: join(root, 'projects') };
    for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE']) {
      const value = process.env[name];
      if (value) env[name] = value;
    }
    app = await electron.launch({
      args: ['--disable-background-networking', '--disable-component-update', '--no-first-run', root],
      env,
    });
    const page = await app.firstWindow();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await app.evaluate(({ session }, origin) => {
      const filter = { urls: ['http://*/*', 'https://*/*'] };
      session.defaultSession.webRequest.onBeforeRequest(filter, (_details, done) => done({ cancel: true }));
      session.fromPartition('persist:optimizer').webRequest.onBeforeRequest(filter, (details, done) => {
        done({ cancel: new URL(details.url).origin !== origin });
      });
    }, fake.origin);
    await expect(page.getByText('暂无任务')).toBeVisible();

    const projectId = await seedProject(page, 'dress', 'T10c 连衣裙');
    const description = page.getByRole('textbox', { name: '服装描述', exact: true });
    const describe = page.getByRole('button', { name: 'AI 写描述', exact: true });
    const refine = page.getByRole('button', { name: '润色', exact: true });
    const suggestion = page.getByRole('dialog', { name: 'AI 优化建议' });
    const consent = page.getByRole('dialog', { name: '上传服装参考图' });
    await expect(describe).toBeDisabled();
    await expect(refine).toBeDisabled();
    await expect(page.getByTitle('先在全局设置里配置云端服务')).toBeVisible();
    await expect(page.getByRole('button', { name: 'AI 优化', exact: true })).toHaveCount(0);

    let settings = await openOptimizerSettings(page);
    await settings.getByRole('button', { name: '添加配置' }).click();
    await settings.getByRole('button', { name: 'ChatGPT（OpenAI 官方）' }).click();
    await settings.getByLabel('配置名称').fill(PROFILE);
    await settings.getByLabel('接口地址').fill(fake.origin + '/v1');
    const keyInput = settings.getByLabel('API Key', { exact: true });
    await expect(keyInput).toHaveAttribute('type', 'password');
    await keyInput.fill(BEARER);
    await settings.getByLabel('代理', { exact: true }).selectOption('direct');
    const save = settings.getByRole('button', { name: '保存优化配置', exact: true });
    const list = settings.getByRole('button', { name: '获取模型列表', exact: true });
    const check = settings.getByRole('button', { name: '测试', exact: true });
    await expect(list).toBeDisabled();
    await save.click();
    await expect(keyInput).toHaveValue('');
    await expect(keyInput).toHaveAttribute('placeholder', '已设置');
    await list.click();
    await expect(settings.getByRole('option', { name: MODEL, exact: true })).toHaveCount(1);
    await expect(settings.getByRole('option', { name: 'whisper-1', exact: true })).toHaveCount(0);
    await settings.getByLabel('模型', { exact: true }).selectOption(MODEL);
    await save.click();
    await check.click();
    await expect(settings.getByRole('status')).toHaveText(/测试通过 · fixture-vision · \d+ ms/);
    await expect(page.locator('body')).not.toContainText(BEARER);
    await capture(settings, testInfo, 'T10c-settings.png');

    for (const [mode, message, recovery, image] of [
      ['auth', '提示词优化服务拒绝了 API Key。', '重新填写 API Key', 'T10c-auth.png'],
      ['region', '提示词优化服务不支持当前出口所在的国家或地区。', '确认代理出口', 'T10c-region.png'],
    ] as const) {
      fake.setMode(mode);
      await check.click();
      const error = settings.getByRole('alert');
      await expect(error).toContainText(message);
      await expect(error).toContainText(recovery);
      await error.getByText('技术细节').click();
      await expect(error).toContainText('[已脱敏]');
      await expect(page.locator('body')).not.toContainText(BEARER);
      await capture(settings, testInfo, image);
    }
    fake.setMode('success');
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(settings).toBeHidden();
    await expect(describe).toBeEnabled();
    await expect(refine).toBeDisabled();

    const hint = '强调前中钥匙孔和领口花卉蕾丝';
    await description.fill(hint);
    await refine.click();
    await expect(suggestion).toBeVisible();
    await expect(consent).toHaveCount(0);
    await expect(suggestion.getByRole('textbox', { name: '英文描述' })).toHaveValue(DRESS_TEXT);
    await suggestion.getByRole('button', { name: '放弃' }).click();
    await expect(description).toHaveValue(hint);
    const refineRequest = fake.requests.at(-1)!;
    expect(refineRequest.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: '服装品类：连衣裙\n用户原文：\n' + hint }] }]);
    expect(refineRequest.instructions).toContain('原文没提到的细节和分节直接省略');

    const before = fake.requests.length;
    await describe.click();
    await expect(consent).toContainText('向「' + PROFILE + '」上传 3 张服装参考图');
    await expect(consent).toContainText('长边不超过 300 像素');
    await capture(consent, testInfo, 'T10c-consent.png');
    await consent.getByRole('button', { name: '取消' }).click();
    await expect(consent).toBeHidden();
    expect(fake.requests).toHaveLength(before);
    await expect(description).toHaveValue(hint);

    await describe.click();
    await consent.getByRole('button', { name: '同意并继续' }).click();
    await expect(suggestion).toContainText(PROFILE + ' · ' + MODEL);
    const english = suggestion.getByRole('textbox', { name: '英文描述' });
    await expect(english).toHaveValue(DRESS_TEXT);
    expect(await suggestion.getByText('领口与开口：', { exact: false }).textContent()).toBe(DRESS_SUMMARY);
    const lookRequest = fake.requests.at(-1)!;
    expect(lookRequest.instructions).toMatch(/Neckline & openings[\s\S]+Bodice[\s\S]+Skirt[\s\S]+Fabric/);
    expect(lookRequest.input).toEqual(expect.any(Array));
    const parts = (lookRequest.input as { content: InputPart[] }[])[0]!.content;
    expect(parts[0]?.text).toContain(hint);
    const pictures = parts.filter(({ type }) => type === 'input_image');
    expect(pictures).toHaveLength(3);
    for (const { image_url } of pictures) {
      const metadata = await sharp(Buffer.from(image_url!.split(',')[1]!, 'base64')).metadata();
      expect({ width: metadata.width, height: metadata.height, format: metadata.format })
        .toEqual({ width: 300, height: 150, format: 'jpeg' });
    }
    const edited = DRESS_TEXT + '\nTrims: small oval pendant at center front.';
    await english.fill(edited);
    await capture(suggestion, testInfo, 'T10c-suggestion.png');
    await suggestion.getByRole('button', { name: '应用' }).click();
    await expect(suggestion).toBeHidden();
    await expect(description).toHaveValue(edited);
    await expect.poll(() => page.evaluate(async (id) => {
      const { api } = window as unknown as { api: GarmentStudioApi };
      return (await api.generation.preview(id, 'front')).prompt;
    }, projectId)).toContain(edited);
    await description.focus();
    await page.keyboard.press('Control+z');
    await expect(description).toHaveValue(hint);

    settings = await openOptimizerSettings(page);
    await expect(settings.getByText('上传参考图 · 已同意', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: '撤回上传同意' }).click();
    await settings.getByRole('button', { name: '保存优化配置', exact: true }).click();
    await expect(settings.getByRole('status')).toHaveText('优化配置已保存');
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await describe.click();
    await expect(consent).toBeVisible();
    await consent.getByRole('button', { name: '取消' }).click();

    await seedProject(page, 'top+pants', 'T10c 上衣与裤装');
    const upper = page.getByRole('textbox', { name: '服装 A 描述', exact: true });
    const lower = page.getByRole('textbox', { name: '服装 B 描述', exact: true });
    await upper.fill('保持上衣原描述');
    await lower.fill('黑色直筒，后中拉链');
    await expect(page.getByRole('button', { name: 'AI 写描述', exact: true })).toHaveCount(2);
    await page.getByRole('button', { name: '润色', exact: true }).nth(1).click();
    await expect(suggestion.getByRole('textbox', { name: '英文描述' })).toHaveValue(PANTS_TEXT);
    expect(fake.requests.at(-1)?.instructions).toMatch(/Waistband & closures[\s\S]+Legs[\s\S]+Trims[\s\S]+Fabric/);
    await suggestion.getByRole('button', { name: '应用' }).click();
    await expect(lower).toHaveValue(PANTS_TEXT);
    await expect(upper).toHaveValue('保持上衣原描述');

    settings = await openOptimizerSettings(page);
    await expect(keyInput).toHaveAttribute('placeholder', '已设置');
    await settings.getByRole('button', { name: '清除', exact: true }).click();
    await save.click();
    await expect(keyInput).toHaveAttribute('placeholder', '未设置');
    await expect(list).toBeDisabled();
    await expect(check).toBeDisabled();
    await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.getByRole('button', { name: 'AI 写描述', exact: true }).nth(1)).toBeDisabled();
    await expectNoBearer(page);
    expect(fake.requests.every(({ authorized }) => authorized)).toBe(true);
    expect(pageErrors).toEqual([]);
  } finally {
    if (app) await app.close();
    await fake.close();
    const dir = await realpath(root);
    if (dirname(dir) !== parent || !basename(dir).startsWith('t10c-ui-')) throw new Error('非 T10c 临时目录');
    await rm(dir, { recursive: true, force: true });
  }
});
