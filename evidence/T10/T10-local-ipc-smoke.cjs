// From client: npm run build, then node ../evidence/T10/T10-local-ipc-smoke.cjs.
// The app and its synthetic credentials are disposable. HTTP is confined to loopback.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { cp, mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const { basename, dirname, join } = require('node:path');

const clientDir = process.cwd();
const testResults = join(clientDir, 'test-results');
const tempPrefix = 'garment-studio-t10-ipc-';
const fromClient = createRequire(join(clientDir, 'package.json'));
const { _electron: electron } = fromClient('@playwright/test');
const sharp = fromClient('sharp');
const bearer = 't10-ipc-local-fixture-only';
const modelId = 't10-vision-fixture';
const description = { description_en: 'A square-neck dress.', summary_zh: '方领连衣裙。' };
const requests = [];
let mode = 'success';

function sendJson(response, body) {
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  // Startup ComfyUI probes also go to this fake server.
  if (!['/v1/models', '/v1/responses', '/redirect-target'].includes(request.url)) {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : {};
  requests.push({ path: request.url, authenticated: request.headers.authorization === 'Bearer ' + bearer, body });
  if (request.url === '/v1/models') {
    sendJson(response, { data: [{ id: modelId }] });
  } else if (request.url !== '/v1/responses') {
    response.writeHead(404).end();
  } else if (mode === 'redirect') {
    response.writeHead(307, { Location: '/redirect-target' }).end();
  } else if (mode === 'timeout') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('{');
  } else if (typeof body.input === 'string') {
    sendJson(response, { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
  } else {
    sendJson(response, {
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(description) }] }],
    });
  }
});

async function main() {
  // Copy the app under client so it resolves its local dependencies without a junction.
  await mkdir(testResults, { recursive: true });
  const tempRoot = await realpath(testResults);
  const root = await mkdtemp(join(tempRoot, tempPrefix));
  let app;
  try {
    await cp(join(clientDir, 'out'), join(root, 'out'), { recursive: true });
    await cp(join(clientDir, 'resources'), join(root, 'resources'), { recursive: true });
    await cp(join(clientDir, 'package.json'), join(root, 'package.json'));

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;

    const userData = join(root, '.dev-userdata');
    await mkdir(userData);
    await writeFile(join(userData, 'config.json'), JSON.stringify({
      comfy: { url: origin, autoStart: false },
      gpu: { checkOnStartup: false },
    }));
    const env = { STUDIO_DATA_DIR: join(root, 'projects') };
    for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    app = await electron.launch({
      executablePath: fromClient('electron'),
      args: ['--disable-background-networking', '--disable-component-update', '--no-first-run', root],
      env,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.api);
    await app.evaluate(({ session }, allowedOrigin) => {
      const filter = { urls: ['http://*/*', 'https://*/*'] };
      session.defaultSession.webRequest.onBeforeRequest(filter, (_details, callback) => callback({ cancel: true }));
      session.fromPartition('persist:optimizer').webRequest.onBeforeRequest(filter, (details, callback) => {
        callback({ cancel: new URL(details.url).origin !== allowedOrigin });
      });
    }, origin);

    const png = await sharp({
      create: { width: 700, height: 350, channels: 3, background: '#654358' },
    }).png().toBuffer();
    const setup = await page.evaluate(async ({ origin, modelId, bearer, png }) => {
      const { api } = window;
      const profile = {
        id: 't10-local-ipc', name: 'T10 本地假服务', kind: 'openai',
        baseUrl: origin + '/v1', model: '', hasKey: false, uploadConsented: false,
      };
      const proxy = { mode: 'direct', url: '' };
      await api.settings.update({ optimizer: {
        profiles: [profile], activeProfileId: profile.id, proxy, maxImageEdge: 300, timeoutSec: 1,
      } });
      await api.settings.setOptimizerKey(profile.id, bearer);
      const models = await api.optimizer.listModels(profile.id);
      profile.model = modelId;
      await api.settings.update({ optimizer: { profiles: [profile] } });
      const connection = await api.optimizer.test();
      const project = await api.projects.create({ name: 'T10 本地 IPC 合成任务', outfitType: 'dress' });
      const imported = await api.assets.importBytes(project.id, new Uint8Array(png), 't10-synthetic.png');
      await api.edit.apply(project.id, {
        type: 'assignSlot', target: { type: 'garment', garmentId: 'g1' },
        angle: 'front', assetId: imported.assets[0].id,
      });
      let consent;
      try {
        await api.optimizer.describeGarment(project.id, 'g1', '');
        consent = 'unexpected success';
      } catch (error) {
        consent = error.appError?.code;
      }
      const refine = await api.optimizer.refineText(project.id, 'g1', '方领');
      profile.uploadConsented = true;
      await api.settings.update({ optimizer: { profiles: [profile] } });
      const describe = await api.optimizer.describeGarment(project.id, 'g1', '方领');
      return { models, connection, consent, refine, describe, projectId: project.id, demo: (await api.app.info()).demo };
    }, { origin, modelId, bearer, png: [...png] });

    assert.equal(setup.demo, false);
    assert.deepEqual(setup.models, [modelId]);
    assert.equal(setup.connection.ok, true);
    assert.equal(setup.consent, 'OPTIMIZER_NOT_CONSENTED');
    for (const result of [setup.refine, setup.describe]) {
      assert.equal(result.text, description.description_en);
      assert.equal(result.summaryZh, description.summary_zh);
      assert.equal(result.profileId, 't10-local-ipc');
    }
    assert.deepEqual(requests.map(({ path }) => path), ['/v1/models', '/v1/responses', '/v1/responses', '/v1/responses']);
    assert.ok(requests.every(({ authenticated }) => authenticated));
    const image = requests[3].body.input[0].content.find(({ type }) => type === 'input_image');
    assert.ok(image.image_url.startsWith('data:image/jpeg;base64,'));
    const jpeg = await sharp(Buffer.from(image.image_url.split(',')[1], 'base64')).metadata();
    assert.equal(jpeg.width, 300);
    assert.equal(jpeg.height, 150);
    console.log('PASS Electron real-mode IPC: models, test, consent gate, text refinement, one 300x150 JPEG');

    mode = 'redirect';
    const redirectCode = await page.evaluate(async (id) => {
      try {
        await window.api.optimizer.describeGarment(id, 'g1', '');
        return 'unexpected success';
      } catch (error) {
        return error.appError?.code;
      }
    }, setup.projectId);
    assert.equal(redirectCode, 'OPTIMIZER_NETWORK');
    assert.equal(requests.length, 5);
    assert.equal(requests[4].path, '/v1/responses');
    console.log('PASS Electron session.fetch: redirect target received no request');

    mode = 'timeout';
    const timeoutCode = await page.evaluate(async () => {
      try {
        await window.api.optimizer.test();
        return 'unexpected success';
      } catch (error) {
        return error.appError?.code;
      }
    });
    assert.equal(timeoutCode, 'OPTIMIZER_TIMEOUT');
    assert.equal(requests.length, 6);
    console.log('PASS Electron session.fetch: stalled response body timed out');

    await page.reload();
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '全局设置' });
    await settings.getByText('提示词优化', { exact: true }).click();
    for (const name of ['添加配置', '获取模型列表', '测试']) {
      assert.equal(await settings.getByRole('button', { name, exact: true }).isDisabled(), true);
    }
    assert.equal(await settings.getByPlaceholder('已设置', { exact: true }).isDisabled(), true);
    await settings.getByRole('button', { name: '测试', exact: true }).scrollIntoViewIfNeeded();
    const screenshotDir = process.env.UPDATE_EVIDENCE === '1' ? __dirname : testResults;
    await settings.screenshot({ path: join(screenshotDir, 'T10-real-mode-settings.png') });
    console.log('CONFIRMED Real-mode settings controls are disabled on the current base');
  } finally {
    if (app) await app.close();
    server.closeAllConnections();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    const file = await realpath(root);
    if (dirname(file) !== tempRoot || !basename(file).startsWith(tempPrefix)) {
      throw new Error('Unexpected temporary app path');
    }
    await rm(file, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('T10 IPC smoke failed:', error.message);
  process.exitCode = 1;
});
