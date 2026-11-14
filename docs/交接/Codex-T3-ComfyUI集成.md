# 交接给 Codex：T3 ComfyUI 集成（主进程部分）

> 交接日期：2026-11-14。`main` 当前为 `e8e8bfa`（T0 工程骨架已合并）。
> **两种开工方式，二选一**：
> - 推荐：由做完 P0-2 的同一个 Codex 会话接着做，技术验证的结论（尺寸、缓存、提示词长度上限）可以直接用上；
> - 如果你有空闲的第三个 Codex 会话：现在就可以开工，先用模拟 ComfyUI 完成全部开发和测试，「真实显卡验证」一节等 P0-2 释放 GPU 锁后再做。
>
> 本次只做主进程。界面部分（`features/connection/`：显存确认框、设置里的连接区）要等 T1 合并后另行交接。
> 详细要求以 `docs/任务书/T3-ComfyUI集成.md` 为准；本文给出开工步骤、T0 之后的实际代码入口和边界。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T3（ComfyUI 集成，主进程部分）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Codex-T3-ComfyUI集成.md、docs/任务书/T3-ComfyUI集成.md、docs/02-总体方案.md、docs/03-数据契约.md、docs/04-协作规范.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。若 spike/report.md 已存在（P0-2 的结论），也要读。
按交接文档第 3 节建立工作树 ..\imagerunning-wt\T3（分支 task/T3-comfy）。
只改 client/src/main/comfy/**、client/src/main/generation/**、client/workflows/**、client/mock-comfy/**；测试放 client/tests/unit/T3-*、client/tests/e2e/T3-*。本次不做界面。
开发和自动化测试一律用模拟 ComfyUI。只有「真实显卡验证」一节需要真实 ComfyUI，开跑前按协作规范第 4 节拿 GPU 锁；任何进程都不要自己关，先问我。
完成后按模板写 docs/报告/T3.md，证据放 evidence/T3/，提交到你的分支，然后告诉我「T3 主进程部分已完成」。
```

## 1. 目标

把「生成」做实。具体包括：ComfyUI 客户端（HTTP + WebSocket）、三项连接检查、ComfyUI 进程的启动/停止/日志、启动时的显存占用检查与经确认后的释放（决策 D7）、参考分配、工作流构建、分项哈希、全局串行的作业队列（进度、取消、超时、错误映射、重启后恢复）、结果入库。

## 2. T0 之后的代码现状（任务书写于 T0 之前，以这里为准）

| 位置 | 现状 | 你要做的 |
|---|---|---|
| `client/src/main/comfy/index.ts` | 导出 `check`、`start`、`stop`、`logTail`、`gpuScan`、`gpuRelease`，目前都返回 `NOT_IMPLEMENTED`；`gpuRelease` 会先检查 `confirmed === true` | 实现这些函数，**导出名和签名不变**（`backend.ts` 按名字转发）。确认检查必须保留 |
| `client/src/main/generation/index.ts` | 导出 `readiness`、`preview`、`enqueue`、`cancel`、`queue`，目前都返回 `NOT_IMPLEMENTED` | 实现。内部模块自行拆分 |
| `client/mock-comfy/server.mjs` | 模拟 ComfyUI 已完成：真实格式的 HTTP 与 WebSocket、7 种故障模式（`POST /__mock/config`）、按节点签名缓存（只改种子时节点 4 被缓存）、`GET /__mock/state` 计数；说明见同目录 README | 从现在起归你维护，可以扩展。T0 的 11 项测试（`tests/unit/T0-mock-comfy.test.ts`）必须继续通过，不要改那个文件 |
| `client/src/main/store/` | 真实模式的文件存储由 T2 实现（正在并行开发）；`MemoryProjectStore` 已完整可用 | 开发和测试中用 `setStore(new MemoryProjectStore(...))`。用到的接口：`get`、`mutate`、`saveGeneratedAsset`、`assetPath` |
| 就绪检查 | T2 正在写 `store/readiness.ts`（基于槽位的阻塞和提醒） | 你负责的 `MANY_REFS`、`STALE_RESULT` 先写成纯函数并测试；T2 合并后 `git rebase main`，再在 `generation.readiness` 里把两部分组合起来 |
| `client/src/main/prompt/compile.ts` | `compilePrompt` 桩（按顺序拼接文字），真实实现由 T6 负责 | 照常调用；黄金测试需要试跑原文提示词时，在测试里直接构造 `JobSpec`，或者把提示词放进 `perAngle` |
| `client/src/main/settings/` | `getSettings()`：`comfy.url`、`installDir`、`pythonExe`、`mainPy`、`args`、`autoStart`、`jobTimeoutSec`、`model`；`gpu.watchPorts`、`checkOnStartup`。合并设置时已剔除 `--auto-launch` | 照用。环境变量取常量 `COMFY_DEFAULTS.env`（设置里没有这个字段）。启动进程前**再检查一次**参数里没有 `--auto-launch` |
| `client/src/main/demo/` | 演示模式覆盖了 generation、comfy、gpu 的行为 | 不要改（总控负责） |
| `client/src/main/ipc/events.ts` | `broadcast()` | 推送 `queue:changed`、`job:progress`、`comfy:status`、`gpu:occupied` |
| `client/tests/fixtures/trial/` | `dress-front.json`、`dress-side.json`、`dress-back-review.json` 等试跑工作流 | 黄金测试的标准答案 |

## 3. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T3 -b task/T3-comfy main
cd ..\imagerunning-wt\T3\client
npm install
npm run setup:electron      # 慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm test                    # 基线：2 个文件、28 项通过
npm run mock:comfy          # 另开终端：模拟 ComfyUI 在 http://127.0.0.1:8190
```

工作树里没有 `tools/`。需要真实 ComfyUI 安装目录时，设置环境变量 `$env:STUDIO_COMFY_DIR = "D:\yunying_project\aicg学习\imagerunning\tools\MiniMax-H3-Image"`。

## 4. 要做的事（摘要，细节见任务书）

1. **客户端** `comfy/client.ts`：
   - 实现 `systemStats`、`objectInfo`、`uploadImage`、`submitPrompt`、`history`、`view`、`queue`、`deleteFromQueue`、`interrupt`、`free`。
   - 上传子目录用 `garment-studio/<任务 id>`，文件名为 ASCII 的 `<sha256>.<扩展名>`（镜像图为 `<sha256>-m.png`）。
   - WebSocket 断线自动重连，连不上时改为每秒轮询 `/history`。
   - 所有失败都映射到契约里的错误码。
2. **连接检查**：三项检查（服务可达、节点齐全、权重齐全），全部来自真实请求。权重缺失时提示检查 `shared-models.yaml`（文本编码器在兄弟目录）。结果广播 `comfy:status`。
3. **进程管理**：
   - 启动前先探测端口，已有服务就直接使用（`managedByApp: false`）；
   - 用 `spawn(pythonExe, ['-s', mainPy, ...args], { cwd: installDir, env, windowsHide: true })` 启动；
   - 日志写到 `<数据目录>/logs/comfy-YYYYMMDD.log`；
   - 最多等 120 秒，超时返回 `COMFY_START_FAILED`，并附最后 50 行日志；
   - `stop` 只停本软件启动的进程（`taskkill /PID <pid> /T /F`）。
4. **显存占用（D7）**：
   - 探测 `watchPorts` 上的 ComfyUI；
   - 用 `nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader,nounits` 列出计算进程（显存一栏是 `[N/A]` 时记为 null）；
   - 通过端口反查进程号；
   - `free` 模式调用对方的 `POST /free`，`close` 模式结束进程树；
   - **永不自动关闭**。命令输出的解析写成纯函数，用样例文本测试。
5. **参考分配与构建**：
   - 参考分配按 `docs/02-总体方案.md` 的「参考分配默认规则 v1」，再应用 `refOverrides`；
   - 工作流模板放在 `client/workflows/fitting.h3@1.json`，格式自定并写说明；LoadImage 从 21 号起编号；`SaveImage` 前缀为 `garment-studio/<任务 id>/<作业 id>_c<k>`；
   - 分项哈希（refs / prompt / settings，都不含种子）；
   - `generation.preview` 只返回完整的 `JobSpec`，不提交；
   - **黄金测试**：构建器的输出与 `dress-front.json`、`dress-side.json`、`dress-back-review.json` 等价（文件名和前缀按规则替换后比较）。
6. **作业队列**：
   - 全局串行，作业通过 `store.mutate` 写进 `project.jobs`；
   - 每个候选单独提交、单独计时；
   - 进度推送 `job:progress`，阶段为 upload / queued / encode / sample / decode / fetch；
   - 处理部分成功、取消、超时；OOM 用错误信息里的 `out of memory` 识别；
   - 重启后恢复：用已记录的 prompt id 到 `/history` 找回结果，找不到就标为失败；
   - 新结果到达时，选中第一张新结果，该角度状态改为待审核。

## 5. 测试与验收

- **单元测试**：参考分配（单件、双件、文字替代、辅助参考、特写、镜像、排除和加入）；哈希稳定性；错误映射；显存扫描结果的解析。
- **集成测试**（模拟 ComfyUI，测试里在随机端口启动 `startMockComfy`）：成功、多候选（检查第二个候选时节点 4 被缓存）、取消、超时、拒绝、执行报错、OOM、WebSocket 断线后改为轮询。
- **真实显卡验证**（持 GPU 锁，等 P0-2 释放后进行）：
  1. 用试跑的连衣裙素材，直接调用构建器和队列（不经界面）跑正面、侧面、背面，记录耗时；
  2. 候选数设为 3，记录第 2、3 张的耗时；
  3. 故障演练：停掉服务、写错节点名或模型文件名、把超时设为 5 秒；
  4. D7：在用户在场、同意的前提下，验证能发现 8188 端口的视频版 ComfyUI，并且「只释放显存」生效。

  如果 P0-2 已有结论（例如推荐的输出尺寸、S10 测出的提示词长度上限），按结论设置默认值，并在报告里说明。
- 完成标准：`npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退。

## 6. 边界

| 可以 | 不可以 |
|---|---|
| 改 `main/comfy/**`、`main/generation/**`、`client/workflows/**`、`client/mock-comfy/**` | 改 `client/src/shared/**`（走契约变更请求）、`main/index.ts`、`ipc/**`、`demo/**`、`store/**`、`settings/**` |
| 新增 `client/tests/unit/T3-*`、`client/tests/e2e/T3-*` | 修改 `tests/unit/T0-*` |
| 启动和停止**本软件或你自己**启动的 ComfyUI | 关闭用户的 ComfyUI、8188 视频版或其他进程（先问用户） |
| 新增依赖（需在报告里说明） | 改动 `tools/` 下的任何东西；静默降级 |

## 7. 交付与回报

- `docs/报告/T3.md`：按协作规范模板写。写清工作流模板格式、参考分配的实现位置、与 T2 就绪检查的组合方式，以及 P0-2 结论带来的默认值调整。
- `evidence/T3/`：真实生成的 3 张图、耗时表、故障演练的日志或截图、连接检查结果。
- 完成后对用户说：「T3 主进程部分已完成，报告在 docs/报告/T3.md，分支 task/T3-comfy，GPU 锁已释放。」
