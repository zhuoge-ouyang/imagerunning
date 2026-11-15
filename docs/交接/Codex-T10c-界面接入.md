# 交接给 Codex：T10c 云端提示词优化·界面接入

> 交接日期：2026-11-15。`main` 不早于 `69e70cd`：T1、T1b、T2/T2b、T3/T3c、T6、T7、T10/T10b 都已合并。M1 只剩本任务和 T8。
> 详细要求以 `docs/任务书/T10-云端提示词优化.md` 的「界面部分」为准；本文给出现状、要做的事和边界。
> 新开分支 `task/T10c-optimizer-ui`，工作树 `..\imagerunning-wt\T10c`。也可以在原来的 `..\imagerunning-wt\T10` 里执行 `git switch -c task/T10c-optimizer-ui main` 复用依赖。

## 0. 直接粘贴给执行者的开工指令（必须能操作这台电脑上的仓库）

```text
你是「服装换装工作台」项目任务 T10c（云端提示词优化·界面接入）的执行者。
第一步（必做）：在本机执行 git -C "D:\yunying_project\aicg学习\imagerunning" log --oneline -1，把输出原样贴给我。如果你不能在这台 Windows 电脑上运行命令、读写 D 盘，立即停下告诉我。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程）。
先阅读：docs/交接/Codex-T10c-界面接入.md（本文）、docs/任务书/T10-云端提示词优化.md、docs/报告/T10.md、docs/报告/T6.md、docs/04-协作规范.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
按本文第 1 节准备工作树。只改本文第 5 节允许的文件。不需要显卡。自动化测试一律用本机假服务器，不得访问真实网络，不得索要或接触用户的 API Key。
完成后在 docs/报告/T10.md 末尾追加「T10c 界面接入」一节，证据放 evidence/T10/，只提交到你自己的分支。不要合并到 main，也不要合并或改动其他任务的分支，合并由总控负责。
最后告诉我「T10c 已完成」，并附上 git log --oneline main..task/T10c-optimizer-ui 的输出。
```

## 1. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T10c -b task/T10c-optimizer-ui main
cd ..\imagerunning-wt\T10c\client
npm ci                      # 必须真实安装，不要用目录联接指向别处的 node_modules
npm run setup:electron
npm run typecheck
npm test                    # 基线：221 项通过、1 项跳过
npm run test:e2e            # 基线：17 项通过、1 项跳过（真机检查用例，平时自动跳过）
```

## 2. 现状

| 位置 | 现状 |
|---|---|
| `main/optimizer/**` | T10、T10b 已实现：`test`、`listModels`、`describeGarment`、`refineText`，以及错误映射。配置的 `uploadConsented` 为 false 时，看图写描述返回 `OPTIMIZER_NOT_CONSENTED` |
| `features/optimizer/OptimizerSettings.tsx` | T1 画好的全局设置「提示词优化」一组：服务配置列表、添加预设、只写的 Key 输入框、获取模型、测试、代理、超时。新增配置时 `uploadConsented` 为 false |
| `features/prompt/PromptPanel.tsx` 第 62–63 行 | T6 在服装描述框旁预留的「AI 写描述」「润色」两个按钮，目前禁用 |
| `features/prompt/PromptPanel.tsx` 第 100 行、`app/Workbench.tsx` 的 `optimize()`、`type: 'optimizer'` 弹窗 | T1 早期的「AI 优化」入口：只在演示模式可用，只处理第一件服装，建议弹窗只能看、不能应用 |
| `features/prompt/usePromptEdits.ts` | T6 的提示词编辑器，负责防抖写盘和撤销重做 |

## 3. 要做的事

1. **统一入口**：
   - 以 T6 预留的每件服装旁的「AI 写描述」「润色」为唯一入口，双件时 A、B 各自一组。
   - 删掉 T1 工具栏上的「AI 优化」按钮、`Workbench.optimize()`，以及旧的只读建议弹窗，避免两套入口并存。
   - 没有可用的服务配置时（没有当前配置、没填 Key，或者没选模型），按钮禁用，悬停提示「先在全局设置里配置云端服务」。
2. **AI 写描述**：
   - 把描述框里现有的文字当作「用户要点」（hint）传给 `describeGarment`；
   - 返回后弹出建议对话框。
3. **润色**：
   - 把描述框文字交给 `refineText`，不上传图片，也就不需要同意确认；
   - 描述框为空时按钮禁用。
4. **建议对话框**：
   - 显示英文描述（可编辑的文本框）和中文摘要（只读），注明来自哪个服务配置和模型。
   - 「应用」：通过 T6 的提示词编辑器写回该服装的描述，必须能用 Ctrl+Z 撤销。不要绕开编辑器直接 `edit.apply`，否则撤销栈对不上。
   - 「放弃」：关闭对话框，不改任何东西。
5. **上传同意**（任务书主进程第 6 条）：
   - 当前配置的 `uploadConsented` 为 false 时，「AI 写描述」先弹确认框。确认框写明将上传几张图（该服装的视角图、辅助图、特写，按主进程的选择规则）、发往哪个服务配置，以及图片会先缩小到 `maxImageEdge`。
   - 用户同意后，用 `settings.update` 整组替换 `optimizer.profiles`，把该配置的 `uploadConsented` 改成 true，然后自动重试。
   - 用户拒绝就什么都不发。
   - 全局设置里每个配置要能看到并撤回这个同意（例如一个「允许上传参考图」开关）。
6. **错误**：失败时用现有的统一错误提示组件显示中文原因和恢复建议（`StudioError.appError`），包括 T10b 新分出来的地区限制、模型权限、地址错误。Key 不能出现在任何界面、日志或截图里。
7. **全局设置在真实模式下走通**：用假服务器实际点一遍「获取模型列表」「测试」，修掉发现的问题，比如结果怎么显示、出错怎么提示。
8. **e2e** `tests/e2e/T10-ui.spec.ts`：真实模式，`STUDIO_DATA_DIR` 用临时目录；在测试里起一个本机假的 OpenAI 服务（随机端口，模拟 `/v1/models` 和 `/v1/responses`），配置指向它，Key 用假的。覆盖这些场景：
   - 获取模型列表、测试连接；
   - AI 写描述：先出同意确认，同意后出建议；编辑后应用，描述框更新；按 Ctrl+Z 撤销；
   - 润色：不弹同意框；
   - 放弃：任务不变；
   - 假服务返回 401 和地区限制的 403 时，界面分别显示对应的中文原因；
   - 断言整个过程中假 Key 没有出现在页面文字里。

## 4. 验收与证据

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退。
- `evidence/T10/`（用 `UPDATE_EVIDENCE=1` 生成）：设置界面（配置、模型下拉、测试结果）、上传同意框、建议对话框、错误提示的截图。截图里用的是假服务器返回的内容。
- 报告里写「用户真实联调」的操作步骤，供用户换好新 Key 后自己验证：
  1. 添加「ChatGPT（OpenAI 官方）」配置并填 Key；
  2. 获取模型列表，选一个支持图片输入的模型；
  3. 点「测试」；
  4. 在一个任务里对连衣裙点「AI 写描述」，同意上传后查看建议并应用；
  5. 试一次「润色」。

## 5. 边界

| 可以 | 不可以 |
|---|---|
| 改 `renderer/src/features/optimizer/**`；`features/prompt/PromptPanel.tsx` 里两个预留按钮的接线；`app/Workbench.tsx` 里删除旧入口和挂建议对话框的最小改动 | 改 `client/src/shared/**`（契约问题写进报告，由总控改）、`store/**`、`comfy/**`、`generation/**`、`export/**`、`preload/**`、`main/index.ts` |
| 确有需要时小改 `main/optimizer/**`（在报告里说明） | 改 T6 编辑器的撤销逻辑本身（只调用它的接口） |
| 新增 `tests/e2e/T10-*`、`tests/unit/T10-*`；`evidence/T10/**`；在 `docs/报告/T10.md` 末尾追加 | 访问真实网络、使用真实 Key；改其他任务的测试 |
