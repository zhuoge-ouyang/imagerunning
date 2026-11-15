# 交接给 Codex：T2b 任务与素材（返修 + 第二部分：界面接入）

> 交接日期：2026-11-15。`main` 当前为 `e52670a`。T2 第一部分已合并（`ba996b8`），T1 界面外壳已合并（`1e353c5`）。
> 本任务分两段，**在同一分支上分两次提交**：
> - A 段：返修第一部分评审提出的问题（主进程）；
> - B 段：任务书第二部分的界面接入，外加「损坏任务」的界面入口。
>
> 新开分支 `task/T2b-assets-ui`，工作树 `..\imagerunning-wt\T2b`。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T2b（任务与素材：返修 + 界面接入）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Codex-T2b-返修与界面接入.md（本文）、docs/任务书/T2-任务与素材.md（第二部分）、docs/01-决策记录.md 的 D14/D15、docs/03-数据契约.md（第 3 节含新增的「损坏的任务」）、docs/04-协作规范.md、docs/报告/T2.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
按本文第 1 节建立工作树 ..\imagerunning-wt\T2b（分支 task/T2b-assets-ui）。
先做 A 段（主进程返修）并提交一次，再做 B 段（界面接入）并提交一次。只改本文第 5 节允许的文件。不需要显卡。
完成后写 docs/报告/T2b.md，证据放 evidence/T2b/，然后告诉我「T2b 已完成」。
```

## 1. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T2b -b task/T2b-assets-ui main
cd ..\imagerunning-wt\T2b\client
npm install
npm run setup:electron      # 慢的话先执行 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run typecheck
npm test                    # 基线：5 个文件、78 项通过
npm run test:e2e            # 基线：6 项通过
```

e2e 的证据只在 `UPDATE_EVIDENCE=1` 时写进 `evidence/`，平时写到 `client/test-results/`（D15）。新写的 e2e 也照此办理，提交证据前用 `UPDATE_EVIDENCE=1` 跑一次。

## 2. A 段：返修（`client/src/main/store/**`）

| 编号 | 问题 | 要求与验收 |
|---|---|---|
| A1 | **每次编辑至少等 300 毫秒**：`change()` 等合并窗口结束才返回，选图、点按钮都会顿一下 | 改成「前沿提交 + 后沿合并」：空闲时来的编辑立即写盘；写盘后 300 毫秒内再来的编辑合并成下一次写入。`edit.apply` 仍然在自己的数据落盘后才返回，写盘错误照样抛给调用方。单测：空闲时单次编辑返回耗时 < 150 毫秒；300 毫秒内连续 10 次编辑最多写 3 次 |
| A2 | **合并窗口内读到旧数据**：`get` / `open` / `list` 读的是磁盘 | 有待写入的批次时，读接口返回内存里的最新版本。单测：编辑后立即 `get`，看到新值 |
| A3 | **退出写盘不可靠**：退出被别的环节取消后，`closing` 标记不复位，之后的修改全部失败；Windows 关机或注销时不写盘 | 退出被取消后恢复正常，修改可继续，下次退出照样先写盘。Windows 关机或注销：用 `app.on('browser-window-created', (_, win) => …)` 给窗口挂 `query-session-end` / `session-end`，在里面**同步**写盘（`writeFileSync` 加 `renameSync`，异步来不及）。不要改 `main/index.ts`。单测用假的 app 和窗口事件对象 |
| A4 | **一个任务损坏，整个列表打不开**（`listAt` 遇到非 `PROJECT_NOT_FOUND` 的错误直接抛出） | 按契约实现：`list()` 跳过损坏任务。`listDamaged()` 返回 `DamagedProject[]`：名称尽量从 `.bak` 读，原因用中文，`canRestore` 要求备份能解析且通过校验，`updatedAt` 取文件或目录的修改时间。`restoreFromBackup(id)`：先校验备份，再把损坏的 `project.json` 改名为 `project.json.corrupt-<yyyyMMddHHmmss>` 保留现场，然后原子替换并广播。`remove(id)` 对损坏任务同样有效。单测覆盖：JSON 损坏、只剩 `.bak` 和 `.tmp`、备份也坏、恢复后列表与事件 |
| A5 | **Windows 上改名没有重试**：杀毒软件或同步盘占用文件时会报 `EPERM` / `EBUSY` | `rename` 遇到 `EPERM`、`EBUSY`、`EACCES` 时退避重试：最多 10 次，间隔从 20 毫秒递增到 500 毫秒，总共不超过约 3 秒。单测注入前几次失败的 `rename` |
| A6 | **图片宽高没按拍摄方向换算**：手机竖拍照片的宽高记反了，低清提醒和比例判断会出错 | 记录 `autoOrient` 之后的宽高（EXIF orientation 为 5–8 时宽高对调），缩略图也先摆正。单测：orientation=6 的 JPEG |
| A7 | **导入没有大小上限** | 新常量 `LIMITS.maxImportBytes`（64 MB）、`LIMITS.maxImportPixels`（1 亿像素）。超出时该文件返回 `ASSET_UNSUPPORTED`，message 写明上限；批量导入时其他文件照常导入 |
| A8 | **冗余** | ① `memory.ts` 和 `file.ts` 的导入入库、复制任务流程重复，而且已经出现不一致：抽成共用函数（放进 `assets.ts` 或新建文件）。② `edit.ts` 已完整实现，内存存储也应支持全部编辑命令：删掉过时的 `DEMO_PENDING_EDITS`。若演示模式的 e2e 依赖「未实现」报错，在报告里说明，并最小化调整测试。③ 删除没人用的转出口（如 `memory.ts` 里的 `export { sniffImageMime }`，删前先全局搜索）。④ `file.ts` 用动态 import 加载 `../settings` 和 `../ipc/events`，`store/index.ts` 用动态 import 加载 `electron` 和 `../paths`，构建时出现 `INEFFECTIVE_DYNAMIC_IMPORT` 提示：改成依赖注入（构造参数或 `configure()`），单测注入假的实现，构建不再出现这几条提示 |

A 段完成后：`typecheck`、`test`、`test:e2e` 全部通过，提交一次，提交信息以 `T2b(A):` 开头。

## 3. B 段：界面接入

以任务书第二部分为准，补充如下：

1. **参考矩阵接上真实数据**（`features/assets/ReferenceMatrix.tsx`）：
   - 拖文件到格子：导入并放进这一格。
   - 拖到左栏空白处：批量导入，按「模特正/侧/背 → 服装 A 正/侧/背 → 服装 B 正/侧/背」的顺序填空格，填不下的放进辅助参考。
   - **Electron 45 在沙箱下拿不到 `File.path`**：拖进来的文件在界面里读成字节，调用 `api.assets.importBytes(projectId, bytes, file.name)`。不要改 preload，也不要用 `importFiles`。
2. **Ctrl+V**：用 `api.assets.importClipboard`。有选中的格子就放进这一格，没有就按上面的顺序填空格。
3. **右键菜单**：
   - 设为正面、侧面、背面；设为辅助参考；设为特写；
   - 水平镜像（服装图镜像后显示 `MIRROR_ASYMMETRIC` 提醒）；
   - 标记朝向（侧面）；替换；清空。
   - 全部经 `api.edit.apply`。
4. **文字替代**：服装侧面、背面格子提供「改用文字描述」入口和编辑框（`setSlotTextOnly`）。
5. **确认框**：切换品类组合（双件改单件）前确认；复制任务对话框默认只保留模特（`ProjectDialog.tsx` 已有的话就接上，没有就补）。
6. **损坏任务入口**（D15）：
   - 位置：顶栏「切换任务」弹层里，任务列表下方。`listDamaged()` 非空时显示「无法读取的任务（N）」。
   - 每项显示：名称（没有就显示 id）、原因、「从备份恢复」（`canRestore` 为 false 时禁用）、「移到回收站」（先二次确认）。
   - 什么时候调用 `listDamaged()`：启动时，以及恢复、删除之后。
   - 恢复成功后打开该任务。
7. **e2e** `tests/e2e/T2-assets-ui.spec.ts`，真实模式，`STUDIO_DATA_DIR` 用临时目录：
   - 在页面里构造 `DataTransfer` 和 `File`，模拟拖入 6 张图并检查分配结果；
   - 右键镜像（出现提醒）；
   - 文字替代；
   - 重启应用后状态完全一致；
   - **损坏任务**：启动前在数据目录里放一个 JSON 损坏、但 `.bak` 完好的任务，加一个正常任务。启动后正常任务能打开，弹层里有「无法读取的任务（1）」，点「从备份恢复」后它回到列表并被打开。
   - 原有的 `T2-store.spec.ts` 继续通过。

B 段完成后提交一次，提交信息以 `T2b(B):` 开头。

## 4. 验收与证据

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退。
- `evidence/T2b/`：拖入前后、右键菜单、文字替代、损坏任务提示与恢复、重启前后的截图（用 `UPDATE_EVIDENCE=1` 生成）。
- 报告写手动验收步骤：新建任务 → 拖入 3 张模特图和 2 张服装图 → 粘贴 1 张 → 镜像侧面 → 关掉软件 → 重新打开，所有状态一致。另附 A1 的前后耗时对比。

## 5. 边界

| 可以 | 不可以 |
|---|---|
| 改 `main/store/**`、`renderer/src/features/assets/**` | 改 `client/src/shared/**`（契约问题写进报告，由总控改）、`preload/**`、`main/index.ts`、`main/demo/**`、`comfy/**`、`generation/**` |
| 为接线改这几个 T1 文件，改动尽量小、集中：`layout/TopBar.tsx`、`app/ProjectDialog.tsx`、`app/Workbench.tsx`、`state/workbench.ts` 及其样式文件 | 改提示词区（`features/prompt/**`，T6 在改）、审核区（`features/review/**`，T7 在改）、`features/connection/**`（T3 在改） |
| 新增 `tests/unit/T2b-*`、`tests/e2e/T2-*` | 改 `tests/unit/T0-*`、其他任务的测试（A8② 需要调整演示测试时，报告里说明） |
| 新增依赖（报告里说明） | 静默降级；为了让测试通过而放宽断言 |
