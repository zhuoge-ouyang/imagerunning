# 交接给 Codex：T2 任务与素材（第一部分：主进程）

> 交接日期：2026-11-14。`main` 当前为 `e8e8bfa`（T0 工程骨架已合并），**现在就可以开工**。
> 本次只做任务书的**第一部分（主进程）**。第二部分（界面接入：拖拽、粘贴、右键菜单）要等 T1 界面外壳合并后另行交接。
> 详细要求以 `docs/任务书/T2-任务与素材.md` 为准；本文给出开工步骤、T0 之后的实际代码入口和边界。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T2（任务与素材，第一部分：主进程）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Codex-T2-任务与素材.md、docs/任务书/T2-任务与素材.md、docs/03-数据契约.md、docs/04-协作规范.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
按交接文档第 3 节建立工作树 ..\imagerunning-wt\T2（分支 task/T2-store）。
只改 client/src/main/store/**，测试放 client/tests/unit/T2-*.test.ts 和 client/tests/e2e/T2-*.spec.ts。本次不做界面。
不需要显卡，不要启动真实 ComfyUI。
完成后按模板写 docs/报告/T2.md，证据放 evidence/T2/，提交到你的分支，然后告诉我「T2 第一部分已完成」。
```

## 1. 目标

真实模式下（非演示模式），任务可以新建、保存、关掉再打开、复制、改名、删到回收站；素材能从文件、剪贴板、字节导入，按内容去重，能生成缩略图；全部编辑命令可用；就绪检查（基于槽位的部分）按数据契约第 4 节实现。

## 2. T0 之后的代码现状（任务书写于 T0 之前，以这里为准）

| 位置 | 现状 | 你要做的 |
|---|---|---|
| `client/src/main/store/index.ts` | 定义了 `ProjectStore` 接口、`getStore()` / `setStore()`；真实模式默认用这里的 `FileProjectStore`，现在每个方法都返回 `NOT_IMPLEMENTED` | 把 `FileProjectStore` 实现完整。可以把实现放进 `store/file.ts`，在 `index.ts` 里再导出；类名和接口不变，`getStore()` 在真实模式下默认返回它 |
| `client/src/main/store/memory.ts` | `MemoryProjectStore`：完整的内存版实现，演示模式和单测都在用；含 `sniffImageMime()`、剪贴板写法、sharp 懒加载写法 | 作为参考实现；可以重构出两边共用的函数，但演示模式和已有单测不能坏 |
| `client/src/main/store/edit.ts` | `applyEditCommand(project, command)`（就地修改）已实现 10 个命令：setModelInfo、setGarmentInfo、assignSlot、clearSlot、setSlotOptions、setPrompt、setOutput、setAngleEnabled、selectResult、setReview | 补齐其余 8 个：setOutfitType（按 `OUTFIT_LAYOUT` 重排，同 id 的服装保留，双件转单件移除 g2 的槽位设置，素材文件保留）、setSlotTextOnly、addAux、updateAux、removeAux、addDetail、updateDetail、removeDetail、setRefOverrides。approveFill / rejectFill 属于 M2，继续返回 `NOT_IMPLEMENTED`，把负责方写成 `M2` |
| `client/src/main/store/factory.ts` | `createEmptyProject`、`createGarments`、`summarizeProject`、`projectThumb`、`emptyViews` 等 | 直接复用 |
| `client/src/main/ipc/events.ts` | `broadcast(event, payload)` | 在 FileProjectStore 里调用它：每次任务变化广播 `project:changed`，列表变化广播 `projects:listChanged`（只引入，不修改该文件） |
| `client/src/main/settings/index.ts` | `getSettings()`、`updateSettings()` | 数据目录取 `settings.dataDir`；`open()` 时 `updateSettings({ ui: { lastProjectId } })` |
| `client/src/main/demo/backend.ts` | 演示模式里有一个简化版就绪检查 | 不要改（总控负责）。你在 `store/readiness.ts` 写完整版，之后由总控决定是否让演示模式也改用它 |
| `client/src/main/index.ts` | 主进程入口（总控负责） | **不要改**。需要的生命周期钩子（例如退出前刷盘 `app.on('before-quit')`）在你的 store 模块内部注册；确实非改不可时，在报告的「契约变更请求」里提出 |

Electron 45 的几处差异：

- 剪贴板**没有** `clipboard.readImage()`，要用异步的 `clipboard.read()`，取类型为 `image/png` 的那一项（写法见 `memory.ts`）。
- 主进程里用到 `electron`、`sharp` 的地方，要像 `memory.ts` 那样懒加载（用到时才 `await import(...)`），或者通过构造参数注入。否则 vitest（node 环境）里无法测试。

## 3. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T2 -b task/T2-store main
cd ..\imagerunning-wt\T2\client
npm install
npm run setup:electron      # Electron 45 不会自动下载程序本体；慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm test                    # 基线：2 个文件、28 项通过
npm run test:e2e            # 基线：1 项通过（演示模式冒烟）
```

## 4. 要做的事（摘要，细节见任务书第一部分）

1. **FileProjectStore**：目录结构按 `docs/02-总体方案.md` 第 5 节（`projects/<id>/project.json`、`assets/`、`thumbs/`、`exports/`）。写入时先写 `project.json.tmp`，把旧文件改名为 `project.json.bak`，再把临时文件改名为 `project.json`；连续修改在 300 毫秒内合并写入；退出前必须刷盘。读到损坏的 JSON 时返回 `PROJECT_CORRUPT`，并提供从 `.bak` 恢复的内部函数。
2. **测试用数据目录**：允许环境变量 `STUDIO_DATA_DIR` 覆盖 `settings.dataDir`，只在你的 store 模块里读取。这样 e2e 可以用临时目录，不会碰到开发数据目录 `client/data-dev`。
3. **导入**：`pickAndImport`（系统文件框，多选）、`importFiles`、`importClipboard`、`importBytes`。按文件头识别 PNG/JPEG/WebP，sha256 去重，用 sharp 读宽高；短边小于 `LIMITS.lowResShortEdge`（768）时给出 `LOW_RES_REF` 提醒。缩略图（长边 320，WebP）在 `assetPath(..., 'thumb')` 第一次被请求时生成到 `thumbs/`。`origin` 只记录文件名。
4. **其他接口**：`duplicate` 按 `keep` 复制，只复制用到的素材文件，不复制作业、结果和导出记录；`remove` 用 `shell.trashItem` 移到回收站；`mutate` 供 T3/T7 写入作业、结果和导出记录，`fn` 抛错时任务保持不变；`saveGeneratedAsset` 内容寻址，`origin` 记为 generated。
5. **编辑命令**：补齐上表列出的 8 个命令。校验失败用 `invalidCommand()`（`INVALID_COMMAND`），并写明原因。
6. **就绪检查**：纯函数 `store/readiness.ts`，签名为 `(project: Project) => Readiness`。实现数据契约第 4 节表格中除 `MANY_REFS`、`STALE_RESULT` 以外的全部阻塞和提醒（这两项由 T3 合并）。`Blocker.message` 用「<角度>：<缺什么>」的中文格式。

## 5. 测试与验收

- **单元测试** `tests/unit/T2-*.test.ts`：
  - 每个编辑命令都要测；
  - 就绪检查用表驱动，覆盖单件、双件、文字替代、未确认补图、角度关闭、正面不能文字替代；
  - 原子写入与 `.bak` 恢复（模拟写到一半崩溃：只留下 `.tmp`）；
  - 导入：去重、格式识别、低清提醒；
  - `duplicate` 只复制需要的素材。
- **e2e** `tests/e2e/T2-store.spec.ts`：
  - 用 `STUDIO_DATA_DIR=<临时目录>` 以**真实模式**启动（不设 `STUDIO_DEMO`）；
  - 在页面里通过 `window.api` 新建任务、导入 2 张图（`importBytes`）、分配到槽位、执行一个编辑命令；
  - 关闭应用后重新启动，`projects.list()` 和 `projects.open()` 返回的状态与关闭前一致；
  - 截图存到 `evidence/T2/`。现在的最小界面会显示任务数量，可以用来截图。
- 完成标准：`npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过；原有的 28 项单测和 T0 冒烟 e2e 仍然通过。

## 6. 边界

| 可以 | 不可以 |
|---|---|
| 改 `client/src/main/store/**` | 改 `client/src/shared/**`（走契约变更请求） |
| 新增 `client/tests/unit/T2-*`、`client/tests/e2e/T2-*` | 改 `main/index.ts`、`ipc/**`、`demo/**`、`settings/**`、`preload/**` 和界面代码 |
| 新增依赖（需在报告里列出并说明用途） | 升级或删除已有依赖 |
| 引入并调用 `broadcast`、`getSettings`、`updateSettings` | 静默吞错误、返回假成功 |

## 7. 交付与回报

- `docs/报告/T2.md`：按协作规范模板写。说明 `STUDIO_DATA_DIR` 的用法，并在「已知问题」里写明第二部分（界面接入）尚未开始。
- `evidence/T2/`：e2e 截图、示例 `project.json`（删掉无关字段），以及检查命令的输出。
- 完成后对用户说：「T2 第一部分已完成，报告在 docs/报告/T2.md，分支 task/T2-store。」
