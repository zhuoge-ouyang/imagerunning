# 交接给 Codex：T1b 界面字号与可读性返修

> 交接日期：2026-11-15。`main` 当前为 `e52670a`，T1 界面外壳已合并（`1e353c5`）。
> 评审结论：T1 的功能和结构都合格，**问题只有一个：字号整体比设计稿小一圈**，可读性差。本任务只调排版，不改功能。
> 这次改动会碰到所有界面样式文件，而 T2b、T6、T7 也在并行改界面，所以**请尽快完成**，好让它先合并，减少冲突。
> 新开分支 `task/T1b-typography`，工作树 `..\imagerunning-wt\T1b`。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T1b（界面字号与可读性返修）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先阅读：docs/交接/Codex-T1b-字号与可读性.md（本文）、docs/04-协作规范.md、docs/报告/T1.md，看 docs/design/workbench.png、docs/design/model-settings.png（设计稿）和 evidence/T1/workbench-comparison.png、evidence/T1/settings-comparison.png（左为设计稿、右为现状）。
按本文第 1 节建立工作树 ..\imagerunning-wt\T1b（分支 task/T1b-typography）。
只改 client/src/renderer/src/**/*.css 和 *.module.css；确有必要时才改 .tsx 里的 className，不改任何逻辑。不需要显卡。
完成后写 docs/报告/T1b.md，提交到你的分支，然后告诉我「T1b 已完成」。
```

## 1. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T1b -b task/T1b-typography main
cd ..\imagerunning-wt\T1b\client
npm install
npm run setup:electron      # 慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm run test:e2e            # 基线：6 项通过
```

## 2. 要做的事

1. **建立字号刻度**：在 `styles/tokens.css` 里定义一组字号变量，例如 `--fs-caption`、`--fs-body`、`--fs-label`、`--fs-title`、`--fs-heading`、`--fs-display`，配套行高。现在有 25 处写死的 `font-size`，分散在 8 个样式文件里（`tokens.css`、`layout/workbench.module.css`、`features/review/review.module.css`、`features/prompt/prompt.module.css`、`features/optimizer/optimizer.module.css`、`components/controls.module.css`、`features/assets/assets.module.css`、`app/dialogs.module.css`），全部改成引用变量。
2. **对照设计稿定值**：
   - 用 T1 的 e2e 在 1487×1058、100% 缩放下截图；
   - 在设计稿和截图里裁同一处文字比较字高：任务名、区块标题（如「参考图」）、正文标签、按钮文字、徽标、提示小字；
   - 各级字号与设计稿相差不超过 1 像素；
   - 次要文字不小于 13 像素。
3. **间距随字号调整**：按钮高度、行高、卡片内边距要跟着放大，避免文字挤压或被截断。
4. **不能破坏布局**：`T1-workbench.spec.ts` 已经覆盖 1280×800 @100%、1487×1058 @125% 和 @150% 三种窗口，所有场景都不能出现文字截断、溢出、重叠或滚动条异常。必要时用 `clamp()`，但最小值不低于第 2 点的下限。

## 3. 验收与证据

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过；断言不放宽。
- 用 `UPDATE_EVIDENCE=1 npm run test:e2e` 更新 `evidence/T1/` 下的截图，重点是 `workbench-comparison.png`、`settings-comparison.png` 和三种窗口的截图。
- 报告附一张表：各级字号的旧值、新值，以及设计稿里量到的值。

## 4. 边界

| 可以 | 不可以 |
|---|---|
| 改 `client/src/renderer/src/**` 下的 `.css`；必要时改 `.tsx` 的 className | 改组件逻辑、文案、交互；改 `main/**`、`shared/**`、`preload/**` |
| 用 `UPDATE_EVIDENCE=1` 更新 `evidence/T1/` 的截图 | 改测试断言（截图路径之外） |
