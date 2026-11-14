# 交接给 Claude：T1 界面外壳

> 交接日期：2026-11-14。`main` 当前为 `e8e8bfa`（T0 工程骨架已合并），**现在就可以开工**。
> 详细要求以 `docs/任务书/T1-界面外壳.md` 为准；本文给出开工步骤、T0 之后的实际代码入口和边界。

## 0. 直接粘贴给 Claude 的开工指令

```text
你是「服装换装工作台」项目任务 T1（界面外壳）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Claude-T1-界面外壳.md、docs/任务书/T1-界面外壳.md、docs/02-总体方案.md 第 3 节、docs/03-数据契约.md、docs/04-协作规范.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）；再看两张设计稿 docs/design/workbench.png、docs/design/model-settings.png。
按交接文档第 3 节建立工作树 ..\imagerunning-wt\T1（分支 task/T1-ui），全程用演示模式（npm run dev:demo）开发。
只改界面目录（见交接文档第 5 节），不碰主进程、预加载和数据契约。不需要显卡。
完成后按模板写 docs/报告/T1.md，截图放 evidence/T1/，提交到你的分支，然后告诉我「T1 已完成」。
```

## 1. 目标

在演示模式下把整个工作台界面做对。具体是：

- 布局、视觉和各种状态与设计稿一致；
- 落实总体方案第 3 节的 5 处改动：任务切换、参考矩阵（含双件）、预览卡状态与参考标签、分角度提示词区、全屏对照外壳；
- 做出设置弹窗、新建任务弹窗、复制任务弹窗、显存确认弹窗的外观。

**只做界面和状态呈现，不做业务逻辑。**

## 2. T0 之后的代码现状

| 位置 | 现状 | 对你的影响 |
|---|---|---|
| `src/renderer/src/api.ts`、`main.tsx` | 界面启动时由 `createApi(window.studioBridge)` 生成 `window.api`。失败时抛出 `StudioError`，可以用 `instanceof` 判断，错误详情在 `err.appError` 的 `message`、`recovery`、`detail` 里 | 一律通过 `window.api` 访问主进程。这两个文件归总控负责，不要改 |
| `src/renderer/src/App.tsx` | T0 的最小页面（显示版本、任务数和缩略图，带一个「模拟生成背面」按钮） | 归你负责，换成真正的界面 |
| `src/renderer/src/{app,components,layout,state,styles,features/*}` | 已建好空目录（各含 `.gitkeep`） | 按任务书放代码 |
| 演示后端 `npm run dev:demo` | 两个演示任务：「白蓝连衣裙（演示）」是设计稿的部分完成状态，「丝绒上衣 + 牛仔短裤（演示）」是双件。可调用的接口见下一行 | 用它驱动全部界面状态 |
| 演示后端可调用的接口 | `generation.readiness`（返回带中文提示的阻塞项）、`generation.preview`（返回 Picture 编号与中文标签，可以直接做「本图参考 P1 · P2」标签）、`generation.enqueue`（约 3 秒的模拟生成，推送 `job:progress`、`queue:changed`）、`comfy.check`（连接成功的报告）、`gpu.scan`（一个模拟的 8188 端口占用，可以做显存确认框）、`templates.list`、`optimizer.*`（示例文本）。`exporter.run` 返回 `NOT_IMPLEMENTED` | 「未实现」用统一的错误提示组件显示 |
| 图片 | 用 `assetUrl(projectId, assetId, 'thumb' \| 'full')`（`@shared/ipc`）生成 `studio-asset://` 地址 | CSP 只允许 `self`、`studio-asset:`、`data:`、`blob:` 这几类图片来源，不能引用外部字体或 CDN |
| 依赖 | zustand、lucide-react 已安装 | 不要引入 UI 组件库和 CSS 框架（用 CSS Modules + CSS 变量） |

**T0 冒烟测试（`tests/e2e/T0-smoke.spec.ts`）依赖最小页面上的几个标记**：

| 标记 | 内容 |
|---|---|
| `data-testid="demo-badge"` | 文字「演示模式」 |
| `project-count` | 文字「2」 |
| `demo-thumb` | 模特正面缩略图 |
| `result-front`、`result-back` | 正面、背面成片 |
| `gen-status` | 含「生成中 / 已完成」 |
| 按钮「模拟生成背面」 | 触发模拟生成 |

换掉 `App.tsx` 后有两种处理方式，任选其一：

1. 在新界面的对应元素上保留这些标记。例如演示徽标放顶栏；任务数放任务下拉；缩略图用参考矩阵的模特正面格；成片用预览卡；「模拟生成背面」放进仅演示模式可见的状态预览面板。
2. 修改 `T0-smoke.spec.ts`，改用新界面的等价断言。这是对代码归属规则的特许例外，但**不得削弱检查**：标题、演示徽标、两个任务、缩略图加载成功、成片加载成功、触发一次模拟生成并完成。报告里要说明改了什么。

## 3. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T1 -b task/T1-ui main
cd ..\imagerunning-wt\T1\client
npm install
npm run setup:electron      # 慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm test                    # 基线：28 项通过
npm run dev:demo            # 演示模式窗口
```

## 4. 截图与 e2e 小技巧

- 改变窗口大小：`await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800))`，在主进程里执行。
- 模拟系统缩放：启动时加参数 `--force-device-scale-factor=1.25` 或 `=1.5`，例如 `_electron.launch({ args: [clientDir, '--force-device-scale-factor=1.5'], env: { ...process.env, STUDIO_DEMO: '1' } })`。
- 设计稿尺寸为 1487×1058，与窗口默认尺寸一致。截图后与设计稿并排拼成对比图放进 `evidence/T1/`（可以用 sharp 拼）。

## 5. 边界

| 可以改 | 不可以改 |
|---|---|
| `src/renderer/src/App.tsx`、`app/**`、`components/**`、`layout/**`、`state/**`、`styles/**` | `client/src/shared/**`、`src/preload/**`、`src/renderer/src/api.ts`、`main.tsx`、`src/main/**`（演示数据不够用时，在报告里提「演示数据补充请求」） |
| 在 `features/*` 下先做纯展示组件（合并后移交给 T2、T3、T6、T7、T10） | 在 `features/*` 里写业务逻辑（导入、提示词编译、生成、导出、云端调用） |
| 新增 `tests/e2e/T1-*.spec.ts`；按上文规则修改 `T0-smoke.spec.ts` | 修改其他测试；削弱 T0 冒烟检查 |
| 新增依赖（需在报告里说明） | 引入 UI 组件库或 CSS 框架 |

## 6. 交付与回报

- `evidence/T1/` 里要有以下截图：
  - 设计稿状态与 `workbench.png` 的对比图；
  - 全局设置弹窗与 `model-settings.png` 的对比图；
  - 双件、空任务、生成中、全部通过、错误提示、对照外壳、显存确认框；
  - 1280×800 窗口下的界面；
  - 125% 和 150% 缩放下的界面。
- `docs/报告/T1.md`：按协作规范模板写。逐条说明与设计稿的差异及原因，并列出 `features/*` 下为后续任务预留的组件及其属性（props）。
- 完成后对用户说：「T1 已完成，报告在 docs/报告/T1.md，分支 task/T1-ui。」

## 7. 变更记录

### 2026-11-14 · 决策 D13：「提示词优化」改为多服务配置（开工后追加）

`main` 已更新数据契约。请在工作树里执行 `git rebase main`，然后按下面的结构画全局设置弹窗里的「提示词优化」一组，**只做外观和演示数据，逻辑由 T10 接入**：

- **服务配置列表**：来自 `settings.optimizer.profiles`，用单选指定当前配置（`activeProfileId`，可以选「不使用」）。每行显示名称、模型和「已设置密钥 / 未设置密钥」（`hasKey`）。
- **添加配置**：从 `OPTIMIZER_PRESETS` 里选（首版只有「ChatGPT（OpenAI 官方）」）。添加后可以编辑名称和接口地址；可以删除。
- **API Key**：只写输入框，已保存时显示「已设置」、不显示内容，有「清除」按钮。对应 `settings.setOptimizerKey(profileId, key | null)`。
- **模型**：下拉框，旁边是「获取模型列表」按钮（`optimizer.listModels(profileId)`），以及「测试」按钮（`optimizer.test(profileId)`）。
- **代理**：「跟随系统代理（默认）/ 不使用代理 / 手动」，选手动时填写地址（`optimizer.proxy`）。下面加一行小字：「只影响云端提示词优化，不影响本机 ComfyUI」。
- **超时**：秒数（`optimizer.timeoutSec`）。

演示模式下，`optimizer.listModels` 和 `optimizer.test` 都有假数据，可以直接调用。如果你已经按旧结构（`provider`、`baseUrl`、`model`、`hasKey` 放在 `optimizer` 下）画了这一组，按上面的结构改过来，并在报告里说明。
