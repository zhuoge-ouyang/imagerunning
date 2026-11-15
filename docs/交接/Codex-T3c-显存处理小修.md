# 交接给 Codex：T3c 显存处理小修

> 交接日期：2026-11-15。`main` 当前不早于 `182dc7c`，T3 返修已合并（`c1afb21`）。
> 总控事后评审 T3R 的结论：主体合格，真机验证可信。剩下 3 处要修，改动都在显存处理和报告里，工作量小。
> 新开分支 `task/T3c-gpu-fixes`，工作树 `..\imagerunning-wt\T3c`。也可以复用原来的 `..\imagerunning-wt\T3`：先 `git switch -c task/T3c-gpu-fixes main`。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T3c（显存处理小修）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程）。
先阅读：docs/交接/Codex-T3c-显存处理小修.md（本文）、docs/01-决策记录.md 的 D7 与 D16、docs/04-协作规范.md（第 2 节新增的两条规矩）。
按本文第 1 节准备工作树。只改本文第 3 节允许的文件。不需要显卡。
完成后在 docs/报告/T3.md 末尾追加「T3c 小修」一节，只提交到你自己的分支。不要合并到 main，也不要合并或改动其他任务的分支，合并由总控负责。
最后告诉我「T3c 已完成」，并附上 git log --oneline main..task/T3c-gpu-fixes 的输出。
```

## 1. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T3c -b task/T3c-gpu-fixes main
cd ..\imagerunning-wt\T3c\client
npm ci                      # 必须真实安装，不要用目录联接指向别处的 node_modules
npm run setup:electron
npm run typecheck
npm test                    # 基线：162 项通过、1 项跳过
npm run test:e2e            # 基线：11 项通过
```

## 2. 要修的问题

| 编号 | 问题 | 位置 | 要求 |
|---|---|---|---|
| G1 | **显存扫描没有降级**：`nvidia-smi` 或 `netstat` 任何一个失败，整个扫描就报 `GPU_SCAN_FAILED`，连不依赖它们的 8188 端口检测也一起丢了。本机在某些环境下 `nvidia-smi` 会报「Failed to initialize NVML: Unknown Error」 | `main/comfy/gpu.ts` 的 `scanGpu` | `nvidia-smi` 失败：计算进程列表按空处理，端口上的 ComfyUI 照常列出，`vramUsedMB` 为 null。`netstat` 失败：`pid` 为 null，此时只能「释放显存」，不能「关闭进程」。三项都失败时才报 `GPU_SCAN_FAILED`。不改契约。补单测：分别注入 `nvidia-smi` 失败、`netstat` 失败、两者都失败 |
| G2 | **真实模式下不能关闭进程**：显存确认框的「关闭所选进程」只在演示模式可用（`GpuDialog.tsx:34` 的 `!demo`、`Workbench.tsx` 的 `if (!demo && mode === 'close') return`）。用户的原始要求是「可以关闭其他占用显存的进程，关闭前给我确认」（D7），现在做不到 | `features/connection/GpuDialog.tsx`、`app/Workbench.tsx` 里 `releaseGpu` 那一行 | 真实模式开放「关闭所选进程」，保留现有的两步确认（先点「关闭所选进程」，再点「确认关闭所选进程」），并显示「关闭进程会中断该进程正在执行的作业」。只对有 `pid` 的占用者可用；`pid` 为 null 时按钮禁用，悬停说明原因。主进程那边 `confirmed: true` 的检查和「不关自己、不关本软件启动的 ComfyUI」的保护保持不变。测试：单测覆盖关闭路径（参数校验、拒绝关闭自己和本软件启动的 ComfyUI、用假的 `taskkill` 检查调用参数）；e2e 在 `T3-ui.spec.mts` 里验证真实模式下两步确认的界面流程，可以停在最终确认前，或用测试专用的注入点替换 `taskkill`。任何测试都不能真的结束进程 |
| G3 | **报告前后矛盾**：`docs/报告/T3.md` 前半部分的「已知问题」仍写着「实机验收尚未启动」「成片一致性参考属于 M2」，后面的返修一节已推翻这些说法 | `docs/报告/T3.md` | 在前半部分把这些过时的句子划掉或改写，注明以返修一节为准 |

## 3. 边界

| 可以 | 不可以 |
|---|---|
| 改 `main/comfy/gpu.ts`、`main/comfy/index.ts`；`renderer/src/features/connection/**`；`app/Workbench.tsx` 里 `releaseGpu` 那一处 | 改 `shared/**`、`store/**`、`generation/**`、`main/index.ts`、`preload/**` |
| 新增或修改 `tests/unit/T3-*`、`tests/e2e/T3-*` | 任何情况下真的结束进程（测试一律用假的 `taskkill`）；改动 `tools/` |
