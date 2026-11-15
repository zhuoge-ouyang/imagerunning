# 交接索引

> **总控换新会话：从 `docs/交接/总控交接-新会话.md` 开始读。**
> 更新：2026-11-16 凌晨。**现在并行发 T8（打包与真实验收）和 T6c（提示词区可读性与量化提醒）**，交接文档已写好，见下表。用户反馈成片版型、长度和颜色不对，总控做了 P0-5（`docs/报告/P0-5.md`）：量化描述能约束长度和版型，颜色要靠色值识别和校色。用户确认「全做」（D24），颜色以参考图背景视为纯白后识别的色值为准（D25，新任务 T11）。T8 之后依次是 T2c、T10d（含 AI 审图）、T11。契约改动 `79dc081`，决策与报告 `d108f38`。以下为此前的更新记录：**M1 只剩 T8（打包与真实验收）**：T10c（`5e91fb7`）、T6b（`ea51dea`）已评审合并，两者从界面引用主进程模块的问题已由总控整改到 `shared/rules.ts`。T8 开工前的真机检查 P0-4 已完成（`docs/报告/P0-4.md`），第 5–8 项安排见决策 D19。下一步总控写 T8 交接。以下为此前的更新记录：M1 除 T10c、T6b、T8 外全部合并。画质实验 P0-3 的建议已确认为决策 D17：默认出片改为 3:4 的 1344×1792、服装描述分节、服装参考清晰度提醒；D18 追加模特底图比例提醒，并入 T6b。契约改动已提交（`dfe3cce`、`2b4f5c7`）。**T6b 已开工；T10c 交给做过 T10 的 Codex 会话**；T8 等两者合并后由总控补交接。旧工作树已清理，只留 T10（T10c 可复用）。详见下文和「变更通知」。
> 每份交接文档开头都有「直接粘贴给执行者的开工指令」，把指令整段复制给对应的模型即可。

## 第 2 波状态

| 任务 | 状态 | 交接文档 | 说明 |
|---|---|---|---|
| T1b 界面字号返修 | ✅ 已合并（`d827dc9`），评审合格 | `Codex-T1b-字号与可读性.md` | 19 处样本与设计稿相差 0–1 像素 |
| T3 返修 + 界面接线 + 真机验证 | ✅ 已合并（`c1afb21`），小修见 T3c | `Codex-T3R-返修与真机验证.md` | 真机 5 次生成已完成；8188 未开，显存释放未实测 |
| T2b 返修 + 界面接入 | ✅ 已合并（`8888d80`） | `Codex-T2b-返修与界面接入.md` | 编辑延迟 320 → 9 毫秒 |
| T10 云端优化（主进程） | ✅ 已合并（`a475f98`），小修见 T10b | `Codex-T10-云端提示词优化.md` | 只用本机假服务器测过，真实联调待你填 Key |
| **T6 提示词与模板** | ❌ 没有任何提交 → **重新派发** | `Claude-T6-提示词与模板.md`（已改为重新派发版） | 主进程和界面一起做 |
| **T7 审核、返修与导出** | ❌ 没有任何提交 → **重新派发** | `Claude-T7-审核返修导出.md`（已改为重新派发版） | T3 已合并，完整流程的 e2e 可以直接做 |

## 现在要发的任务

| 任务 | 交给 | 交接文档 | 显卡 | 说明 |
|---|---|---|---|---|
| T6 提示词与模板（重新派发） | Claude（开新会话） | `Claude-T6-提示词与模板.md` | 否 | ✅ 已合并（2026-11-15，评审通过，单测 214 项、e2e 15/15） |
| T7 审核、返修与导出（重新派发） | Claude（开新会话） | `Claude-T7-审核返修导出.md` | 否 | ✅ 已合并（2026-11-15，评审通过；与 T6 的 `Workbench.tsx` 冲突由总控解决；单测 221 项、e2e 17/17） |
| T3c 显存处理小修 | 做 T3 的 Codex | `Codex-T3c-显存处理小修.md` | 否 | ✅ 已合并（2026-11-15，评审通过，单测 188 项通过） |
| T10b 云端优化错误映射小修 | 做 T10 的 Codex | `Codex-T10b-错误映射小修.md` | 否 | ✅ 已合并（2026-11-15，评审通过，单测 181 项通过） |
| **T10c 云端优化·界面接入** | Codex（做 T10 的会话最合适） | `Codex-T10c-界面接入.md` | 否 | ✅ 已合并（`5e91fb7`，2026-11-15，评审通过；单测 225 项、e2e 18 项通过）。「AI 写描述」「润色」（按 D17 分节输出）、上传同意、建议对话框；现在可以用真实 Key 联调，步骤见 `docs/报告/T10.md` 末尾 |
| **T6b 画质引导** | Codex（开新会话） | `Codex-T6b-画质引导.md` | 否 | ✅ 已合并（`ea51dea`，2026-11-15，评审通过；单测 235 项、e2e 18 项通过；与 T10c 的 `PromptPanel.tsx` 冲突由总控解决）。描述框分节提示与软提醒、出片尺寸提醒、服装参考清晰度提醒（D17），以及开工后追加的模特底图比例提醒（D18，执行者需 `git rebase main`）。与 T10c 都会改 `PromptPanel.tsx`，冲突由总控合并时处理 |
| **T8 打包与真实验收** | Codex（开新会话） | `Codex-T8-打包与真实验收.md` | **是**（真实验收阶段） | **现在发**。安装包、首次启动向导、启动流程、日志、关于、移机说明和使用说明；三组素材真实验收（都用 3:4 模特底图和量化描述）；关闭 8189、释放 8188 显存这两项必须用户在场并当面确认（D19 ①）；用户验收清单在交接第 5 节。顺带排查 `npm run dev` 打不开 |
| **T6c 提示词区可读性与量化提醒** | Codex（开新会话） | `Codex-T6c-提示词区可读性与量化提醒.md` | 否 | **现在发，与 T8 并行**（D23）。提示词区加高、放大编辑、提醒不挡输入；描述量化提醒（长度、腰线、蓬度、颜色，D24 ①）；素材要求提示（D24 ⑤）；审核卡片上的角度开关。与 T8 都可能碰 `app/Workbench.tsx`，冲突由总控合并时处理 |

**真机检查工具**（总控，2026-11-15）：`client/tests/e2e/T6-real-check.spec.mts`，设置 `STUDIO_REAL_COMFY=1` 后运行，会走完整的真实生成链路，用试跑连衣裙出三视图并与试跑成片对照，结果写入 `evidence/T6/real-template-check.*`。平时自动跳过。T8 可以复用。

另有 `client/tests/e2e/P04-real-check.spec.mts`（P0-4）：同时设置 `STUDIO_REAL_COMFY=1` 和 `STUDIO_P04_CHECK=1` 后运行，用新的 3:4 模特底图和新连衣裙，按默认 1344×1792 出正面 2 张，结果写入 `evidence/P0-4/`。加 `STUDIO_P04_VARIANT=split` 会去掉描述里只在背面可见的闭合件一行。两个工具都要持 GPU 锁。

它们报完成时会附上 `git log --oneline main..<分支>`，输出为空就说明什么都没做。T3c 与 T7 都会碰 `Workbench.tsx`，冲突由总控合并时处理。

**已知偶发失败**（2026-11-15）：多个执行者同时在本机编译、跑测试，加上 Codex 操控桌面时，`T2-assets-ui` 的批量拖放用例和 `T3-ui` 的显存确认用例各偶发失败过一次（启动时连接检查超时，或找不到元素），单独重跑都通过。合并 T7 后机器空闲时完整复验：e2e 17/17 全部通过，偶发失败来自并行负载。以后多个执行者同时工作时，单项失败先单独重跑确认；在空闲机器上也失败才算缺陷。

**所有执行者都不要自己合并到 `main`**，合并由总控评审后做（协作规范第 2 节）。

**并行说明**：T1b、T3、T2b、T6、T7 都会改界面，但各管一块：

| 任务 | 管的部分 | 目录 |
|---|---|---|
| T1b | 样式 | 全部样式文件 |
| T3 | 连接区 | `features/connection` |
| T2b | 素材区 | `features/assets` |
| T6 | 提示词区 | `features/prompt` |
| T7 | 审核区 | `features/review` |

`app/Workbench.tsx` 大家都只做最小接线，冲突由总控合并时处理。

同一时间只能有一个任务用显卡（GPU 锁，见 `docs/04-协作规范.md` 第 4 节）。

## 后续交接（前置任务完成后由总控补发）

| 任务 | 建议交给 | 开工条件 |
|---|---|---|
| T10 界面部分（「AI 写描述」「润色」按钮与建议对话框） | 做 T10 主进程的 Codex | T6、T10 主进程合并 |
| T8 打包与真实验收 | Codex | M1 其余任务全部合并 |
| T2c 导入时按文件名识别角度（决策 D21） | Codex | T8 合并后；规则见 D21，主要改 `features/assets/placement.ts` 及其测试 |
| T10d AI 描述加强、按角度写描述、AI 审图（决策 D22、D23、D24 ①③） | 做过 T10 的 Codex | T8 合并后。内容：① 缺图角度的文字描述由 AI 生成；② 视角专属细节单列（R-2）和缺节提醒文案（R-1 的界面部分）；③「AI 写描述」「润色」加强 4 条（术语表、范例、视角分开、可选自检），并按量化写法输出；④ AI 审图（提前到 M1）。总控派发前补契约：按角度写描述、审图两个接口。「闭合件」填写要点已改（`79dc081`） |
| T11 服装色值识别、色差检测与校色（决策 D25） | 待定 | T10d 合并后。做法和可行性见 `docs/报告/P0-5.md` 与 `spike/color/`；总控派发前补契约（目标色、色差结果、校色接口）。首版只处理单一主色的服装 |
| M2：T4、T5、T9 | 待定 | M1 验收后 |

## 以后再做（用户已决定暂缓）

| 事项 | 说明 |
|---|---|
| 4K 放大（P0-3 Q-4） | 以后需要再做。要先选定保留纹理的放大模型；涉及契约 `OutputSettings` 和 T3 工作流 |

## 完成一个任务之后

执行者会告诉你「<编号> 已完成，报告在 docs/报告/<编号>.md」。你转告总控（本会话）后，总控评审代码和证据：

- 通过：合并到 `main`，并通知其他进行中的任务执行 `git rebase main`；
- 不通过：写评审意见（或返修交接文档），退回修改。

## 变更通知

### 2026-11-16 · P0-5 与决策 D20–D26；为 T8 预留契约；测试与日常使用分开设置目录

`main` 上的改动：

- **契约（`79dc081`）**：
  - `OPTIMIZER_PRESETS` 新增「DeepSeek（官方）」（D20）；
  - `GARMENT_DESCRIPTION_SECTIONS` 各节的 `hint` 按量化写法改写，「闭合件」只写正面可见（D24 ①、R-1）；
  - 新增 `AppSettings.ui.setupDone`、`AppInfo.logDir`、`app.openLogDir()`（暂报 `NOT_IMPLEMENTED`，由 T8 实现）。
- **设置目录（D26）**：
  - 未打包运行时可用 `STUDIO_USER_DATA_DIR` 指定 userData；
  - 用户日常用根目录的 `启动工作台.cmd` 启动，设置在 `client\.user-userdata`；
  - e2e 和 `npm run dev` 仍用 `client\.dev-userdata`。
  - 起因：用户配好云端服务后，T1、T6 两项 e2e 读到同一份设置而失败。
- **P0-5（`d108f38`）**：
  - 报告；
  - 证据：`evidence/P0-4` 的 fit 两组、`evidence/P0-5`；
  - 色值与校色脚本 `spike/color/`。
- **检查结果**：类型检查通过；单测 239 项通过、1 项跳过；e2e 19 项通过、3 项跳过。

对进行中任务的影响：目前没有进行中的任务。T8、T6c 从当前 `main` 开工。

### 2026-11-15 · T10c、T6b 合并；共用纯函数挪入 `shared/rules.ts`

`main` 上的改动：

- 合并 T10c（`5e91fb7`）和 T6b（`ea51dea`）。两者都在各自工作树里通过类型检查、单测和 e2e。`PromptPanel.tsx` 的冲突由总控解决：两边的引用都保留，描述框取值统一用 T10c 的 `text`，保留 T6b 的填写提示组件。
- 总控整改：T10c、T6b 都从界面直接引用了主进程模块（`main/optimizer/references.ts`、`main/store/readiness.ts`）。这几个纯函数已原样挪进契约新文件 `client/src/shared/rules.ts`，包括 `garmentImageReferences`、`viewImage`、`usableImage`、`referenceResolutionWarning`、`aspectMismatchWarning`。主进程、界面和测试都改为从 `@shared/rules` 引用，`main/optimizer/references.ts` 已删除。
- 协作规范第 3 节补一条：界面代码不得 import `client/src/main/**`，需要共用的纯函数由总控放进 `shared/rules.ts`。数据契约第 1 节同步。

对进行中任务的影响：目前没有进行中的任务。以后的任务从这个 `main` 开工即可。

### 2026-11-15 · 决策 D18：模特底图比例提醒（更正 D17 ⑥）；旧工作树清理

`main` 上的改动（`2b4f5c7`）：新增提醒码 `ASPECT_MISMATCH` 和常量 `LIMITS.aspectTolerance`（0.03）。只加了类型和常量，运行行为不变。检查结果：类型检查通过，单测 221 项通过、1 项跳过。

对进行中任务的影响：

| 任务 | 影响 | 要做的事 |
|---|---|---|
| T6b（已开工） | 交接新增第 3.5 节「模特底图比例提醒」 | 在工作树里 `git rebase main`，按第 3.5 节一起做 |
| T10c | 无 | 从当前 `main` 开工即可 |

旧工作树清理：已删除 T10b、T1b、T2b、T3、T3c、T6、T7 的工作树，分支保留；T10 的工作树留给 T10c 复用；Codex 的快照工作树不动。删除前确认过：都没有未提交的改动，没有目录联接，也没有进程在用。删除后主仓库依赖完好，类型检查通过。

### 2026-11-15 · 决策 D17：默认出片 3:4、服装描述分节、服装参考清晰度

`main` 上的改动（`dfe3cce`）：

- 常量：
  - `DEFAULT_OUTPUT_SIZE`（1344×1792）；
  - `OUTPUT_SIZE_PRESETS` 改为「3:4 · 1344×1792（推荐）」「3:4 快速预览 · 768×1024」「跟随模特底图」，推荐项 id 为 `standard`；
  - `LIMITS.outputSoftPixels`、`LIMITS.garmentLowResLongEdge`、`LIMITS.garmentRecommendedLongEdge`；
  - `GARMENT_DESCRIPTION_SECTIONS`。
- 新任务和三个内置出片模板默认 1344×1792；已有任务的出片设置不变。
- 测试：T0-ipc、T6-templates 的默认尺寸断言和 T6-prompt e2e 的预设 id 随之修改。检查结果：类型检查通过，单测 221 项通过、1 项跳过，e2e 17 项通过、2 项跳过。

对进行中任务的影响：目前没有进行中的任务。T10c 交接已并入分节输出（第 3 节第 9 条）并改正基线；新增 T6b 交接。两者都从当前 `main` 开工。

### 2026-11-15 · 第 1 波合并、决策 D14、损坏任务契约

`main` 上的改动：

- 合并 P0-2（`a327dc5`）、T2 第一部分（`ba996b8`）、T1（`1e353c5`）。
- 契约（`8d2b277`）：
  - 新增 `DamagedProject`、`projects.listDamaged()`、`projects.restoreBackup(id)`；
  - `ProjectStore` 新增 `listDamaged()`、`restoreFromBackup(id)`；
  - 文件存储的 `listDamaged` 暂时返回 `NOT_IMPLEMENTED`，由 T2b 实现。
- 常量：
  - `OUTPUT_SIZE_PRESETS`、`LIMITS.promptSoftLength`、`LIMITS.promptCjkWeight`（`e52670a`）；
  - `LIMITS.maxImportBytes`、`LIMITS.maxImportPixels`（随本索引一同提交）。
- 演示模式：就绪检查改用 T2 的 `store/readiness.ts`；演示素材改用每个进程独占的临时目录，多个工作树可以同时跑演示。
- e2e 约定：只有设置 `UPDATE_EVIDENCE=1` 时才改写 `evidence/`，平时写到 `client/test-results/`。

对进行中任务的影响：

| 任务 | 影响 | 要做的事 |
|---|---|---|
| T3（返修中） | 有：就绪检查要改用 T2 版；假存储要补两个方法 | 按 `Codex-T3R-返修与真机验证.md` 第 1 节 rebase 并处理 |
| T10（若已开工） | 无破坏性变化；T2 已合并，真实存储可以用了 | 执行 `git rebase main` |

### 2026-11-14 · 决策 D13：云端提示词优化改为多服务配置（先接 ChatGPT）

`main` 上的改动：

- 契约 `AppSettings.optimizer` 改为 `{ profiles, activeProfileId, proxy, maxImageEdge, timeoutSec }`；
- `settings.setOptimizerKey(profileId, key)` 增加了第一个参数；
- 新增 `optimizer.listModels(profileId)`；`optimizer.test(profileId?)` 可以指定配置；
- 新增错误码 `OPTIMIZER_NETWORK`、`OPTIMIZER_MODEL`、`OPTIMIZER_KIND_UNSUPPORTED`；
- 新增常量 `OPTIMIZER_PRESETS`、`OPTIMIZER_ENABLED_KINDS`。

（当时进行中的 T1、T2、T3 均已 rebase 并处理完毕。）
