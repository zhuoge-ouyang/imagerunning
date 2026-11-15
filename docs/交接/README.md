# 交接索引

> **总控换新会话：从 `docs/交接/总控交接-新会话.md` 开始读。**
> 更新：2026-11-15 晚。M1 除 T10c（界面接入，交接已写好、尚未开工）和 T8（打包与真实验收）外全部合并。画质实验 P0-3 的结论与建议见 `docs/报告/P0-3.md`，建议待用户确认。详见下文和「变更通知」。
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
| **T10c 云端优化·界面接入** | Codex（做 T10 的会话最合适） | `Codex-T10c-界面接入.md` | 否 | **现在发**。「AI 写描述」「润色」、上传同意、建议对话框；合并后你可以用真实 Key 联调 |
| T8 打包与真实验收 | Codex | 待写 | **是** | T10c 合并后由总控补发交接 |

**真机检查工具**（总控，2026-11-15）：`client/tests/e2e/T6-real-check.spec.mts`，设置 `STUDIO_REAL_COMFY=1` 后运行，会走完整的真实生成链路，用试跑连衣裙出三视图并与试跑成片对照，结果写入 `evidence/T6/real-template-check.*`。平时自动跳过。T8 可以复用。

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
| M2：T4、T5、T9 | 待定 | M1 验收后 |

## 完成一个任务之后

执行者会告诉你「<编号> 已完成，报告在 docs/报告/<编号>.md」。你转告总控（本会话）后，总控评审代码和证据：

- 通过：合并到 `main`，并通知其他进行中的任务执行 `git rebase main`；
- 不通过：写评审意见（或返修交接文档），退回修改。

## 变更通知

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
