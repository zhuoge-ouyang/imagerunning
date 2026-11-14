# 交接索引

> 更新：2026-11-14。T0 工程骨架已合并；之后 `main` 又加了决策 D13 的契约更新（云端提示词优化改为多服务配置，先接 ChatGPT），见文末「变更通知」。
> 每份交接文档开头都有「直接粘贴给执行者的开工指令」。把指令整段复制给对应的模型即可。

## 现在就能开工

| 优先级 | 任务 | 交给 | 交接文档 | 显卡 | 说明 |
|---|---|---|---|---|---|
| 1 | P0-2 技术验证 | Codex 甲 | `docs/交接/Codex-P0-2-技术验证.md` | **独占** | 不依赖应用代码；结论影响 M1 默认参数和 M2 方案。开跑前准备好一张半身裙图（见文档 S9c） |
| 2 | T2 任务与素材（第一部分：主进程） | Codex 乙 | `docs/交接/Codex-T2-任务与素材.md` | 否 | 真实模式下的任务存储与素材导入 |
| 3 | T1 界面外壳 | Claude 甲 | `docs/交接/Claude-T1-界面外壳.md` | 否 | 用演示模式开发，不依赖 T2、T3 |
| 4 | T3 ComfyUI 集成（主进程） | Codex 甲（P0-2 之后接着做）或 Codex 丙 | `docs/交接/Codex-T3-ComfyUI集成.md` | 仅最后的验证阶段 | 用模拟 ComfyUI 开发；真实显卡验证要等 P0-2 释放 GPU 锁 |
| 5 | T10 云端提示词优化（主进程，先接 ChatGPT） | 有空闲的 Codex（建议 Codex 乙做完 T2 后接着做） | `docs/交接/Codex-T10-云端提示词优化.md` | 否 | 自动化测试只用本地假服务器；真实联调由你自己填 API Key 操作 |

同一时间只能有一个任务用显卡（GPU 锁，见 `docs/04-协作规范.md` 第 4 节）。上表只有 P0-2 和 T3 的最后一步需要显卡，T3 的真实验证排在 P0-2 之后，两者不会冲突。

## 后续交接（前置任务完成后由总控补发交接文档）

| 任务 | 建议交给 | 开工条件 |
|---|---|---|
| T2 第二部分（界面接入：拖拽、粘贴、右键菜单） | Codex 乙 | T1 合并 |
| T3 界面部分（显存确认框、连接设置） | 做 T3 的 Codex | T1 合并 |
| T6 提示词与模板 | Claude 乙 | 主进程部分现在就能开始；界面部分要等 T1 合并 |
| T7 审核、返修与导出 | Claude 甲 | T1 合并 |
| T10 界面部分（服务配置、AI 写描述） | 做 T10 主进程的 Codex | T1、T6 合并 |
| T8 打包与真实验收 | Codex 甲 | M1 其余任务全部合并 |
| M2：T4、T5、T9 | 待定 | P0-2 有结论之后 |

## 完成一个任务之后

执行者会告诉你「<编号> 已完成，报告在 docs/报告/<编号>.md」。你转告总控（本会话）后，总控评审代码和证据：

- 通过：合并到 `main`，并通知其他进行中的任务执行 `git rebase main`；
- 不通过：写 `docs/报告/<编号>-评审.md`，退回修改。

## 变更通知

### 2026-11-14 · 决策 D13：云端提示词优化改为多服务配置（先接 ChatGPT）

`main` 上的改动：

- 契约 `AppSettings.optimizer` 改为 `{ profiles, activeProfileId, proxy, maxImageEdge, timeoutSec }`；
- `settings.setOptimizerKey(profileId, key)` 增加了第一个参数；
- 新增 `optimizer.listModels(profileId)`；`optimizer.test(profileId?)` 可以指定配置；
- 新增错误码 `OPTIMIZER_NETWORK`、`OPTIMIZER_MODEL`、`OPTIMIZER_KIND_UNSUPPORTED`；
- 新增常量 `OPTIMIZER_PRESETS`、`OPTIMIZER_ENABLED_KINDS`。

对进行中任务的影响：

| 任务 | 影响 | 要做的事 |
|---|---|---|
| T1 界面外壳 | **有**：全局设置弹窗的「提示词优化」一组要按新结构画（见 `Claude-T1-界面外壳.md` 第 7 节） | 尽快在工作树里执行 `git rebase main`，改正类型检查报出的地方 |
| T2、T3 | 无（它们不用 optimizer 设置） | 方便时执行 `git rebase main` |
| P0-2 | 无 | 不用管 |
