# 交接给 Codex：T6b 画质引导（描述分节提示、出片尺寸提醒、服装参考清晰度提醒）

> 交接日期：2026-11-15。依据：画质实验 P0-3（`docs/报告/P0-3.md`）和决策 D17。`main` 不早于 `dfe3cce`。
> 与 T10c（云端优化·界面接入）并行。两边都会改 `features/prompt/PromptPanel.tsx`，各改各的位置（见第 5 节），冲突由总控合并时处理。
> 新开分支 `task/T6b-quality-guide`，工作树 `..\imagerunning-wt\T6b`。不需要显卡，也不需要真实 ComfyUI。

## 0. 直接粘贴给执行者的开工指令（必须能操作这台电脑上的仓库）

```text
你是「服装换装工作台」项目任务 T6b（画质引导）的执行者。
第一步（必做）：在本机执行 git -C "D:\yunying_project\aicg学习\imagerunning" log --oneline -1，把输出原样贴给我。如果你不能在这台 Windows 电脑上运行命令、读写 D 盘，立即停下告诉我。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程）。
先阅读：docs/交接/Codex-T6b-画质引导.md（本文）、docs/报告/P0-3.md、docs/01-决策记录.md 的 D17、docs/03-数据契约.md、docs/04-协作规范.md、docs/报告/T6.md，以及 client/src/shared/ 下的全部文件（数据契约，禁止修改）。
按本文第 1 节准备工作树。只改本文第 5 节允许的文件。不需要显卡，不要连接真实 ComfyUI，不要访问网络。
完成后按协作规范的模板写 docs/报告/T6b.md，证据放 evidence/T6b/，只提交到你自己的分支。不要合并到 main，也不要合并或改动其他任务的分支，合并由总控负责。
最后告诉我「T6b 已完成」，并附上 git log --oneline main..task/T6b-quality-guide 的输出。
```

## 1. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T6b -b task/T6b-quality-guide main
cd ..\imagerunning-wt\T6b\client
npm ci                      # 必须真实安装，不要用目录联接指向别处的 node_modules
npm run setup:electron
npm run typecheck
npm test                    # 基线：221 项通过、1 项跳过
npm run test:e2e            # 基线：17 项通过、2 项跳过（两个真机检查用例，平时自动跳过）
```

## 2. 背景

P0-3 的结论（详见报告）：

- 领口画错的根源是描述不准：通用描述写「高领蕾丝上片」，模型就铺满整片蕾丝；写清开口、吊坠、蕾丝走向后，结构全部画对。
- 约 250 万像素（1216×2048）是这个模型的最佳点；1536×2560 开始出现小腿和鞋子发糊、重影，身形被拉长。
- 面料还原的上限由素材决定：衣服参考图只有 475×605 时，蕾丝花型本来就看不清。

总控已经在 `main` 上做好（`dfe3cce`）：

| 位置 | 内容 |
|---|---|
| `shared/constants.ts` | `DEFAULT_OUTPUT_SIZE`（3:4，1344×1792）；`OUTPUT_SIZE_PRESETS` 依次为「3:4 · 1344×1792（推荐）」「3:4 快速预览 · 768×1024」「跟随模特底图」；`LIMITS.outputSoftPixels`（= 1216×2048）；`LIMITS.garmentLowResLongEdge`（1000）、`LIMITS.garmentRecommendedLongEdge`（1500）；`GARMENT_DESCRIPTION_SECTIONS`（每个品类的描述分节：中文名 `zh`、英文标签 `en`、填写要点 `hint`） |
| `store/factory.ts`、`templates/output.ts` | 新任务和三个内置出片模板默认 1344×1792；已有任务不变 |

T10c 同时在做：「AI 写描述」「润色」按 `GARMENT_DESCRIPTION_SECTIONS` 分节输出（第一行概括，之后每节一行，以英文标签加冒号开头）。本任务负责用户自己写描述时的引导。

## 3. 要做的事

### 3.1 描述框分节引导（P0-3 Q-2 的界面部分）

1. **填写提示**：服装描述框为空时，按这件服装的品类显示分节写法，例如连衣裙：

   ```text
   按结构分节写，每节一行，不适用的节可以省略：
   第一行：品类、主色、长度、廓形
   领口与开口：领型和领高；开口、镂空、钥匙孔的形状、位置和大小
   闭合件：……
   ```

   - 内容由 `GARMENT_DESCRIPTION_SECTIONS[品类]` 的 `zh` 和 `hint` 生成，不要在界面里另写一份分节表。双件时 A、B 各按自己的品类。
   - 形式自选（占位文字，或可展开的「填写提示」），但在 1280×800 窗口下不能挤坏提示词区的布局。
2. **软提醒**：描述框不为空时，在框下方显示提醒。只提醒，不阻止生成，不弹窗，不抢焦点，随输入更新：
   - **偏短**：按英文等效长度（中日韩字符每个算 `LIMITS.promptCjkWeight` 个）低于 200 时，提示「描述偏短，模型会按字面自由发挥，结构容易画错；建议按节写清」。
   - **缺节**：逐节判断写到没有，列出没写到的节，例如「还没写到：闭合件、饰件（不适用可以忽略）」。
     - 判断依据：节的中文名、英文标签（不分大小写），加上你自己维护的同义词表。例如领口节认「领」「开口」「镂空」「neck」「collar」「keyhole」「cut-out」；闭合件认「拉链」「纽扣」「扣」「钩」「系带」「zip」「button」「hook」「lace-up」。
   - 都满足时不显示任何提醒。
3. 判断逻辑写成纯函数（建议 `features/prompt/descriptionGuide.ts`），配单测。验收样例：把 `tests/e2e/P03-quality-check.spec.mts` 里的 `GENERIC`、`STRUCTURED` 两段文字**复制**到你的测试里，不要 import 那个 spec 文件。
   - `GENERIC`（P0-3 里画错领口的那段）只提示缺「闭合件」；
   - `STRUCTURED`（画对的那段）不提示任何东西。
4. 「AI 写描述」「润色」两个按钮的接线归 T10c，不要动。

### 3.2 出片尺寸提醒（P0-3 Q-1 的界面部分）

1. 出片设置的尺寸下拉直接读 `OUTPUT_SIZE_PRESETS`，不要另写预设。
2. 选「自定义」且宽×高超过 `LIMITS.outputSoftPixels` 时，在输入框下方提醒：「超过约 250 万像素（P0-3 验证过的最大尺寸是 1216×2048），更大的尺寸实测会出现小腿和鞋子发糊、重影，身形被拉长」。不阻止保存。
3. 选「跟随模特底图」时提示一行：「出片尺寸随模特底图变化，清晰度取决于底图；推荐 3:4 · 1344×1792」。已有任务大多还是跟随底图，用户打开出片设置时能看到这句。

### 3.3 服装参考清晰度提醒（P0-3 Q-3）

1. **服装参考**（视角图、辅助参考、特写）满足任一条件就算低清：短边 < `LIMITS.lowResShortEdge`，或长边 < `LIMITS.garmentLowResLongEdge`。**模特底图**保持原规则，只看短边。
2. 服装低清的提醒要写明后果和做法，数值从常量取，例如：「正面：连衣裙（服装 A）正面（475×605）分辨率偏低，会影响面料和花纹还原；建议服装照片长边 ≥1500 像素，并补充领口、蕾丝等特写」。提醒码仍是 `LOW_RES_REF`，不新增。
3. 以下三处的规则和文字保持一致：
   - 就绪检查 `store/readiness.ts`；
   - 导入时的提醒 `store/assets.ts`。`appendAsset` 目前不知道图片要放进哪个格子：拿得到目标格子时按服装或模特规则判断；拿不到就保持原规则，文字补一句「用作服装参考时建议长边 ≥1500 像素」；
   - 参考矩阵格子上的低清标记和悬停提示 `features/assets/ReferenceMatrix.tsx`，服装格子用新规则和新文字。
4. 已有测试的素材可能因新规则变成低清，例如 `T3-ui.spec.mts` 的 768×800 服装图、`T2-store.spec.ts` 的 800×900。因此失败的断言可以改，在报告里逐条说明原因；不要为了让测试通过而放宽规则。

### 3.4 测试

- **单测** `tests/unit/T6b-*.test.ts`，覆盖：
  - 描述检查：四个品类；中文、英文、同义词；偏短；空描述；P0-3 的两段样例。
  - 新的低清规则：服装 800×900 算低清，模特 800×900 不算，服装 1200×1600 不算；提醒文字含「面料」和建议像素。
- **e2e** `tests/e2e/T6b-quality.spec.ts`：真实模式，`STUDIO_DATA_DIR` 用临时目录，不需要 ComfyUI。覆盖：
  - 新建连衣裙任务，描述框为空时显示分节写法（含「领口与开口」）；
  - 输入一句短描述，出现「描述偏短」和缺节提醒；
  - 换成 P0-3 的 `STRUCTURED`，提醒消失；
  - 出片设置默认显示「3:4 · 1344×1792（推荐）」；自定义 1536×2560 时出现提醒，仍能保存；
  - 导入一张 475×605 的服装正面，格子出现低清标记，悬停文字和就绪检查的提醒都提到面料还原。

## 4. 验收与证据

- `npm run typecheck`、`npm test`、`npm run test:e2e` 全部通过，原有测试不回退（因新低清规则改过的断言除外，报告里逐条说明）。
- `evidence/T6b/`（用 `UPDATE_EVIDENCE=1` 生成）：描述框的分节提示与软提醒、出片设置的两种提醒、服装低清标记与就绪检查提醒的截图。
- 报告按协作规范模板写，「需要用户决定的事」里列出你拿不准的文案。

## 5. 边界

| 可以 | 不可以 |
|---|---|
| `renderer/src/features/prompt/**`。其中 `PromptPanel.tsx` 只改描述框的填写提示和框下方的提醒 | 动「AI 写描述」「润色」两个按钮、`onOptimize`、「AI 优化」入口（归 T10c，与本任务并行） |
| `renderer/src/features/assets/ReferenceMatrix.tsx` 及其样式 | `client/src/shared/**`（契约问题写进报告，由总控改） |
| `main/store/readiness.ts`、`main/store/assets.ts`，只改低清判断和提醒文字 | `main/optimizer/**`、`features/optimizer/**`、`app/Workbench.tsx`（归 T10c） |
| 新增 `tests/unit/T6b-*`、`tests/e2e/T6b-*`；因新低清规则而失效的其他测试断言 | `templates/**`、`main/prompt/**`：不改模板文字和提示词编译输出，免得 T6 快照和真机对照失效 |
| `evidence/T6b/**`、`docs/报告/T6b.md` | `comfy/**`、`generation/**`、`export/**`、`preload/**`、`main/index.ts`；访问网络或真实 ComfyUI |
