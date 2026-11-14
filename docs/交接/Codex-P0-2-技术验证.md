# 交接给 Codex：P0-2 技术验证

> 交接日期：2026-11-14。`main` 当前为 `e8e8bfa`（T0 工程骨架已合并）。本任务**不依赖应用代码**，现在就可以开跑。
> 详细实验设计以 `docs/任务书/P0-2-技术验证.md` 为准；本文给出开工步骤、任务书之后新增的事实和边界。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 P0-2（技术验证）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程，不要在 main 上提交）。
先完整阅读：docs/交接/Codex-P0-2-技术验证.md、docs/任务书/P0-2-技术验证.md、docs/04-协作规范.md。
按交接文档第 3 节建立工作树 ..\imagerunning-wt\P0-2（分支 task/P0-2-spike），只在 spike/、evidence/P0-2/、docs/报告/P0-2.md 里写东西。
本任务独占显卡：开跑前按协作规范第 4 节拿 GPU 锁，跑完释放。发现 8188 端口的视频版 ComfyUI 在运行，先问我，不要自己关。
不要修改 tools/ 下的安装、模型、venv 和插件；ComfyUI 运行时写入的 input/output 文件放在 spike-p0-2 子目录里。
完成后按模板写 docs/报告/P0-2.md，提交到你的分支，然后告诉我「P0-2 已完成」。
```

## 1. 目标

用本机真实的 ComfyUI 0.45 + MiniMax H3 Image 回答 9 个问题（S1–S9），外加一个顺手测量（S10）。每个问题都要给出结论、对比图和耗时。结论用来确定 M1 的默认参数（输出尺寸、候选数、特写和一致性参考的用法），也用来确定 M2 的补图方案。**只出结论和证据，不写应用代码。**

## 2. 已知事实（不用再查）

| 项 | 事实 |
|---|---|
| ComfyUI | `tools\MiniMax-H3-Image\ComfyUI-0.45.0`，端口 8189；`custom_nodes` 为空，全部使用原生节点 |
| 模型 | `models\diffusion_models\minimax_h3_image_pruned_w4a8.safetensors`、`models\vae\minimax_h3_image_vae_fp16.safetensors`；文本编码器 `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` 在兄弟目录 `D:\yunying_project\aicg学习\MiniMax-H3\ComfyUI\models\text_encoders`，由 `shared-models.yaml` 引用 |
| 显卡 | RTX 4070 Ti，约 12GB；文本编码器约 15GB、主模型约 12GB，都超出显存，靠动态加载轮换 |
| 历史耗时 | 768×1280、2 张参考：每步约 1.8 秒，单张总计约 26 秒；3 张参考：每步约 2.7 秒，单张约 37 秒 |
| 节点源码要点 | `comfy_extras\nodes_minimax_h3.py`：参考图送进 Qwen 时短边固定缩放到 1024；送进 VAE 时短边缩放到 1024–2048 之间；宽高填 0 时输出尺寸跟随 Picture 1（917×1536 的底图约为 1024×1728）；节点说明称模型按约 2048×2048 的面积调优；`images` 最多 100 张 |
| 提示词长度 | 文本编码器会在超长时报错 `MiniMax H3 text segment exceeds the supported prompt length.`（`comfy\text_encoders\minimax.py`），上限尚未测过 |
| 试跑工作流 | 节点结构见试跑 JSON：UNETLoader → CLIPLoader(type minimax) → VAELoader → MiniMaxH3ImageConditioning(prompt, width, height, images.image_n) → ConditioningZeroOut → KSampler(steps 6, cfg 1, euler, simple) → VAEDecode → SaveImage；LoadImage 从 21 号起 |

试跑素材（只读）：`C:\Users\ouyan\.codex\visualizations\2026\11\14\01a1d8ce-f10b-7592-a4fa-de10b26b17c6\`，文件清单见任务书「材料」一节。**不要使用 `fitting-proof\model-alt.jpg`。** 仓库里也有一份试跑 JSON：`client/tests/fixtures/trial/`。

## 3. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\P0-2 -b task/P0-2-spike main
cd ..\imagerunning-wt\P0-2
# 本任务只用 Python，不需要 npm install
$py = "D:\yunying_project\aicg学习\imagerunning\tools\MiniMax-H3-Image\.venv\Scripts\python.exe"
& $py -c "import PIL, sys; print(sys.version, PIL.__version__)"
```

ComfyUI 的启动与 GPU 锁：

1. 检查 `D:\yunying_project\aicg学习\imagerunning\.gpu.lock`。存在且不是你的，就停下来告诉用户。
2. 拿锁：写入一行 `P0-2 | Codex | <开始时间>`。
3. 检查 8189 端口：`curl.exe -s http://127.0.0.1:8189/system_stats`。
   - 已经在运行：直接使用，不要再启动第二个。
   - 没有运行：用下面的命令启动，并把日志重定向到 `spike\outputs\comfy.log`，后面要从里面读每步耗时（s/it）：

```powershell
cd D:\yunying_project\aicg学习\imagerunning\tools\MiniMax-H3-Image
$env:HF_HUB_OFFLINE = "1"; $env:PYTHONUTF8 = "1"
.\.venv\Scripts\python.exe -s ComfyUI-0.45.0\main.py --base-directory . --extra-model-paths-config shared-models.yaml --listen 127.0.0.1 --port 8189 --offline
```

   **不要用 `Start H3-Image.cmd`**：它带 `--auto-launch`，会打开浏览器。
4. 检查 8188 端口（视频版 ComfyUI）。在运行就先问用户：它会抢显存，耗时数据会失真。
5. 全部结束后删除锁文件。你启动的 ComfyUI 要停掉，除非用户说下一个任务（T3）接着用。

## 4. 实验清单

S1–S9 照任务书执行。另外增加一项：

| 编号 | 问题 | 做法 | 产出 |
|---|---|---|---|
| S10（建议做） | 提示词长度上限 | 用正面任务，把提示词按字符数二分加长（英文），直到 ComfyUI 报 `exceeds the supported prompt length`；中文另测一次 | 英文、中文各自的最大可用字符数。T6 会按这个值的 80% 设置提醒阈值 |

再补充几条：

- 上传到 ComfyUI 的参考图一律放在子目录 `spike-p0-2/<实验编号>/`；`SaveImage` 的 `filename_prefix` 也用 `spike-p0-2/<实验编号>/<变体>`，便于事后清理，也不会和历史试跑混在一起。
- 耗时取 `/history` 里 `execution_start` 到 `execution_success` 的时间戳差，同时记录脚本侧的总耗时。S2 要记录 `execution_cached.nodes` 里有没有节点 `"4"`。
- S9c 的半身裙图需要用户提供。开跑前先问用户；用户把图放在 `D:\yunying_project\aicg学习\imagerunning\data\samples\skirt\`（该目录不入库）。拿不到就跳过 S9c，并在报告里注明。
- 每张对比拼图要标出实验编号、变体、尺寸和耗时（用 Pillow 写在图上方的白条里）。

## 5. 边界

| 可以 | 不可以 |
|---|---|
| 写 `spike/**`、`evidence/P0-2/**`、`docs/报告/P0-2.md` | 改 `client/**`、`docs/` 下的其他文件 |
| 通过 HTTP 调用 ComfyUI；在 `tools\...\input`、`output` 的 `spike-p0-2` 子目录产生运行文件 | 改 ComfyUI 安装、模型、`shared-models.yaml`；装插件；往 venv 装包 |
| 启动或停止**你自己启动的** ComfyUI | 关闭别人启动的 ComfyUI 或 8188 视频版（先问用户） |
| 把挑选后的 JPG 对比图提交进仓库（宽 ≤ 2048，单个 ≤ 5MB） | 提交原始输出（`spike/outputs/` 已被 .gitignore 忽略） |

## 6. 交付

1. `spike/scripts/`：可以复跑，例如 `& $py spike\scripts\run_all.py --only S2`。
2. `spike/report.md`：每个实验写「设置 / 结果表 / 对比图 / 结论 / 对产品默认值的建议」。结果表的列见任务书。
3. 报告最后一节「建议汇总」，逐条对应 `docs/01-决策记录.md` 的待定项：Q2 输出尺寸、Q4 一致性参考、Q5 特写方式、Q6 补图方案；另外给出 M1 默认候选数、种子策略和提示词长度阈值的建议。
4. `evidence/P0-2/`：对比拼图。
5. `docs/报告/P0-2.md`：按 `docs/04-协作规范.md` 的模板写。「需要用户决定的事」里列出要用户看图打分的项目。

## 7. 完成后回报

对用户说：「P0-2 已完成，报告在 docs/报告/P0-2.md，分支 task/P0-2-spike，GPU 锁已释放，ComfyUI <已停止/仍在运行>。」
