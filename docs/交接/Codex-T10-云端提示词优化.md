# 交接给 Codex：T10 云端提示词优化（主进程部分，先接 ChatGPT）

> 交接日期：2026-11-14；2026-11-15 更新：T1 界面外壳、T2 第一部分已合并到 `main`（`e52670a`）。**主进程部分现在就可以开工。**
> 本次只做主进程。T1 已经画好设置里的服务配置界面（`renderer/src/features/optimizer/OptimizerSettings.tsx`，调用 `optimizer.test` / `optimizer.listModels`），你的主进程实现完成后它在真实模式下就能用，请在报告里写明手动验证结果。「AI 写描述」按钮与建议对话框要等 T6 合并后另行交接。
> 真实模式的任务存储已由 T2 实现（`FileProjectStore`），表里「T2 合并前」的说法已过时；单测仍建议用 `MemoryProjectStore`。
> 详细要求以 `docs/任务书/T10-云端提示词优化.md` 为准；本文给出开工步骤、代码入口和边界。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T10（云端提示词优化，主进程部分）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Codex-T10-云端提示词优化.md、docs/任务书/T10-云端提示词优化.md、docs/03-数据契约.md（第 1、2、11 节）、docs/04-协作规范.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
按交接文档第 3 节建立工作树 ..\imagerunning-wt\T10（分支 task/T10-optimizer）。
只改 client/src/main/optimizer/**；测试放 client/tests/unit/T10-*。本次不做界面。不需要显卡。
首版只接 ChatGPT（OpenAI 官方 API，Responses 接口）。动手前先查 OpenAI 官方文档，核对 Responses API、图片输入、JSON Schema 结构化输出和 /models 的字段，以当时的文档为准。
自动化测试一律用本地假服务器，不得访问真实网络。不得索要或接触用户的 API Key。
完成后按模板写 docs/报告/T10.md，提交到你的分支，然后告诉我「T10 主进程部分已完成」。
```

## 1. 目标

完成后，在设置里配置好「ChatGPT（OpenAI 官方）」并填入 API Key，就能：

- 获取模型列表；
- 测试连通；
- 对某件衣服「看图写服装描述」，得到英文描述和中文摘要；
- 把中文要点「润色」成英文描述。

网络默认跟随系统代理，也可以在设置里手动指定代理。所有失败都给出明确的原因和恢复动作。

## 2. 代码现状（D13 更新后）

| 位置 | 现状 | 你要做的 |
|---|---|---|
| `client/src/main/optimizer/index.ts` | 导出 `test(profileId?)`、`listModels(profileId)`、`describeGarment(projectId, garmentId, hint)`、`refineText(projectId, garmentId, text)`，目前都返回 `NOT_IMPLEMENTED` | 实现这些函数，**导出名和签名不变**（`backend.ts` 按名字转发）。内部可以拆成多个文件 |
| `client/src/main/settings/index.ts` | `getSettings()`、`updateSettings()`，以及内部函数 `getOptimizerKey(profileId)`（safeStorage 解密，没保存时返回 null） | 只调用，不要修改 |
| `@shared/types` | `OptimizerProfile`、`OptimizerApiKind`、`OptimizerProxy`；`AppSettings.optimizer` 包含 `profiles`、`activeProfileId`、`proxy`、`maxImageEdge`、`timeoutSec` | 照用 |
| `@shared/constants` | `OPTIMIZER_PRESETS`（ChatGPT 预设，接口地址 `https://api.openai.com/v1`）、`OPTIMIZER_ENABLED_KINDS = ['openai']`、`LIMITS.optimizerMaxImageEdge` | 照用 |
| `@shared/errors` | `OPTIMIZER_*` 错误码，其中 `OPTIMIZER_NETWORK`、`OPTIMIZER_MODEL`、`OPTIMIZER_KIND_UNSUPPORTED` 是这次新增的 | 按任务书第 8 条映射 |
| 任务数据 | `getStore().get(projectId)`：从 `project.garments` 找到对应服装的 `views`、`aux`、`details`；用 `getStore().assetPath(projectId, assetId, 'full')` 取图片文件 | 准备上传的图片。在 T2 合并前，真实模式的存储还是桩，单测里用 `setStore(new MemoryProjectStore(...))` |
| `client/src/main/demo/backend.ts` | 演示模式里有假的 optimizer 实现 | 不要改（总控负责） |

## 3. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T10 -b task/T10-optimizer main
cd ..\imagerunning-wt\T10\client
npm install
npm run setup:electron      # 慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm test                    # 基线（e52670a）：5 个文件、78 项通过；npm run test:e2e：6 项通过
```

## 4. 实现要点

1. **分层**，便于测试和以后加服务商：
   - `adapters/openai.ts`：纯 HTTP 逻辑，`fetch` 通过参数注入，不引入 electron；
   - `adapters/index.ts`：按 `kind` 取适配器，不在 `OPTIMIZER_ENABLED_KINDS` 里的类型返回 `OPTIMIZER_KIND_UNSUPPORTED`；
   - `network.ts`：唯一引用 electron 的地方。用 `session.fromPartition('persist:optimizer')` 建专用会话并 `setProxy`，对外提供该会话的 `fetch`；
   - `prompts.ts`：系统提示词和 JSON Schema；
   - `images.ts`：用 sharp 缩放并转 JPEG；
   - `index.ts`：读设置、选配置、读密钥、征得同意、调用适配器、映射错误。
2. **不要用 Node 自带的 `fetch` 发真实请求**：它不走系统代理，国内访问 OpenAI 会失败。只有单测可以把普通 `fetch` 注入适配器，对接本地假服务器。
3. **代理映射**写成纯函数：system 对应 `{ mode: 'system' }`，direct 对应 `{ mode: 'direct' }`，manual 对应 `{ proxyRules: url }`。manual 但地址为空时，返回 `OPTIMIZER_NETWORK`，并提示去填写代理地址。
4. **密钥**只在发请求时读取，用完即丢。不得写进日志、错误 `detail`、测试快照。服务商返回的错误信息先脱敏（去掉 `sk-` 开头的字符串）再放进 `detail`。
5. **同意**按配置记录：配置的 `uploadConsented` 为 false 时，`describeGarment` 返回 `OPTIMIZER_NOT_CONSENTED`，`message` 写明将上传几张图、到哪个配置（界面据此弹确认框）。`refineText` 和 `test` 不上传图片，不需要同意。
6. **结构化输出**：用 JSON Schema（strict）要求模型输出 `{ "description_en": string, "summary_zh": string }`。解析失败或缺字段时返回 `OPTIMIZER_BAD_OUTPUT`，`detail` 放截断后的原始输出（≤ 500 字）。
7. **模型**：不要在代码里写死默认模型，让用户从 `listModels` 的结果里选。报告里写出你按当时文档建议的、支持图片输入且性价比合适的模型，供用户参考。

## 5. 测试与验收

- `tests/unit/T10-*.test.ts` 覆盖以下内容：
  - 本地假服务器模拟 `/responses` 和 `/models`：成功、401、404（模型不存在）、429、500、超时、非 JSON、缺字段；
  - 请求格式：`Authorization: Bearer` 请求头、图片数量与长边上限、JSON Schema；
  - 选择配置：未配置、找不到配置、缺密钥、模型为空、不支持的接口类型；
  - 同意检查；
  - 代理映射；
  - 密钥脱敏。
- 完成标准：`npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退。
- 报告里写好「用户真实联调」步骤，由用户自己操作：添加 ChatGPT 配置 → 填 API Key → 获取模型列表 → 选模型 → 测试 → 对连衣裙任务点「AI 写描述」。界面部分完成之前，可以先给一个开发者用的调用脚本或说明（不得包含密钥）。

## 6. 边界

| 可以 | 不可以 |
|---|---|
| 改 `client/src/main/optimizer/**`，新增 `client/tests/unit/T10-*` | 改 `client/src/shared/**`（走契约变更请求）、`settings/**`、`backend.ts`、`demo/**`、`store/**`、界面代码 |
| 引用 `getSettings`、`updateSettings`、`getOptimizerKey`、`getStore` | 在自动化测试里访问真实网络；索要、读取或打印用户的 API Key |
| 新增依赖（需在报告里说明）；原则上不需要 SDK | 静默降级（例如请求失败时改用别的服务商） |

## 7. 交付与回报

- `docs/报告/T10.md`：按协作规范模板写。附 OpenAI 文档的核对日期与链接、推荐模型，以及用户真实联调的步骤。
- 完成后对用户说：「T10 主进程部分已完成，报告在 docs/报告/T10.md，分支 task/T10-optimizer。」
