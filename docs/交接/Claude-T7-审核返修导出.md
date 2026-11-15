# 交接给 Claude：T7 审核、返修与导出

> 交接日期：2026-11-15；**同日重新派发**：第一次派发后分支上没有任何提交，请从头开始。`main` 当前为 `8888d80`：T1、T1b（字号）、T2/T2b（素材与界面）、T3（真实生成队列，已能解析一致性参考）、T10（云端优化主进程）都已合并。
> 详细要求以 `docs/任务书/T7-审核返修导出.md` 为准；本文补充决策 D14 带来的变化、实际代码入口和边界。
> 分支 `task/T7-review` 和工作树 `..\imagerunning-wt\T7` 已经建好（还没有提交），直接使用。

## 0. 直接粘贴给执行者的开工指令（Claude 或 Codex 都可以，但必须能操作这台电脑上的仓库）

```text
你是「服装换装工作台」项目任务 T7（审核、返修与导出）的执行者。
第一步（必做）：在本机执行 git -C "D:\yunying_project\aicg学习\imagerunning-wt\T7" status 和 git -C "D:\yunying_project\aicg学习\imagerunning-wt\T7" log --oneline -1，把输出原样贴给我。如果你不能在这台 Windows 电脑上运行命令、读写 D 盘（例如你运行在云端沙箱里），立即停下告诉我，不要在别处干活。第一次派发就是这样落空的：执行者报了完成，本机却没有任何改动。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Claude-T7-审核返修导出.md（本文）、docs/任务书/T7-审核返修导出.md、docs/01-决策记录.md（重点 D6、D10、D14）、docs/03-数据契约.md（第 7、8、9 节）、docs/04-协作规范.md、docs/报告/T1.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
工作树 ..\imagerunning-wt\T7（分支 task/T7-review）已经建好，按本文第 2 节进入并同步到最新 main。只改本文第 6 节允许的文件。不需要显卡。
界面可以先用演示模式（npm run dev:demo）开发；T3 已合并，完整流程的 e2e 用模拟 ComfyUI 跑。
完成后写 docs/报告/T7.md，证据放 evidence/T7/，只提交到你自己的分支。不要合并到 main，也不要合并或改动其他任务的分支，合并由总控负责。最后告诉我「T7 已完成」，并附上 git log --oneline main..task/T7-review 的输出。
```

## 1. 决策 D14 带来的变化

| 项 | 要求 |
|---|---|
| 一致性参考开关（D14 ③） | 侧面、背面的预览卡上加开关「加入已通过的正面成片」：打开时，经 `edit.apply({ type: 'setRefOverrides', angle, overrides })` 在该角度的覆盖列表里加入 `{ op: 'include', key: 'result:front' }`；关闭时移除，其他覆盖项保持不变。正面没有已通过的选中结果时开关禁用；已打开但正面变回未通过时，显示「正面未通过，暂不生效」。悬停说明：「每张约多 10–26 秒，可能带一点背景纹理；适合背面颜色或饰件和正面对不上时返修」 |
| 候选数 | 默认每角度 2 张（`LIMITS.defaultCandidates`）。「重做此图」按任务当前的候选数入队 |
| 成片局部小修 | 不在 M1 范围内（D14 ⑧ 归 M2）。不要做「在成片上局部修改」的入口 |

## 2. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning-wt\T7
git status                  # 必须干净
git merge --ff-only main    # 分支上还没有提交，直接快进到最新 main
cd client
npm ci                      # 必须真实安装，不要用目录联接指向别处的 node_modules（见协作规范第 2 节）
npm run setup:electron      # 慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm test                    # 基线（8888d80）：13 个文件通过、1 个跳过；162 项通过、1 项跳过
npm run test:e2e            # 基线：11 项通过
```

e2e 的证据只在 `UPDATE_EVIDENCE=1` 时写进 `evidence/`，平时写到 `client/test-results/`（D15）。

## 3. 代码现状

| 位置 | 现状 | 你要做的 |
|---|---|---|
| `main/export/index.ts` | `run(projectId, request)` 返回 `NOT_IMPLEMENTED`；`openFolder(dir)` 已可用 | 实现导出，**导出名和签名不变** |
| `renderer/src/features/review/PreviewCard.tsx` | T1 已做好卡片外壳：候选圆点、通过、重做、取消、进度、「参考已变更」提示 | 补全任务书第 1 条的交互和标记，加上第 1 节的一致性参考开关 |
| `renderer/src/features/review/Comparison.tsx` | T1 的对照视图外壳；「滑块对比」按钮目前禁用；审核清单只读 | 做成任务书第 3 条的全屏对照 |
| `renderer/src/app/Workbench.tsx` | 底部「导出 PNG」按钮和生成主按钮已接好（主按钮的文案按 `Readiness` 显示） | 接上导出对话框，只做最小的接线改动 |
| 演示模式 | `npm run dev:demo`：样例任务里有已通过、待审核、生成中等状态；「状态预览」菜单能切换场景，模拟生成约 3 秒出结果 | 用来开发和截图。演示后端归总控管，需要新场景时写进报告，或请用户转告总控 |

## 4. 要做的事（补充任务书）

1. **导出**：按任务书和契约第 9 节实现：
   - 文件名规则、重名依次加 `_2`、`_3`、绝不覆盖；
   - 只导出已通过的（`allowUnapproved` 例外）；
   - `keepMetadata` 为 true 时保留 ComfyUI 生成参数（D6 默认保留），为 false 时去掉；
   - 三视图拼板；
   - 写入 `ExportRecord`，记住 `export.lastDir`；
   - 错误码 `EXPORT_NOTHING`、`EXPORT_IO`。
2. **审核界面**：按任务书第 1–5 条完成：
   - 预览卡交互，快捷键 A 通过、R 重做；
   - 版本历史抽屉；
   - 全屏对照（空格打开）：2–4 栏、同步缩放平移、滑块对比、左右键切换角度、审核清单写进 `checklist`；
   - 导出对话框；
   - 完成通知：窗口不在前台时，用界面进程的 HTML5 `Notification`，不需要改主进程。
3. **快捷键**不能和 T6 的撤销重做（Ctrl+Z / Ctrl+Y）冲突；在输入框里输入时，单键快捷键不生效。
4. **测试**：
   - 导出单测：命名、冲突加后缀、非法字符、只导出已通过、`allowUnapproved`、元数据保留与去除（检查 PNG 文本块）、拼板尺寸。
   - e2e `tests/e2e/T7-*.spec.ts`：
     - 先用演示模式覆盖界面交互：切候选 → 通过 → 另一角度需返修（写备注）→ 一致性开关 → 全屏对照与滑块 → 导出到临时目录 → 检查文件名和重名后缀；
     - 再写一条真实模式加模拟 ComfyUI 的完整流程（起服务的方式参考 `tests/e2e/T3-ui.spec.mts`）：生成 2 张候选 → 切换 → 通过 → 另一角度需返修 → 重做 → 导出。

## 5. 验收与证据

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退。
- `evidence/T7/`：卡片各状态（含一致性开关的三种状态）、历史抽屉、对照的同步缩放与滑块模式、导出对话框、导出结果的文件列表。
- 报告写清对照视图用了什么实现方式：自写，或第三方库（第三方库列入新增依赖）。

## 6. 边界

| 可以 | 不可以 |
|---|---|
| 改 `main/export/**`、`renderer/src/features/review/**` | 改 `shared/**`（契约问题写进报告，由总控改）、`store/**`、`comfy/**`、`generation/**`、`demo/**`、`preload/**`、`main/index.ts` |
| `app/Workbench.tsx` 的最小接线，以及导出对话框需要的新组件（放在 `features/review/` 下） | 改提示词区（T6 在改）、素材区（T2b 在改）、连接区（T3 在改） |
| 新增 `tests/unit/T7-*`、`tests/e2e/T7-*`；新增依赖（报告里说明） | 改其他任务的测试 |
