# T3 ComfyUI 集成

| 项 | 内容 |
|---|---|
| 建议执行者 | Codex |
| 分支 / 工作树 | `task/T3-comfy` / `..\imagerunning-wt\T3` |
| 依赖 | T0 已合并。用模拟 ComfyUI 开发可以马上开始；**真实显卡验证要等 P0-2 释放 GPU 锁**；结果入库在 T2 合并前用 `MemoryProjectStore` |
| 占用显卡 | 仅最后的真实验证阶段（持 GPU 锁） |
| 负责目录 | `client/src/main/comfy/**`、`client/src/main/generation/**`、`client/workflows/**`、`client/mock-comfy/**`、`client/src/renderer/src/features/connection/**` |

## 目标

把「生成」做实：连接检查、ComfyUI 进程管理、显存占用处理（D7）、参考分配、工作流构建、作业队列、进度与错误。完成后，用户点生成就能在本机真实出图，失败时知道原因和下一步。

## 要做的事

### 1. ComfyUI 客户端（`comfy/client.ts`）

`systemStats`、`objectInfo(node)`、`uploadImage`（multipart，子目录 `garment-studio/<任务 id>`，ASCII 文件名）、`submitPrompt`（带 `client_id`）、`history(id)`、`view(file)`、`queue`、`deleteFromQueue`、`interrupt`、`free`。WebSocket `/ws?clientId=` 接收进度，断线自动重连；WebSocket 不可用时退回每秒轮询 `/history`。所有失败映射到契约里的错误码。

### 2. 连接检查（`comfy.check`）

三项检查都要来自真实请求：

| 检查 | 方法 | 失败时 |
|---|---|---|
| 服务可达 | `GET /system_stats`，同时取显卡名、总显存、可用显存、ComfyUI 版本 | `COMFY_UNREACHABLE` |
| 节点齐全 | 对 `COMFY_DEFAULTS.requiredNodes` 逐个 `GET /object_info/{节点}` | `COMFY_NODE_MISSING`，列出缺的节点 |
| 权重齐全 | 从 `UNETLoader`、`CLIPLoader`、`VAELoader` 的可选列表里找设置中的文件名 | `COMFY_MODEL_MISSING`，写明缺哪个文件；文本编码器缺失时提示检查 `shared-models.yaml` |

检查结果通过 `comfy:status` 广播；软件启动时、设置保存后各检查一次。

### 3. 进程管理（`comfy.start/stop/logTail`）

- 用设置里的 `pythonExe`、`mainPy`、`args`，工作目录为 `installDir`，环境变量加 `COMFY_DEFAULTS.env`。**参数里永远不能有 `--auto-launch`**（不弹浏览器）。
- 启动前先探测端口：已有服务在跑就直接使用，不再启动第二个。
- 标准输出和错误输出写到 `<数据目录>/logs/comfy-YYYYMMDD.log`；`logTail` 返回最后 N 行。
- 启动后轮询 `/system_stats`，最长等 120 秒；超时或进程退出返回 `COMFY_START_FAILED`，`detail` 附最后 50 行日志。
- `stop` 只停止本软件启动的进程（Windows 上用 `taskkill /PID <pid> /T /F` 结束进程树）；`ConnectionReport.managedByApp` 如实反映。
- `settings.comfy.autoStart` 为 true 时，软件启动后自动启动。

### 4. 显存占用处理（决策 D7，`gpu.scan/release`）

- 按 `docs/03-数据契约.md` 第 10 节实现：探测 `watchPorts` 上的 ComfyUI；`nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader,nounits` 列出计算进程（排除本软件和本软件启动的 ComfyUI；Windows 上显存一栏可能是 `[N/A]`，记为 null）；用 `Get-NetTCPConnection -LocalPort <端口> -State Listen` 或 `netstat -ano` 反查端口对应的进程号。
- `release(id, 'free')`：对 ComfyUI 调 `POST /free {"unload_models": true, "free_memory": true}`；`release(id, 'close')`：结束该进程树。`confirmed` 不为 true 时返回 `GPU_RELEASE_NOT_CONFIRMED`。
- 启动时（`gpu.checkOnStartup`）扫描，有占用就推送 `gpu:occupied`。**任何情况下都不自动关闭进程。**
- 界面（`features/connection/`）：把 T1 的显存确认框接上真实数据；全局设置里「生图模型」一组接上测试连接、启动/停止 ComfyUI、查看日志。

### 5. 参考分配与工作流构建（`generation/`）

- 参考分配按总体方案「参考分配默认规则 v1」，再应用该角度的 `refOverrides`；生成 `JobInput[]`（Picture 编号、中文标签）。
- 镜像：用 sharp 水平翻转派生图，上传名 `<sha256>-m.png`。
- 提示词：组装 `PromptCompileInput`，调用 `prompt/compile.ts` 的 `compilePrompt`（T6 负责；之前用 T0 的桩）。
- 工作流模板：`client/workflows/fitting.h3@1.json`，ComfyUI API 格式加占位符，格式自定，但要写清楚说明。构建器按参考数量生成 LoadImage 节点（21 起编号）并连到 `images.image_n`；设置模型文件名、尺寸、种子、步数等；`SaveImage` 前缀为 `garment-studio/<任务 id>/<作业 id>_c<k>`。
- 分项哈希（`SpecHashes`）：refs = 参考的内容哈希、镜像、顺序、角色；prompt = 最终提示词原文；settings = 尺寸、工作流 id、模型配置。都不含种子。
- `generation.preview(projectId, angle)` 返回完整 `JobSpec`（不提交）；`generation.readiness` 在 T2 的纯函数结果上补充 `MANY_REFS`、`STALE_RESULT`。
- **黄金测试**：用 `client/tests/fixtures/trial/` 里的 `dress-front.json`、`dress-side.json`、`dress-back-review.json`，构造等价输入（同样的图片顺序、提示词原文、768×1280、种子 5942031），构建器输出与试跑 JSON 的节点结构、连线、参数一致（文件名和 SaveImage 前缀按规则替换后比较）。

### 6. 作业队列

- 全局串行队列，跨任务。作业写进 `project.jobs`（通过 `store.mutate`），软件重启后按契约第 7 节恢复。
- 每个候选单独提交、单独计时（`jobTimeoutSec`）；进度通过 `job:progress` 推送（阶段 upload / queued / encode / sample / decode / fetch，采样阶段带步数）。
- 取回结果用 `store.saveGeneratedAsset` 存进任务，生成 `Result`（带哈希、种子、耗时、`inferred`），并按审核规则更新角度状态（新结果到达 → 选中第一张新结果、状态变为待审核）。
- 取消、部分成功、超时、OOM 识别：按契约第 7 节。

## 测试

- 单元：参考分配（单件、双件、文字替代、辅助参考、特写、镜像、排除/加入）；哈希稳定性（顺序、镜像变化会改变 refs 哈希，种子不影响）；错误映射。
- 用模拟 ComfyUI（`/__mock/config` 切换故障）做集成测试：成功、多候选、取消、超时、拒绝、执行报错、OOM、断线重连。
- 显存扫描：把 `nvidia-smi` 和端口查询的输出解析写成纯函数，用样例文本测试。

## 真实验证（持 GPU 锁）

1. 用试跑的连衣裙素材，在测试脚本里直接调用构建器和队列（不经界面），跑正面、侧面、背面（背面用 back-review.json 的提示词），各 1 张，记录耗时。
2. 同一任务候选数设为 3，记录第 2、3 张的耗时（验证文本编码复用）。
3. 故障演练：停掉 ComfyUI → 生成，应得 `COMFY_UNREACHABLE`；设置里把节点名或模型文件名改错 → 测试连接分别报对应错误；超时设为 5 秒 → 得 `COMFY_TIMEOUT`。
4. D7：在用户同意的前提下开着 8188 的视频版 ComfyUI，验证扫描能发现它、「只释放显存」生效（请用户在场确认，不要自行关闭）。

## 验收

1. 全部检查命令通过。
2. 证据（`evidence/T3/`）：真实生成的 3 张图、耗时表、故障演练的错误截图或日志、连接检查截图、显存确认框截图。
3. 报告写清楚工作流模板格式、参考分配规则的实现位置，以及技术验证结论落地需要调整的地方。
