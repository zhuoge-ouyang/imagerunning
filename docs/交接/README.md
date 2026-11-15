# 交接索引

> 更新：2026-11-15。第 1 波已合并：T0、P0-2、T1、T2 第一部分。T3 退回返修。决策 D14 采纳了技术验证的建议。详见文末「变更通知」。
> 每份交接文档开头都有「直接粘贴给执行者的开工指令」，把指令整段复制给对应的模型即可。

## 现在就能开工（第 2 波）

| 优先级 | 任务 | 交给 | 交接文档 | 显卡 | 说明 |
|---|---|---|---|---|---|
| 1 | T1b 界面字号返修 | 任一空闲的 Codex | `docs/交接/Codex-T1b-字号与可读性.md` | 否 | 改动小，但会碰到所有样式文件。请尽快做完，先合并 |
| 2 | T3 返修 + 界面接线 + 真实显卡验证 | 做 T3 的 Codex（沿用 `imagerunning-wt\T3`） | `docs/交接/Codex-T3R-返修与真机验证.md` | **是**（约 10 分钟，已授权） | 释放 8188 视频版显存那一步需要你在场确认 |
| 3 | T2b 返修 + 第二部分（界面接入） | 做 T2 的 Codex | `docs/交接/Codex-T2b-返修与界面接入.md` | 否 | 分 A（返修）、B（界面）两次提交 |
| 4 | T10 云端提示词优化（主进程） | 空闲的 Codex | `docs/交接/Codex-T10-云端提示词优化.md` | 否 | 已按 11-15 的状态更新；真实联调由你自己填 API Key |
| 5 | T6 提示词与模板 | Claude 乙 | `docs/交接/Claude-T6-提示词与模板.md` | 否 | 主进程和界面一起做 |
| 6 | T7 审核、返修与导出 | Claude 甲（做 T1 的会话最合适） | `docs/交接/Claude-T7-审核返修导出.md` | 否 | 完整流程的 e2e 等 T3 合并后补 |

**并行说明**：T1b、T3、T2b、T6、T7 都会改界面，但各管一块：

| 任务 | 管的部分 | 目录 |
|---|---|---|
| T1b | 样式 | 全部样式文件 |
| T3 | 连接区 | `features/connection` |
| T2b | 素材区 | `features/assets` |
| T6 | 提示词区 | `features/prompt` |
| T7 | 审核区 | `features/review` |

`app/Workbench.tsx` 大家都只做最小接线，冲突由总控合并时处理。

同一时间只能有一个任务用显卡（GPU 锁，见 `docs/04-协作规范.md` 第 4 节），这一波只有 T3 要用。

**合并顺序**：谁先完成谁先评审，T1b 优先。

## 后续交接（前置任务完成后由总控补发）

| 任务 | 建议交给 | 开工条件 |
|---|---|---|
| T10 界面部分（「AI 写描述」「润色」按钮与建议对话框） | 做 T10 主进程的 Codex | T6、T10 主进程合并 |
| P0-2 补测 S9c（半身裙） | 总控或 Codex | 你把一张半身裙图放进 `data\samples\skirt\` |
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
