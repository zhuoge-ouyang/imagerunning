# 交接给 Claude：T6 提示词与模板（主进程 + 界面）

> 交接日期：2026-11-15；**同日重新派发**：第一次派发后分支上没有任何提交，请从头开始。`main` 当前为 `8888d80`：T1、T1b（字号）、T2/T2b（素材与界面）、T3（真实生成队列，已能解析一致性参考）、T10（云端优化主进程）都已合并，技术验证 P0-2 已有结论（D14）。
> 详细要求以 `docs/任务书/T6-提示词与模板.md` 为准；本文补充技术验证带来的变化、实际代码入口和边界。
> 分支 `task/T6-prompt` 和工作树 `..\imagerunning-wt\T6` 已经建好（还没有提交），直接使用。

## 0. 直接粘贴给执行者的开工指令（Claude 或 Codex 都可以，但必须能操作这台电脑上的仓库）

```text
你是「服装换装工作台」项目任务 T6（提示词与模板）的执行者。
第一步（必做）：在本机执行 git -C "D:\yunying_project\aicg学习\imagerunning-wt\T6" status 和 git -C "D:\yunying_project\aicg学习\imagerunning-wt\T6" log --oneline -1，把输出原样贴给我。如果你不能在这台 Windows 电脑上运行命令、读写 D 盘（例如你运行在云端沙箱里），立即停下告诉我，不要在别处干活。第一次派发就是这样落空的：执行者报了完成，本机却没有任何改动。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Claude-T6-提示词与模板.md（本文）、docs/任务书/T6-提示词与模板.md、docs/01-决策记录.md（重点 D8、D14）、docs/02-总体方案.md、docs/03-数据契约.md（第 5、6 节）、docs/04-协作规范.md、spike/report.md（S3、S7、S9、S10；S9 有单上衣、上衣加短裤、半身裙三类的实测，半身裙腰头的小扣襻会丢失或移位，模板可点名要求保留小饰件），以及 client/src/shared/ 下的全部文件。
看 client/tests/fixtures/trial/ 里的试跑工作流：提示词原文是模板的基础。
工作树 ..\imagerunning-wt\T6（分支 task/T6-prompt）已经建好，按本文第 2 节进入并同步到最新 main。只改本文第 6 节允许的文件。不需要显卡。
完成后写 docs/报告/T6.md，证据放 evidence/T6/，只提交到你自己的分支。不要合并到 main，也不要合并或改动其他任务的分支，合并由总控负责。最后告诉我「T6 已完成」，并附上 git log --oneline main..task/T6-prompt 的输出。
```

## 1. 技术验证带来的变化（D14，覆盖任务书里的相应说法）

| 任务书原说法 | 现在的做法 |
|---|---|
| 「长度上限请 T3 执行者持锁时实测」 | **不用测了**。P0-2 S10 查明，本机 Qwen 分词器没有可推导的硬上限，交接里提到的长度错误是文本被分成多批引起的。T6 只做**软提醒**：按「英文等效字符」计算长度，中日韩字符每个算 `LIMITS.promptCjkWeight`（4.1）个，超过 `LIMITS.promptSoftLength`（13,100）时在 `warnings` 里提醒，**不阻止提交**。提醒文案说明可能更慢，建议删掉重复的约束 |
| 模板语言待定（S3） | 内置模板用**英文**，试跑已证明效果。用户写的服装描述和补充可以是**完整中文**，不强制翻译。不能用一句话的简短中文代替模板：S3 证明那样会丢掉模特底图的全身和鞋 |
| `consistency` 角色属 M2 | **M1 就要支持**（D14 ③）。侧面或背面手动加入「已通过的正面成片」时，`inputs` 里会出现 `role: 'consistency'` 的图，由 T3 解析。编译器要为它生成角色句，例如「<Picture N> is the approved front fitting of the same outfit on this model; keep colors, trims and accessories consistent with it, but keep the pose and camera angle of <Picture 1>.」 |
| 出片模板的默认 `OutputSettings` | 尺寸默认 0×0（跟随 Picture 1）；候选数默认 `LIMITS.defaultCandidates`（2）；种子模式默认 fixed，第 k 张为 seed+k |
| 特写 | 默认不送（D14 ④）。用户手动加了特写，编译器照常为 `detail` 角色写角色句 |

## 2. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning-wt\T6
git status                  # 必须干净
git merge --ff-only main    # 分支上还没有提交，直接快进到最新 main
cd client
npm ci                      # 必须真实安装，不要用目录联接指向别处的 node_modules（见协作规范第 2 节）
npm run setup:electron      # 慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm test                    # 基线（8888d80）：13 个文件通过、1 个跳过；162 项通过、1 项跳过
npm run test:e2e            # 基线：11 项通过（npm run dev:demo 可以打开演示模式看界面）
```

e2e 的证据只在 `UPDATE_EVIDENCE=1` 时写进 `evidence/`，平时写到 `client/test-results/`（D15）。

## 3. 代码现状

| 位置 | 现状 | 你要做的 |
|---|---|---|
| `main/prompt/compile.ts` | `compilePrompt(input: PromptCompileInput): CompiledPrompt` 是 T0 的桩，只把描述和补充按顺序拼起来 | 实现真正的编译器，**签名不变**。T3 的构建器和演示后端都调用它。同样的输入必须得到逐字相同的输出，因为提示词哈希靠它判断结果是否「已变更」 |
| `main/prompt/index.ts` | `listTemplates()` 是桩 | 实现模板服务：内置模板加 `<数据目录>/templates/` 下的自定义模板 |
| `client/templates/` | 不存在 | 新建：模板文件和 `README.md`（格式说明） |
| `renderer/src/features/prompt/PromptPanel.tsx` | T1 已画好提示词区的外壳（页签、输入框），用演示数据 | 接上真实数据和交互（见第 4 节） |
| `renderer/src/app/Workbench.tsx` | T1 的「查看最终提示词」「换装模板」「出片模板」弹窗是简单列表 | 换成你的完整组件。Workbench 里只做最小的接线改动 |
| `main/demo/backend.ts` | 演示模式用写死的 `DEMO_TEMPLATES` | 改成调用你的内置模板（授权例外，见第 6 节） |
| `tests/unit/T0-ipc.test.ts` | 里面有一组 `compilePrompt（T0 桩）` 测试 | **允许删除这一组**，由你的测试取代；该文件其余测试不动 |

## 4. 要做的事（补充任务书）

1. **主进程**：按任务书做模板格式、6 种品类组合的换装模板（各含 3 个角度）、3 套出片模板、编译器和模板服务，并加上第 1 节的变化。
2. **契约增补（授权例外）**：模板对话框需要两样东西：
   - 「预览」：用当前任务渲染某个模板，不修改任务；
   - 「另存为自定义模板」「删除自定义模板」。

   契约里现在只有 `templates.list()`，接口由你设计。只允许改这几处：
   - `shared/types.ts` 的「模板（T6）」区块；
   - `shared/ipc.ts` 的 `templates` 命名空间，以及 `IPC` 表里 `templates*` 开头的项；
   - `main/backend.ts` 的 templates 映射；
   - `main/demo/backend.ts` 的 templates 部分。

   每一处改动都要写进报告的「契约变更」一节，合并时由总控逐条审核。
3. **出片设置**（任务书没写，本次补上）：在提示词区或出片模板对话框里提供以下设置，都经 `edit.apply({ type: 'setOutput', patch })`：
   - 尺寸：`OUTPUT_SIZE_PRESETS` 的三个预设，加上自定义宽高；
   - 候选数：1–4，默认 2；
   - 种子：固定或随机，固定时可以改种子值。
4. **界面**：按任务书完成：
   - 「通用」页签：服装描述（双件时 A、B 各一个）和通用补充；
   - 角度页签：角度补充；
   - 「查看最终提示词」：原文，Picture 编号旁显示缩略图和中文标签，可复制；
   - 模板对话框：列表、预览、应用、另存；
   - 会话内撤销和重做（Ctrl+Z / Ctrl+Y）；
   - 在服装描述框右上角给 T10 预留「AI 写描述」「润色」两个按钮的位置（先不可用，悬停提示「需要配置云端服务」）。
   - 文字输入要防抖（约 400 毫秒）后再 `edit.apply`，不要每个按键都写盘。
5. **测试**：
   - 每种品类组合 × 每个角度的快照测试；
   - 语义测试：用连衣裙试跑的服装描述编译正面、侧面、背面，结果要包含试跑提示词里的关键句（身份保留、替换、只取衣服结构、角度句）；
   - 双件时两件衣服的 Picture 编号不串；
   - `consistency` 和 `detail` 角色句；
   - 软提醒的边界：纯英文 13,100 字符、纯中文约 3,200 字符；
   - e2e `tests/e2e/T6-*.spec.ts`：编辑描述 → 预览最终提示词 → 应用模板 → 撤销 → 改出片设置。

## 5. 验收与证据

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退（第 3 节允许删除的那组除外）。
- `evidence/T6/`：
  - 6 种品类组合各一个角度的最终提示词文本；
  - 带一致性参考的背面提示词样例；
  - 界面截图：页签、最终提示词、模板对话框、出片设置。
- 报告写模板格式说明、模板语言的取舍（依据 S3）和「契约变更」清单。

## 6. 边界

| 可以 | 不可以 |
|---|---|
| 改 `main/prompt/**`、`client/templates/**`、`renderer/src/features/prompt/**` | 改 `shared/**` 中模板以外的部分、`store/**`、`comfy/**`、`generation/**`、`preload/**`、`main/index.ts` |
| 例外：第 4 节第 2 条列出的契约和后端位置；`demo/backend.ts` 的 templates 部分；`Workbench.tsx` 的最小接线；删除 `T0-ipc.test.ts` 里的桩测试组 | 改素材区（T2b 在改）、审核区（T7 在改）、连接区（T3 在改） |
| 新增 `tests/unit/T6-*`、`tests/e2e/T6-*`；新增依赖（报告里说明） | 访问网络、调用云端模型（那是 T10 的事） |
