/**
 * 模拟 ComfyUI（开发与测试用，不需要显卡）
 *
 * 行为尽量贴近真实 ComfyUI 0.45 的 HTTP / WebSocket 接口，差异见同目录 README.md。
 *
 * 用法：
 *   npm run mock:comfy                          默认端口 8190，可用环境变量 MOCK_COMFY_PORT 修改
 *   import { startMockComfy } from './server.mjs' 测试里传 port: 0 在随机端口启动
 *
 * 只依赖 Node 自带模块和 ws。
 */
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

export const DEFAULT_PORT = 8190;

/** 与 client/src/shared/constants.ts 的 DEFAULT_MODEL_CONFIG 保持一致（这里是纯 JS，不引入 TS） */
const MODEL_FILES = {
  unet: 'minimax_h3_image_pruned_w4a8.safetensors',
  clip: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  vae: 'minimax_h3_image_vae_fp16.safetensors',
};

const KNOWN_NODES = [
  'LoadImage',
  'UNETLoader',
  'CLIPLoader',
  'VAELoader',
  'MiniMaxH3ImageConditioning',
  'ConditioningZeroOut',
  'KSampler',
  'VAEDecode',
  'SaveImage',
];

const OUTPUT_NODES = new Set(['SaveImage']);
const LOADER_FIELDS = { UNETLoader: ['unet_name', 'unet'], CLIPLoader: ['clip_name', 'clip'], VAELoader: ['vae_name', 'vae'] };
const FAIL_MODES = ['none', 'node_missing', 'model_missing', 'reject', 'exec_error', 'oom', 'timeout'];
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const MAX_SIGNATURES = 5000;

class HttpError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body ?? { error: message };
  }
}

function isLink(value) {
  return Array.isArray(value) && value.length === 2 && (typeof value[0] === 'string' || typeof value[0] === 'number') && Number.isInteger(value[1]);
}

function sha1(text) {
  return createHash('sha1').update(text).digest('hex');
}

function sendJson(res, status, value) {
  const data = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
  res.end(data);
}

async function readBody(req, limit = 64 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const body = await readBody(req);
  const text = body.toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid JSON body');
  }
}

/** 最小 multipart/form-data 解析：返回 [{ name, filename, data }] */
function parseMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? '');
  if (!match) throw new HttpError(400, 'missing multipart boundary');
  const boundary = Buffer.from(`--${(match[1] ?? match[2]).trim()}`);
  const parts = [];
  let pos = body.indexOf(boundary);
  while (pos !== -1) {
    let cursor = pos + boundary.length;
    if (body[cursor] === 0x2d && body[cursor + 1] === 0x2d) break; // 结束标记 --
    if (body[cursor] === 0x0d && body[cursor + 1] === 0x0a) cursor += 2;
    const next = body.indexOf(boundary, cursor);
    if (next === -1) break;
    let end = next;
    if (body[end - 2] === 0x0d && body[end - 1] === 0x0a) end -= 2;
    const part = body.subarray(cursor, end);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headers = part.subarray(0, headerEnd).toString('utf8');
      const disposition = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] ?? '';
      const name = /\bname="([^"]*)"/i.exec(disposition)?.[1];
      const filename = /\bfilename="([^"]*)"/i.exec(disposition)?.[1];
      parts.push({ name, filename, data: part.subarray(headerEnd + 4) });
    }
    pos = next;
  }
  return parts;
}

/** 拼接路径并保证不跳出 base 目录 */
function safeJoin(base, ...segments) {
  const root = resolve(base);
  const target = resolve(root, ...segments.filter((s) => s !== undefined && s !== null && s !== ''));
  if (target !== root && !target.startsWith(root + sep)) throw new HttpError(400, 'path escapes the base directory');
  return target;
}

function splitImagePath(value) {
  const normalized = String(value).replace(/\\/g, '/').replace(/\s*\[(input|output|temp)\]$/, '');
  const index = normalized.lastIndexOf('/');
  return index === -1 ? { subfolder: '', filename: normalized } : { subfolder: normalized.slice(0, index), filename: normalized.slice(index + 1) };
}

function objectInfoFor(node, config) {
  if (!KNOWN_NODES.includes(node)) return null;
  if (node === 'MiniMaxH3ImageConditioning' && config.fail === 'node_missing') return null;
  const noModels = config.fail === 'model_missing';
  const defs = {
    LoadImage: {
      input: { required: { image: [[], { image_upload: true }] } },
      output: ['IMAGE', 'MASK'],
      category: 'image',
    },
    UNETLoader: {
      input: {
        required: {
          unet_name: [noModels ? [] : [MODEL_FILES.unet]],
          weight_dtype: [['default', 'fp8_e4m3fn', 'fp8_e4m3fn_fast', 'fp8_e5m2']],
        },
      },
      output: ['MODEL'],
      category: 'advanced/loaders',
    },
    CLIPLoader: {
      input: {
        required: { clip_name: [noModels ? [] : [MODEL_FILES.clip]], type: [['stable_diffusion', 'minimax']] },
        optional: { device: [['default', 'cpu']] },
      },
      output: ['CLIP'],
      category: 'advanced/loaders',
    },
    VAELoader: {
      input: { required: { vae_name: [noModels ? [] : [MODEL_FILES.vae]] } },
      output: ['VAE'],
      category: 'loaders',
    },
    MiniMaxH3ImageConditioning: {
      input: {
        required: {
          clip: ['CLIP'],
          prompt: ['STRING', { multiline: true, dynamicPrompts: true }],
          width: ['INT', { default: 0, min: 0, max: 16384, step: 32 }],
          height: ['INT', { default: 0, min: 0, max: 16384, step: 32 }],
        },
        optional: { vae: ['VAE'] },
      },
      output: ['CONDITIONING', 'LATENT'],
      category: 'model/conditioning/minimax',
    },
    ConditioningZeroOut: {
      input: { required: { conditioning: ['CONDITIONING'] } },
      output: ['CONDITIONING'],
      category: 'advanced/conditioning',
    },
    KSampler: {
      input: {
        required: {
          model: ['MODEL'],
          seed: ['INT', { default: 0, min: 0, max: 18446744073709551615 }],
          steps: ['INT', { default: 20, min: 1, max: 10000 }],
          cfg: ['FLOAT', { default: 8, min: 0, max: 100 }],
          sampler_name: [['euler', 'euler_ancestral', 'dpmpp_2m']],
          scheduler: [['simple', 'normal', 'karras']],
          positive: ['CONDITIONING'],
          negative: ['CONDITIONING'],
          latent_image: ['LATENT'],
          denoise: ['FLOAT', { default: 1, min: 0, max: 1 }],
        },
      },
      output: ['LATENT'],
      category: 'sampling',
    },
    VAEDecode: {
      input: { required: { samples: ['LATENT'], vae: ['VAE'] } },
      output: ['IMAGE'],
      category: 'latent',
    },
    SaveImage: {
      input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'ComfyUI' }] } },
      output: [],
      output_node: true,
      category: 'image',
    },
  };
  const def = defs[node];
  return {
    ...def,
    output_node: def.output_node ?? false,
    name: node,
    display_name: node,
    description: '',
    python_module: 'mock',
  };
}

class MockComfy {
  constructor({ dir, durationMs }) {
    this.dirs = { root: dir, input: join(dir, 'input'), output: join(dir, 'output'), temp: join(dir, 'temp') };
    this.config = { fail: 'none', durationMs };
    this.counters = { prompts: 0, uploads: 0, interrupts: 0, frees: 0 };
    this.websocketEnabled = true;
    this.websocketConnections = 0;
    this.historyReads = 0;
    this.number = 0;
    this.pending = [];
    this.running = null;
    this.history = new Map();
    /** 节点签名 → true：模拟 ComfyUI 的执行缓存（输入未变的节点不再执行） */
    this.signatures = new Map();
    /** SaveImage 节点签名 → 输出，完全命中缓存时复用 */
    this.cachedOutputs = new Map();
    this.clients = new Map();
    this.sleepers = new Set();
    this.closed = false;
    this.server = null;
    this.wss = null;
  }

  async start(port) {
    await Promise.all([this.dirs.input, this.dirs.output, this.dirs.temp].map((d) => mkdir(d, { recursive: true })));
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        if (err instanceof HttpError) {
          sendJson(res, err.status, err.body);
        } else {
          console.error('[mock-comfy] 处理请求出错', err);
          if (!res.headersSent) sendJson(res, 500, { error: String(err?.message ?? err) });
          else res.end();
        }
      });
    });
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/ws' || !this.websocketEnabled) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onSocket(ws, url));
    });
    await new Promise((resolveListen, rejectListen) => {
      this.server.once('error', rejectListen);
      this.server.listen(port, '127.0.0.1', () => {
        this.server.off('error', rejectListen);
        resolveListen();
      });
    });
    return this.server.address().port;
  }

  async close() {
    this.closed = true;
    if (this.running) this.running.interrupted = true;
    for (const wake of this.sleepers) wake();
    this.sleepers.clear();
    for (const ws of this.clients.values()) ws.terminate();
    this.clients.clear();
    await new Promise((r) => (this.wss ? this.wss.close(() => r()) : r()));
    await new Promise((r) => {
      if (!this.server) return r();
      this.server.close(() => r());
      this.server.closeAllConnections?.();
    });
  }

  /* ---------------- WebSocket ---------------- */

  onSocket(ws, url) {
    const clientId = url.searchParams.get('clientId') || randomUUID().replace(/-/g, '');
    this.clients.set(clientId, ws);
    this.websocketConnections += 1;
    ws.on('close', () => {
      if (this.clients.get(clientId) === ws) this.clients.delete(clientId);
    });
    ws.send(JSON.stringify({ type: 'status', data: { status: this.statusPayload(), sid: clientId } }));
  }

  statusPayload() {
    return { exec_info: { queue_remaining: this.pending.length + (this.running ? 1 : 0) } };
  }

  broadcastStatus() {
    const message = JSON.stringify({ type: 'status', data: { status: this.statusPayload() } });
    for (const ws of this.clients.values()) if (ws.readyState === 1) ws.send(message);
  }

  sendTo(clientId, type, data) {
    const ws = clientId ? this.clients.get(clientId) : undefined;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, data }));
  }

  /* ---------------- HTTP 路由 ---------------- */

  async handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/system_stats') return sendJson(res, 200, this.systemStats());
    if (method === 'GET' && path === '/object_info') {
      const all = {};
      for (const node of KNOWN_NODES) {
        const info = objectInfoFor(node, this.config);
        if (info) all[node] = info;
      }
      return sendJson(res, 200, all);
    }
    if (method === 'GET' && path.startsWith('/object_info/')) {
      const node = decodeURIComponent(path.slice('/object_info/'.length));
      const info = objectInfoFor(node, this.config);
      return sendJson(res, 200, info ? { [node]: info } : {});
    }
    if (method === 'POST' && path === '/upload/image') return this.upload(req, res);
    if (method === 'POST' && path === '/prompt') return this.submit(req, res);
    if (method === 'GET' && path === '/prompt') return sendJson(res, 200, { exec_info: this.statusPayload().exec_info });
    if (method === 'GET' && path === '/history') return sendJson(res, 200, Object.fromEntries(this.history));
    if (method === 'GET' && path.startsWith('/history/')) {
      const id = decodeURIComponent(path.slice('/history/'.length));
      this.historyReads += 1;
      const entry = this.history.get(id);
      return sendJson(res, 200, entry ? { [id]: entry } : {});
    }
    if (method === 'POST' && path === '/history') {
      const body = await readJson(req);
      if (body.clear) this.history.clear();
      for (const id of body.delete ?? []) this.history.delete(String(id));
      return sendJson(res, 200, {});
    }
    if (method === 'GET' && path === '/view') return this.view(url, res);
    if (method === 'GET' && path === '/queue') {
      const asTuple = (item) => [item.number, item.promptId, item.prompt, item.extra, item.outputs];
      return sendJson(res, 200, {
        queue_running: this.running ? [asTuple(this.running)] : [],
        queue_pending: this.pending.map(asTuple),
      });
    }
    if (method === 'POST' && path === '/queue') {
      const body = await readJson(req);
      if (body.clear) this.pending = [];
      if (Array.isArray(body.delete)) {
        const ids = new Set(body.delete.map(String));
        this.pending = this.pending.filter((item) => !ids.has(item.promptId));
      }
      this.broadcastStatus();
      return sendJson(res, 200, {});
    }
    if (method === 'POST' && path === '/interrupt') {
      const body = await readJson(req);
      this.counters.interrupts += 1;
      if (this.running && (!body.prompt_id || body.prompt_id === this.running.promptId)) {
        this.running.interrupted = true;
        for (const wake of this.sleepers) wake();
      }
      return sendJson(res, 200, {});
    }
    if (method === 'POST' && path === '/free') {
      await readJson(req);
      this.counters.frees += 1;
      return sendJson(res, 200, {});
    }
    if (method === 'GET' && path === '/__mock/state') {
      return sendJson(res, 200, {
        config: this.config,
        counters: this.counters,
        websocketConnections: this.websocketConnections,
        historyReads: this.historyReads,
        running: this.running?.promptId ?? null,
        pending: this.pending.map((item) => item.promptId),
        dir: this.dirs.root,
      });
    }
    if (method === 'POST' && path === '/__mock/config') {
      const body = await readJson(req);
      if (typeof body.websocketEnabled === 'boolean') {
        this.websocketEnabled = body.websocketEnabled;
        if (!this.websocketEnabled) {
          for (const ws of this.clients.values()) ws.terminate();
        }
      }
      if (body.fail !== undefined) {
        if (!FAIL_MODES.includes(body.fail)) throw new HttpError(400, `unknown fail mode: ${body.fail}`);
        this.config.fail = body.fail;
      }
      if (body.durationMs !== undefined) {
        const value = Number(body.durationMs);
        if (!Number.isFinite(value) || value < 0) throw new HttpError(400, 'durationMs must be a non-negative number');
        this.config.durationMs = value;
      }
      return sendJson(res, 200, { config: this.config });
    }
    throw new HttpError(404, `not found: ${method} ${path}`);
  }

  systemStats() {
    return {
      system: {
        os: 'nt',
        ram_total: 68478398464,
        ram_free: 40000000000,
        comfyui_version: '0.45.0-mock',
        python_version: '3.12.12 (mock)',
        pytorch_version: 'mock',
        embedded_python: false,
        argv: ['main.py', '--port', String(this.server?.address()?.port ?? DEFAULT_PORT)],
      },
      devices: [
        {
          name: 'cuda:0 Mock GPU : cudaMallocAsync',
          type: 'cuda',
          index: 0,
          vram_total: 12878610432,
          vram_free: 9663676416,
          torch_vram_total: 0,
          torch_vram_free: 0,
        },
      ],
    };
  }

  async upload(req, res) {
    const parts = parseMultipart(await readBody(req), req.headers['content-type']);
    const field = (name) => parts.find((p) => p.name === name && p.filename === undefined)?.data.toString('utf8');
    const image = parts.find((p) => p.name === 'image' && p.filename !== undefined);
    if (!image) throw new HttpError(400, 'missing image field');
    const type = field('type') || 'input';
    if (!['input', 'temp'].includes(type)) throw new HttpError(400, `unsupported upload type: ${type}`);
    const subfolder = (field('subfolder') || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const overwrite = field('overwrite') === 'true' || field('overwrite') === '1';
    const dir = safeJoin(type === 'temp' ? this.dirs.temp : this.dirs.input, subfolder);
    await mkdir(dir, { recursive: true });
    let filename = basename(image.filename.replace(/\\/g, '/')) || 'image.png';
    if (!overwrite) {
      const ext = extname(filename);
      const stem = filename.slice(0, filename.length - ext.length);
      for (let i = 1; await stat(join(dir, filename)).then(() => true, () => false); i += 1) {
        filename = `${stem} (${i})${ext}`;
      }
    }
    await writeFile(join(dir, filename), image.data);
    this.counters.uploads += 1;
    return sendJson(res, 200, { name: filename, subfolder, type });
  }

  async view(url, res) {
    const filename = url.searchParams.get('filename');
    if (!filename) throw new HttpError(400, 'missing filename');
    const type = url.searchParams.get('type') || 'output';
    const base = { input: this.dirs.input, output: this.dirs.output, temp: this.dirs.temp }[type];
    if (!base) throw new HttpError(400, `unsupported type: ${type}`);
    const file = safeJoin(base, url.searchParams.get('subfolder') || '', filename);
    const data = await readFile(file).catch(() => {
      throw new HttpError(404, 'file not found');
    });
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': data.length,
    });
    res.end(data);
  }

  /* ---------------- 提交与校验 ---------------- */

  async submit(req, res) {
    const body = await readJson(req);
    const prompt = body.prompt;
    const outputs = await this.validate(prompt);
    const item = {
      promptId: typeof body.prompt_id === 'string' && body.prompt_id ? body.prompt_id : randomUUID(),
      number: this.number++,
      prompt,
      clientId: typeof body.client_id === 'string' ? body.client_id : null,
      extra: { ...(body.extra_data ?? {}), client_id: body.client_id ?? null },
      outputs,
      interrupted: false,
    };
    this.counters.prompts += 1;
    this.pending.push(item);
    this.broadcastStatus();
    queueMicrotask(() => this.schedule());
    return sendJson(res, 200, { prompt_id: item.promptId, number: item.number, node_errors: {} });
  }

  async validate(prompt) {
    if (!prompt || typeof prompt !== 'object' || Array.isArray(prompt)) {
      throw new HttpError(400, 'invalid prompt', {
        error: { type: 'invalid_prompt', message: 'Cannot execute because the prompt is not a valid object.', details: '', extra_info: {} },
        node_errors: {},
      });
    }
    const nodeErrors = {};
    const addError = (id, classType, type, message, details) => {
      nodeErrors[id] ??= { errors: [], dependent_outputs: [], class_type: classType };
      nodeErrors[id].errors.push({ type, message, details, extra_info: {} });
    };
    for (const [id, node] of Object.entries(prompt)) {
      if (!node || typeof node.class_type !== 'string') {
        throw new HttpError(400, 'missing class_type', {
          error: { type: 'invalid_prompt', message: `Cannot execute because a node is missing the class_type property.: Node ID '#${id}'`, details: '', extra_info: {} },
          node_errors: {},
        });
      }
      if (!objectInfoFor(node.class_type, this.config)) {
        throw new HttpError(400, 'missing node type', {
          error: {
            type: 'missing_node_type',
            message: `Node '${node.class_type}' not found. The custom node may not be installed.`,
            details: `Node ID '#${id}'`,
            extra_info: { node_id: id, class_type: node.class_type, node_title: node.class_type },
          },
          node_errors: {},
        });
      }
      const inputs = node.inputs ?? {};
      if (node.class_type === 'LoadImage') {
        const { subfolder, filename } = splitImagePath(inputs.image ?? '');
        const exists = filename
          ? await stat(safeJoin(this.dirs.input, subfolder, filename)).then((s) => s.isFile(), () => false)
          : false;
        if (!exists) addError(id, node.class_type, 'custom_validation_failed', 'Custom validation failed for node', `image - Invalid image file: ${inputs.image}`);
      }
      const loader = LOADER_FIELDS[node.class_type];
      if (loader) {
        const [field, key] = loader;
        const allowed = this.config.fail === 'model_missing' ? [] : [MODEL_FILES[key]];
        if (!allowed.includes(inputs[field])) {
          addError(id, node.class_type, 'value_not_in_list', 'Value not in list', `${field}: '${inputs[field]}' not in ${JSON.stringify(allowed)}`);
        }
      }
    }
    if (this.config.fail === 'reject') {
      const target = Object.keys(prompt).find((id) => prompt[id].class_type === 'MiniMaxH3ImageConditioning') ?? Object.keys(prompt)[0];
      addError(target, prompt[target]?.class_type ?? 'unknown', 'mock_reject', '模拟拒绝（/__mock/config fail=reject）', '');
    }
    const outputs = Object.keys(prompt).filter((id) => OUTPUT_NODES.has(prompt[id].class_type));
    if (outputs.length === 0) {
      throw new HttpError(400, 'no outputs', {
        error: { type: 'prompt_no_outputs', message: 'Prompt has no outputs', details: '', extra_info: {} },
        node_errors: {},
      });
    }
    if (Object.keys(nodeErrors).length > 0) {
      for (const entry of Object.values(nodeErrors)) entry.dependent_outputs = outputs;
      throw new HttpError(400, 'validation failed', {
        error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '', extra_info: {} },
        node_errors: nodeErrors,
      });
    }
    return outputs;
  }

  /* ---------------- 执行 ---------------- */

  schedule() {
    if (this.closed || this.running || this.pending.length === 0) return;
    const item = this.pending.shift();
    this.running = item;
    this.broadcastStatus();
    this.execute(item)
      .catch((err) => console.error('[mock-comfy] 执行出错', err))
      .finally(() => {
        if (this.running === item) this.running = null;
        this.broadcastStatus();
        this.schedule();
      });
  }

  sleep(ms) {
    return new Promise((resolveSleep) => {
      if (this.closed) return resolveSleep();
      const wake = () => {
        clearTimeout(timer);
        this.sleepers.delete(wake);
        resolveSleep();
      };
      const timer = setTimeout(wake, ms);
      this.sleepers.add(wake);
    });
  }

  /** 拓扑序：先执行被依赖的节点 */
  order(prompt) {
    const result = [];
    const seen = new Set();
    const visit = (id) => {
      if (seen.has(id) || !prompt[id]) return;
      seen.add(id);
      for (const value of Object.values(prompt[id].inputs ?? {})) if (isLink(value)) visit(String(value[0]));
      result.push(id);
    };
    for (const id of Object.keys(prompt).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))) visit(id);
    return result;
  }

  /** 节点签名：类型 + 输入（连线换成上游签名）；LoadImage 额外带文件内容哈希，与真实 ComfyUI 的 IS_CHANGED 一致 */
  async signaturesOf(prompt) {
    const fileHashes = new Map();
    for (const [id, node] of Object.entries(prompt)) {
      if (node.class_type !== 'LoadImage') continue;
      const { subfolder, filename } = splitImagePath(node.inputs?.image ?? '');
      const data = await readFile(safeJoin(this.dirs.input, subfolder, filename)).catch(() => Buffer.alloc(0));
      fileHashes.set(id, createHash('sha1').update(data).digest('hex'));
    }
    const memo = new Map();
    const sig = (id) => {
      if (memo.has(id)) return memo.get(id);
      memo.set(id, 'cycle');
      const node = prompt[id];
      const inputs = Object.entries(node.inputs ?? {})
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => [key, isLink(value) ? ['link', sig(String(value[0])), value[1]] : value]);
      const value = sha1(JSON.stringify([node.class_type, inputs, fileHashes.get(id) ?? null]));
      memo.set(id, value);
      return value;
    };
    for (const id of Object.keys(prompt)) sig(id);
    return memo;
  }

  remember(signatures, ids) {
    for (const id of ids) {
      const value = signatures.get(id);
      if (!value) continue;
      this.signatures.delete(value);
      this.signatures.set(value, true);
    }
    while (this.signatures.size > MAX_SIGNATURES) this.signatures.delete(this.signatures.keys().next().value);
  }

  /** Picture 1：MiniMaxH3ImageConditioning 的 images.image_1 指向的 LoadImage；找不到时用编号最小的 LoadImage */
  sourceImage(prompt) {
    const conditioning = Object.values(prompt).find((node) => node.class_type === 'MiniMaxH3ImageConditioning');
    let loadId = null;
    const link = conditioning?.inputs?.['images.image_1'];
    if (isLink(link) && prompt[String(link[0])]?.class_type === 'LoadImage') loadId = String(link[0]);
    if (!loadId) {
      loadId = Object.keys(prompt)
        .filter((id) => prompt[id].class_type === 'LoadImage')
        .sort((a, b) => Number(a) - Number(b))[0] ?? null;
    }
    if (!loadId) throw new Error('工作流里没有 LoadImage 节点，无法生成模拟输出');
    const { subfolder, filename } = splitImagePath(prompt[loadId].inputs.image);
    return safeJoin(this.dirs.input, subfolder, filename);
  }

  async saveOutput(prompt, nodeId) {
    const source = this.sourceImage(prompt);
    const prefix = String(prompt[nodeId].inputs?.filename_prefix ?? 'ComfyUI').replace(/\\/g, '/');
    const slash = prefix.lastIndexOf('/');
    const subfolder = slash === -1 ? '' : prefix.slice(0, slash);
    const base = (slash === -1 ? prefix : prefix.slice(slash + 1)) || 'ComfyUI';
    const dir = safeJoin(this.dirs.output, subfolder);
    await mkdir(dir, { recursive: true });
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`^${escaped}_(\\d{5})_\\.`, 'i');
    let counter = 0;
    for (const name of await readdir(dir)) {
      const match = pattern.exec(name);
      if (match) counter = Math.max(counter, Number(match[1]));
    }
    // 输出是 Picture 1 的原样副本，扩展名跟随原图（真实 ComfyUI 一律输出 PNG）
    const ext = extname(source).toLowerCase() || '.png';
    const filename = `${base}_${String(counter + 1).padStart(5, '0')}_${ext}`;
    await copyFile(source, join(dir, filename));
    return [{ filename, subfolder, type: 'output' }];
  }

  async execute(item) {
    const { prompt, promptId } = item;
    const messages = [];
    const executed = [];
    const record = (type, data, { send = true } = {}) => {
      messages.push([type, data]);
      if (send) this.sendTo(item.clientId, type, data);
    };

    record('execution_start', { prompt_id: promptId, timestamp: Date.now() });
    const signatures = await this.signaturesOf(prompt);
    const order = this.order(prompt);
    const cached = order.filter((id) => this.signatures.has(signatures.get(id)));
    record('execution_cached', { nodes: cached, prompt_id: promptId, timestamp: Date.now() });

    const finish = (statusStr, completed, outputs) => {
      this.history.set(promptId, {
        prompt: [item.number, promptId, prompt, item.extra, item.outputs],
        outputs,
        status: { status_str: statusStr, completed, messages },
        meta: Object.fromEntries(
          Object.keys(outputs).map((id) => [id, { node_id: id, display_node: id, parent_node: null, real_node_id: id }]),
        ),
      });
    };
    const interrupted = (nodeId) => {
      record('execution_interrupted', {
        prompt_id: promptId,
        node_id: nodeId,
        node_type: prompt[nodeId]?.class_type ?? null,
        executed: [...executed],
        timestamp: Date.now(),
      });
      this.remember(signatures, [...cached, ...executed]);
      finish('error', false, {});
    };

    const outputs = {};
    // 完全命中缓存（与之前某次提交一模一样）：直接复用输出
    if (cached.length === order.length) {
      for (const id of item.outputs) {
        const reused = this.cachedOutputs.get(signatures.get(id));
        if (reused) outputs[id] = reused;
      }
    }

    const total = this.config.durationMs;
    for (const nodeId of order) {
      if (cached.includes(nodeId)) continue;
      if (item.interrupted || this.closed) return interrupted(nodeId);
      const node = prompt[nodeId];
      this.sendTo(item.clientId, 'executing', { node: nodeId, display_node: nodeId, prompt_id: promptId });
      if (node.class_type === 'MiniMaxH3ImageConditioning') {
        await this.sleep(total * 0.3);
      } else if (node.class_type === 'KSampler') {
        const steps = Math.max(1, Number(node.inputs?.steps) || 1);
        for (let value = 1; value <= steps; value += 1) {
          if (this.config.fail === 'exec_error' || this.config.fail === 'oom') {
            const oom = this.config.fail === 'oom';
            record('execution_error', {
              prompt_id: promptId,
              node_id: nodeId,
              node_type: node.class_type,
              executed: [...executed],
              exception_message: oom
                ? 'Allocation on device 0 would exceed allowed memory. (out of memory)\nCurrently allocated     : 11.21 GiB\nRequested               : 1.50 GiB'
                : '模拟执行错误（/__mock/config fail=exec_error）',
              exception_type: oom ? 'torch.OutOfMemoryError' : 'RuntimeError',
              traceback: ['  File "mock", line 1, in <module>\n'],
              current_inputs: {},
              current_outputs: {},
              timestamp: Date.now(),
            });
            this.remember(signatures, [...cached, ...executed]);
            return finish('error', false, {});
          }
          if (this.config.fail === 'timeout') {
            while (!item.interrupted && !this.closed) await this.sleep(1000);
            return interrupted(nodeId);
          }
          await this.sleep((total * 0.6) / steps);
          if (item.interrupted || this.closed) return interrupted(nodeId);
          this.sendTo(item.clientId, 'progress', { value, max: steps, prompt_id: promptId, node: nodeId });
        }
      } else if (node.class_type === 'SaveImage') {
        const images = await this.saveOutput(prompt, nodeId);
        outputs[nodeId] = { images };
        this.cachedOutputs.set(signatures.get(nodeId), outputs[nodeId]);
        this.sendTo(item.clientId, 'executed', { node: nodeId, display_node: nodeId, output: { images }, prompt_id: promptId });
      } else {
        await this.sleep((total * 0.1) / Math.max(1, order.length));
      }
      executed.push(nodeId);
    }
    this.sendTo(item.clientId, 'executing', { node: null, display_node: null, prompt_id: promptId });
    record('execution_success', { prompt_id: promptId, timestamp: Date.now() });
    this.remember(signatures, order);
    finish('success', true, outputs);
  }
}

/**
 * 启动模拟 ComfyUI。
 * @param {{ port?: number, dir?: string, durationMs?: number }} [options]
 *   port 传 0 表示随机端口；dir 为文件目录（含 input/ output/ temp/）；durationMs 为每次生成的模拟耗时
 */
export async function startMockComfy(options = {}) {
  const dir = options.dir ?? join(tmpdir(), 'garment-studio-mock-comfy');
  const mock = new MockComfy({ dir, durationMs: options.durationMs ?? 1500 });
  const port = await mock.start(options.port ?? DEFAULT_PORT);
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    dir,
    close: () => mock.close(),
  };
}

const entry = process.argv[1] ? resolve(process.argv[1]) : '';
const self = fileURLToPath(import.meta.url);
const isMain = process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;

if (isMain) {
  const port = Number(process.env.MOCK_COMFY_PORT ?? DEFAULT_PORT);
  startMockComfy({ port })
    .then((mock) => {
      console.log(`[mock-comfy] 已启动：${mock.url}（文件目录 ${mock.dir}）`);
      const stop = () => mock.close().then(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((err) => {
      console.error(`[mock-comfy] 启动失败：${err?.message ?? err}`);
      process.exit(1);
    });
}
