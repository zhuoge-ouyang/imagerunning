# 交接给 Codex：T8 打包与真实验收

> 交接日期：2026-11-15。任务书：`docs/任务书/T8-打包与真实验收.md`（本文是它的最新版，两者冲突时以本文为准）。`main` 不早于 `d108f38`。
> 依据：决策 D17（默认 1344×1792、分节描述）、D19（验收安排）、D24 ④⑤（候选数、素材要求）、D26（设置目录分开）；画质实验 P0-3、P0-4、P0-5。
> 与 T6c（提示词区可读性）并行。T6c 只改 `features/prompt/**`，本任务不要碰那里。
> 新开分支 `task/T8-release`，工作树 `..\imagerunning-wt\T8`。**真实验收阶段要用显卡**，持 GPU 锁（协作规范第 4 节）。

## 0. 直接粘贴给执行者的开工指令（必须能操作这台电脑上的仓库）

```text
你是「服装换装工作台」项目任务 T8（打包与真实验收）的执行者。
第一步（必做）：在本机执行 git -C "D:\yunying_project\aicg学习\imagerunning" log --oneline -1，把输出原样贴给我。如果你不能在这台 Windows 电脑上运行命令、读写 D 盘，立即停下告诉我。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程）。
先阅读：docs/交接/Codex-T8-打包与真实验收.md（本文）、docs/任务书/T8-打包与真实验收.md、docs/01-决策记录.md（重点 D7、D17、D19、D24、D26）、docs/03-数据契约.md、docs/04-协作规范.md、docs/报告/P0-4.md、docs/报告/P0-5.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
按本文第 1 节准备工作树。只改本文第 7 节允许的文件。
安全规则：不要索要、记录或使用任何 API Key（云端优化由用户自己在软件里填）；关闭或停止任何占用显存的进程、包括 8189 和 8188 上的 ComfyUI 之前，必须先得到用户当面确认；不改 tools/ 目录。
完成后按协作规范的模板写 docs/报告/T8.md，证据放 evidence/T8/，只提交到你自己的分支。不要合并到 main，合并由总控负责。
最后告诉我「T8 已完成」，并附上 git log --oneline main..task/T8-release 的输出。
```

## 1. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T8 -b task/T8-release main
cd ..\imagerunning-wt\T8\client
npm ci                      # 必须真实安装，不要用目录联接指向别处的 node_modules
npm run setup:electron
npm run typecheck
npm test                    # 基线：239 项通过、1 项跳过
npm run test:e2e            # 基线：19 项通过、3 项跳过（真机检查用例，平时自动跳过）
```

工作树里没有 `tools/`。开发时用环境变量 `STUDIO_COMFY_DIR` 指向 `D:\yunying_project\aicg学习\imagerunning\tools\MiniMax-H3-Image`。

## 2. 总控已经备好的契约（`79dc081`）

| 位置 | 内容 | 由你做的事 |
|---|---|---|
| `AppSettings.ui.setupDone` | 首次启动向导是否已完成，缺省 false | 向导完成后写 true；设置里提供「重新运行首次设置」 |
| `AppInfo.logDir` | `<数据目录>/logs`，主进程已经返回 | 日志写到这里 |
| `app.openLogDir()` | 通道 `studio:app.openLogDir`；`main/backend.ts` 里目前是返回 `NOT_IMPLEMENTED` 的桩 | 实现：目录不存在先创建，再用资源管理器打开 |
| `STUDIO_USER_DATA_DIR`（D26） | 未打包运行时可指定 userData；用户日常用根目录的 `启动工作台.cmd`，设置在 `client\.user-userdata` | 安装版用系统 AppData，不受影响；移机说明里写明安装后不再需要这个脚本 |

**向导何时自动弹出**：只在**安装版**（`app.isPackaged`）且 `setupDone` 为 false 时。未打包运行（开发、e2e、演示）一律不自动弹出，否则会挡住现有 19 项 e2e。你的 e2e 要测向导，就自己加一个只在未打包时生效的环境变量（例如 `STUDIO_FORCE_SETUP=1`）强制显示，在报告里写明。

如果还需要别的契约改动，写进报告「需要总控处理的事」，不要自己改 `shared/`。

## 3. 要做的事

### 3.1 打包

按任务书第 1 条做：
- electron-builder（已在 devDependencies），NSIS 安装包；
- 按当前用户安装，不需要管理员权限；可选安装目录；创建桌面和开始菜单快捷方式；
- 产品名「服装换装工作台」，中文安装界面；
- 图标 `client/build/icon.ico`，简洁的衣架图形即可；
- sharp 等原生模块正确解包（`asarUnpack`）；
- 安装包输出到 `client/release/`（已在 `.gitignore`）。

在 `package.json` 加 `dist` 脚本（先 build 再打包）。卸载时**不删除**数据目录和 userData。

### 3.2 首次启动向导

按任务书第 2 条做，向导里依次完成：
1. 选择数据目录，默认 `文档\服装换装工作台`；
2. 找 ComfyUI：先查 `D:\yunying_project\aicg学习\imagerunning\tools\MiniMax-H3-Image`，找不到就让用户选；
3. 测试连接；
4. 选择是否在软件启动时自动启动 ComfyUI；
5. 显存检查（D7：只列出、由用户确认，绝不自动关闭）。

每一步都可以跳过，跳过的项以后在全局设置里补。完成后写 `ui.setupDone = true`。

### 3.3 启动流程

读设置 → 显存检查（有占用就弹确认框，用户可以跳过）→ 需要时启动 ComfyUI → 测试连接 → 打开上次的任务。

每一步失败都要显示原因和恢复动作，不能卡住、不让进软件。

### 3.4 日志

- **写入位置**：主进程日志写 `<数据目录>/logs/app-YYYYMMDD.log`，按天分文件；保留最近 14 天，或总量不超过 50 MB，你选一种并写进报告。
- **记录内容**：
  - 启动流程每一步；
  - 生成作业的入队、完成和失败（附错误码）；
  - 导出；
  - 设置变更：只记改了哪些键，不记值。
- **不得写进日志的内容**：
  - API Key，不管什么形式都不能出现，包括请求头、错误详情、设置快照；
  - 用户写的提示词全文，只记长度和哈希。
- **单测要求**：故意把形如 `sk-...` 的字符串、`Authorization` 请求头传进日志函数，断言落盘内容里没有它们。
- **打开入口**：全局设置里加「打开日志目录」按钮，调用 `app.openLogDir()`。

### 3.5 关于

全局设置里加「关于」页，显示：
- 版本号；
- 契约版本；
- 数据目录；
- 日志目录；
- ComfyUI 地址；
- 是否安装版。

### 3.6 移机说明和使用说明

`docs/移机说明.md`（按任务书第 6 条）：
- 需要拷贝的东西：
  - 安装包；
  - `tools\MiniMax-H3-Image`；
  - 兄弟目录 `MiniMax-H3\ComfyUI\models\text_encoders` 里的文本编码器（或者改 `shared-models.yaml`）。
- 新电脑第一次启动时怎么配置。
- 从开发版迁移过来的做法：云端优化的配置要在安装版里重新填 Key，旧的 `client\.user-userdata` 不用拷。

`docs/使用说明.md`（新增，给用户看的简明版，一两页即可），要写清：
- 一次完整流程的操作顺序；
- **素材要求**（D24 ⑤）：
  - 模特底图按 3:4、1344×1792 准备；
  - 服装参考优先用真人穿着照或白底、白光拍的照片，长边不低于 1500 像素，并补领口、蕾丝等特写；
  - 人台照的长度和蓬度要靠描述补足。
- **描述怎么写**（D24 ①，依据 P0-5）：
  - 长度写到身体部位，例如「大腿中部，离膝盖一掌多」，不要只写「膝盖以上」；
  - 写明腰线位置和蓬度比例；
  - 颜色写冷暖、深浅、饱和度；
  - 只在背面或侧面看得到的细节，写进对应角度的补充。
- **正式出片**（D24 ④）：每角度出 4 张候选再挑，在出片设置里把候选数改成 4；默认 2 张，适合试稿。

### 3.7 排查 `npm run dev` 打不开

这是遗留问题。**现象**：Vite 只监听 `::1:5173`，Electron 窗口加载 `ELECTRON_RENDERER_URL` 时报 `ERR_CONNECTION_REFUSED`，弹出「界面加载失败」。现在的绕行办法是只用构建产物。

**要做的**：
- 查清原因并修好。可以改 `client/electron.vite.config.ts`，例如让开发服务器监听 `127.0.0.1`。
- 在报告里写清原因，以及修复前后的现象。
- 一个小时内修不好就记录现状，留给总控，不要卡住主线。

## 4. 真实验收

**要求**：
- 持 GPU 锁；
- 从安装包安装后进行；
- 出片用默认的 1344×1792、每角度 2 张；
- 每组都用新的 3:4 模特底图 `data\samples\model-3x4\`（`模特1正面.png`、`模特1侧面.jpg`、`模特1背面.png`），D19 ④。

### 4.1 三组素材

| 组 | 服装素材 | 说明 |
|---|---|---|
| A 连衣裙 | `data\samples\dress-hd\全身\正面.jpg`、`背面.jpg`，特写 `局部\` | **没有侧面图**，侧面格子用文字描述，标「含推断」 |
| B 上衣 + 裤装 | `C:\Users\ouyan\.codex\visualizations\2026\11\14\01a1d8ce-f10b-7592-a4fa-de10b26b17c6\fitting-proof\top.jpg`；`model-alt2.jpg` 里的牛仔短裤 | 描述可以参考 `client/tests/fixtures/trial/top-and-bottom.json` |
| C 半身裙 | `data\samples\skirt\2cb4f5f4441dbcfaca6ac40db0afb1ea.jpg` | P0-2 的 S9c 用过这张 |

**服装描述**：
- 按分节写，并按 D24 ① 量化：长度写到身体部位，写明腰线和蓬度，颜色写冷暖和饱和度。
- A 组可以直接用 `evidence/P0-4/check-fit.md` 里 fit 组的描述。
- 只在背面可见的细节（后中拉链等）写进「背面补充」，不要写进服装描述（D19 ⑤）。

### 4.2 每组的流程

1. 从文件管理器双击启动；
2. 新建任务，导入素材；
3. 写描述，云端优化由用户操作，你不要碰 Key；
4. 生成三个角度，每角度 2 张候选；
5. 对照审核；
6. 至少一个角度返修重做；
7. 导出。

记录每一步的耗时。

### 4.3 另外要验证的

- 重启软件后，任务和结果完整；
- 导出重名时不覆盖；
- 「打开日志目录」可用，日志里没有 Key。

### 4.4 必须用户在场时做的（D19 ①）

先和用户约好时间。每一步动手前都要用户当面确认，不要自己停任何服务：

1. **关闭 8189 的 ComfyUI**：
   - 验证生成失败时的报错和恢复动作；
   - 再验证软件自动启动、停止 ComfyUI（软件只能停自己启动的那个）；
   - 做完恢复到用户原来的状态。
2. **开着视频版 ComfyUI（8188）验证显存释放**：
   - 只调用 `/free`，它会卸载视频版当前加载的模型；
   - 先让用户确认视频版那边没有正在跑的任务。

## 5. 用户验收清单（D19 ③）

把下面的清单复制到 `evidence/T8/用户验收清单.md`，用户逐项验收时由你配合截图、记录结果。

| 编号 | 项目 | 怎么验 |
|---|---|---|
| U1 | 安装、卸载、再安装 | 不需要管理员权限；卸载后数据目录还在；再安装能看到原来的任务 |
| U2 | 首次启动向导 | 每一步都能完成或跳过；跳过的能在全局设置里补 |
| U3 | 界面观感 | 1280×800 和 1920×1080、缩放 100%/125%/150% 下，字号可读、没有挤坏或遮挡 |
| U4 | 导入 | 从资源管理器拖放、粘贴剪贴板图片、文件对话框选图都能导入；拖到指定格子的图放在那个格子 |
| U5 | 删除 | 删除任务进回收站，可以还原 |
| U6 | 描述与提示词 | 分节提示、缺节提醒、偏短提醒可见；「AI 写描述」「润色」可用（用户自己的 Key） |
| U7 | 生成与审核 | 三视图生成、候选切换、通过、标记返修、返修重做 |
| U8 | 导出 | 导出到选定目录，重名不覆盖，「打开文件夹」可用 |
| U9 | 出错与恢复 | ComfyUI 未启动、生成失败时有原因和恢复按钮（见 4.4） |
| U10 | 日志与关于 | 「打开日志目录」可用；关于页信息正确 |

## 6. 验收与证据

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退。
- 新增测试：
  - 单测 `tests/unit/T8-*.test.ts`：日志脱敏、日志清理、向导各步骤的纯逻辑；
  - e2e `tests/e2e/T8-*.spec.ts`：用强制显示变量测向导的完成与跳过，以及「关于」「打开日志目录」。
- 证据放 `evidence/T8/`：
  - 安装过程和首次启动向导的截图；
  - 三组任务各自的三视图拼板和耗时表；
  - 错误与恢复的截图；
  - 导出目录的截图；
  - 用户验收清单的结果。
- 报告 `docs/报告/T8.md` 要列出：
  - 每组的实际耗时；
  - 发现的问题，含失败样例；
  - 移机说明的验证情况；
  - `npm run dev` 的排查结论；
  - 需要总控处理的事。

## 7. 边界

| 可以 | 不可以 |
|---|---|
| `client/electron-builder.yml`、`client/build/**`、`client/package.json`（只加脚本和打包配置）、`client/electron.vite.config.ts`（只为 3.7） | `client/src/shared/**`（契约问题写进报告，由总控改） |
| `client/src/main/startup/**`、`client/src/main/log/**`（新增）；`main/index.ts`、`main/backend.ts` 的启动接线和 `openLogDir` 实现 | `renderer/src/features/prompt/**`（归 T6c，并行） |
| 新增 `renderer/src/features/setup/**`（向导界面）；`features/connection/SettingsDialog.tsx` 里加「关于」「打开日志目录」「重新运行首次设置」 | `main/prompt/**`、`templates/**`、`main/optimizer/**`、`features/optimizer/**` |
| `app/Workbench.tsx` 的最小接线（挂向导） | `tools/**`；自行停止、重启任何 ComfyUI 或 GPU 进程（必须用户当面确认） |
| 新增 `tests/unit/T8-*`、`tests/e2e/T8-*`；`docs/移机说明.md`、`docs/使用说明.md`、`docs/报告/T8.md`、`evidence/T8/**` | 索要、记录或使用 API Key |
