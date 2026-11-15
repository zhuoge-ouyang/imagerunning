# 交接给 Codex：T3 返修、界面接线与真实显卡验证

> 交接日期：2026-11-15。`main` 当前为 `e52670a`：P0-2、T2 第一部分、T1 已合并；决策 D14 采纳了技术验证的建议。
> T3 主进程部分（`task/T3-comfy`，`f0d61bb`）评审结论：**用模拟 ComfyUI 验证的功能完整，退回返修后合并**。本文就是评审意见兼返修单。
> **继续在原工作树、原分支上做**：`..\imagerunning-wt\T3`，分支 `task/T3-comfy`。先 rebase 到 `main`。
> **用户已于 2026-11-15 授权真实显卡验证**：占用显卡约 10 分钟，约 5 次生成加 1 次故障演练。释放 8188 视频版显存的那一步必须用户在场、逐项确认。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T3 返修（ComfyUI 集成）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
工作树：D:\yunying_project\aicg学习\imagerunning-wt\T3，分支 task/T3-comfy（沿用上一轮）。先执行 git rebase main。
先完整阅读：docs/交接/Codex-T3R-返修与真机验证.md（本文）、docs/01-决策记录.md 的 D14/D15、docs/03-数据契约.md、docs/04-协作规范.md、spike/report.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
按本文第 2 节逐条返修，第 3 节接入程序入口和界面，第 4 节做真实显卡验证。
用户已授权真实显卡验证（约 10 分钟）。开跑前按协作规范第 4 节拿 GPU 锁；如果你的沙箱自动审批拦下了拿锁或访问 ComfyUI，直接请用户批准。任何进程都不要自己关；释放 8188 显存只能在用户在场、在软件弹窗里确认后进行。
完成后在 docs/报告/T3.md 末尾追加「返修」一节，证据放 evidence/T3/，提交到 task/T3-comfy，然后告诉我「T3 返修已完成，GPU 锁已释放」。
```

## 1. rebase 之后先确认

```powershell
cd D:\yunying_project\aicg学习\imagerunning-wt\T3
git status                 # 必须干净
git rebase main            # 上一轮集成演练没有文本冲突
cd client
npm install
npm run typecheck
npm test                   # 预期约 103 项通过、1 项跳过（main 的 78 项 + T3 的约 25 项）
npm run test:e2e           # 预期 7 项通过（main 的 6 项 + T3-connection）
```

rebase 后会多出这些东西，类型检查报错时按这里改：

- `ProjectStore` 新增 `listDamaged()`、`restoreFromBackup(id)`（损坏任务，D15）。你的测试如果自己实现了假存储，需要补上；用 `MemoryProjectStore` 的不用改。
- T2 的 `store/readiness.ts` 已经在 `main` 上，演示模式也改用它了（见第 2 节 R1）。
- e2e 的证据只在 `UPDATE_EVIDENCE=1` 时写进 `evidence/`，平时写到 `client/test-results/`（D15）。`T3-connection.spec.mts` 也照这个约定改。

## 2. 必须返修的问题

| 编号 | 问题 | 位置 | 要求 |
|---|---|---|---|
| R1 | 就绪检查写了两份：你临时实现的槽位检查和 T2 的 `store/readiness.ts` 重复，两边文案和规则已经不一致 | `generation/readiness.ts` | 删除重复的槽位检查。`generation.readiness()` 改为 T2 的 `readiness(project)`，加上你按最终参考算出来的 `MANY_REFS`、`STALE_RESULT` 提醒（参考覆盖已应用，比槽位检查准）。入队前的门槛用同一份组合结果，`NOT_READY` 的文案取 `blocker.message`。100 张参考上限留在入队检查里即可，不必进就绪检查 |
| R2 | 镜像图没有先按 EXIF 方向摆正：手机竖拍照片镜像后会横过来 | `generation/execution.ts:20` | 改为 `sharp(data).autoOrient().flop().png()`。补单测：用 sharp 生成一张 orientation=6 的 JPEG，镜像后宽高必须对调 |
| R3 | 作业最终状态写盘失败时只打日志，该角度会一直显示「进行中」，直到重启 | `generation/queue.ts:168` | 写盘重试 3 次（间隔约 0.2 秒、1 秒、3 秒）。仍失败时，在队列里把作业标为失败（错误码 `PROJECT_IO`，带恢复建议）并广播 `queue:changed`，不再锁住该角度。已存下的结果图保留在素材里，下次启动由恢复流程按 prompt id 找回。补单测（注入会失败的 `mutate`） |
| R4 | 超时设了两层，提交超时被映射成「未知错误」 | `queue.ts:248`、`queue.ts:269`、`comfy/client.ts:158` | 只保留两层：客户端每个请求的超时，加作业级的总时限。提交 10 秒无响应映射为 `COMFY_UNREACHABLE`（detail 写「提交超时」）；作业总时限到期映射为 `COMFY_TIMEOUT`。补错误映射单测 |
| R5 | 只剔除了 `--auto-launch`，没有显式禁止弹浏览器 | `comfy/process.ts` | 启动参数里没有 `--disable-auto-launch` 时自动追加；继续剔除 `--auto-launch`。补单测 |
| R6 | 重启时 ComfyUI 连不上，可恢复的作业被直接判失败 | 队列恢复流程 | 有 prompt id 的作业先保持原状态，在队列快照里能看出「等待 ComfyUI」。之后每次连接检查成功（`comfy:status` 为 ok）就重试恢复。用户可以取消这些作业；启动后 30 分钟仍没恢复，才标为失败（`COMFY_UNREACHABLE`）。补集成测试：模拟服务先停后起 |
| R7 | 冗余 | `comfy/process.ts:50` 的 `probeService` 和 `comfy/gpu.ts:95` 的 `tryStats`；`process.ts:126` 和 `gpu.ts:48` 两份本机地址表；结果去重做了两次；切换存储时队列会重复 | `probeService` 和 `tryStats` 合并成一个探测函数；地址表只留一份常量；结果去重只留一处，并写注释说明依据（素材本身按内容寻址）；队列每次用的时候才取 `getStore()`，或保证只初始化一次。删掉的代码在报告里列出 |

### 新增：一致性参考（决策 D14 ③，M1 手动开关）

侧面或背面的 `refOverrides` 里出现 `{ op: 'include', key: 'result:front' }` 时，按下面的规则处理：

- 解析为 `project.angles.front.selectedResultId` 对应的结果，前提是正面 `review === 'approved'`。素材用该结果的 `assetId`，`role: 'consistency'`，排在服装参考之后，中文标签为「正面成片（已通过）」。
- 正面没有已通过的选中结果时，**静默跳过**：不阻塞，也不报错。界面（T7）负责显示「正面未通过，暂不生效」。
- 这张参考要计入参考哈希：正面换了结果之后，用过旧正面的侧/背结果会自动变成「参考已变更」。
- 正面自己的 `result:front`、M1 不支持的其他 `result:*` 键一律忽略。
- 提示词里给这张图写角色说明是 T6 的事。你只保证 `inputs` 里有它。在 T6 合并前，用桩编译器时提示词不提这张图，属正常现象。
- 单测：开关打开且正面已通过时加入；正面未通过时跳过；哈希随正面结果变化。

## 3. 接入程序入口与界面（本轮新增，原「T3 界面部分」并入这里）

### 3.1 程序入口（授权例外：只改 `client/src/main/index.ts` 的这一处）

只在真实模式下（非演示），主窗口 `webContents` 的 `did-finish-load` 之后：

1. 先调用 `initializeGeneration()`，恢复队列；
2. 再调用 `initializeComfy()`，按设置自动启动或检查，并按设置扫描显存占用。

两者的错误只记日志，不能让启动失败。状态照常通过 `comfy:status`、`gpu:occupied` 推给界面。只允许新增 import 和这一小段代码，入口的其他部分（演示模式、窗口创建、单实例锁）不要动。

### 3.2 界面（授权你修改 `client/src/renderer/src/features/connection/**`）

T1 已经用演示模式画好了：
- 设置弹窗里的连接区（`SettingsDialog.tsx`）；
- 显存确认框（`GpuDialog.tsx`）；
- 顶栏的连接状态与队列。

本轮在真实模式下用模拟 ComfyUI 把它们走通：

- 保存连接设置（地址、安装目录等）之后重新执行 `comfy.check()`，结果显示在设置弹窗和顶栏。
- 收到 `gpu:occupied` 时弹出显存确认框，确认后调用 `gpu.release(..., confirmed: true)`，取消则什么都不做（D7）。
- 生成失败时显示错误码对应的中文原因和恢复动作（`StudioError.appError.recovery`）。

需要改 `features/connection/` 以外的界面文件时，先在报告里说明，不要顺手改（T6、T7 会并行改界面）。

### 3.3 e2e：`tests/e2e/T3-ui.spec.ts`

真实模式，`STUDIO_DATA_DIR` 用临时目录，ComfyUI 地址指向随机端口上的 `startMockComfy`：

1. 用 `api.projects.create` 新建任务，用 `api.assets.importBytes` 导入图片，用 `api.edit.apply` 分配到槽位，再在界面上点生成：进度出现，结果图出现，卡片进入待审核。
2. 模拟服务设为 `exec_error`，再生成一次：界面出现中文错误和恢复建议。
3. 在 `gpu.watchPorts` 上再起一个模拟 ComfyUI，重启应用：弹出显存确认框；选「只释放显存」并确认后，模拟服务的 `/free` 计数加 1；选取消则计数不变。

## 4. 真实显卡验证（用户已授权，约 10 分钟）

先做好准备：

- 按协作规范第 4 节拿 GPU 锁（`D:\yunying_project\aicg学习\imagerunning\.gpu.lock`），跑完立即释放。
- 8189 上的图像版 ComfyUI 是用户的服务：不要停它、不要重启它。如果没在运行，问用户，不要自己启动。
- 默认值按 D14：尺寸跟随 Picture 1，每角度 2 张候选，种子固定（base、base+1）。

| 步骤 | 内容 | 记录 |
|---|---|---|
| 1 | 用试跑的连衣裙素材，通过程序（真实模式，或直接调用构建器和队列）跑正面 2 张候选、侧面 1 张、背面 1 张 | 每张的服务端耗时与总耗时；第 2 张候选是否命中节点 4 缓存 |
| 2 | 背面再跑 1 张，打开「一致性参考」：先把正面结果设为通过，再给背面加上 `include result:front` | 与步骤 1 的背面并排对比；耗时增量 |
| 3 | 故障演练（不需要停用户的服务）：把作业超时设为 5 秒跑一张 | 得到 `COMFY_TIMEOUT`；ComfyUI 的队列被清空（中断并删除）；界面有中文原因 |
| 4 | **D7（用户在场）**：如果 8188 的视频版 ComfyUI 在运行，在软件弹窗里列出它，由用户确认「只释放显存」 | `nvidia-smi` 释放前后的显存。8188 没在运行就记「未运行，跳过」，**不要为了测试去启动它** |

证据（`evidence/T3/`）：
- 步骤 1、2 的结果图，包括背面加不加正面成片的对照拼图；
- 耗时表 `real-timings.md`；
- 故障演练的日志或截图；
- 连接检查结果；
- D7 前后的显存记录。

## 5. 测试与完成标准

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退。真实探针单测仍然默认跳过（`T3_RUN_REAL=1` 时才跑）。
- 报告「返修」一节逐条写 R1–R7 和一致性参考怎么改的、删了哪些冗余代码、真实验证的数字，以及因 P0-2 结论调整了哪些默认值。

## 6. 边界

| 可以 | 不可以 |
|---|---|
| 改 `main/comfy/**`、`main/generation/**`、`client/workflows/**`、`client/mock-comfy/**` | 改 `client/src/shared/**`（契约要改请写进报告，由总控改）、`store/**`、`demo/**`、`settings/**`、`ipc/**`、`preload/**` |
| 例外：`main/index.ts` 只加第 3.1 节那一段；`renderer/src/features/connection/**` | 改其他界面文件（T6、T7 并行在改） |
| 新增 `tests/unit/T3-*`、`tests/e2e/T3-*` | 改 `tests/unit/T0-*`、其他任务的测试 |
| 启动和停止本软件启动的 ComfyUI | 停止或重启用户的 8189、8188 服务或其他进程；改动 `tools/` |
