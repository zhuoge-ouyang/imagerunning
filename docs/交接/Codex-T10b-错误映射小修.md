# 交接给 Codex：T10b 云端优化错误映射小修

> 交接日期：2026-11-15。`main` 当前不早于 `182dc7c`，T10 主进程已合并（`a475f98`）。
> 总控事后评审 T10 的结论：请求结构、密钥保护、上传同意、独立代理会话、测试隔离都合格。有 2 处重要问题和 3 处小问题，都是小改动。
> 新开分支 `task/T10b-error-mapping`，工作树 `..\imagerunning-wt\T10b`。也可以复用原来的 `..\imagerunning-wt\T10`：先 `git switch -c task/T10b-error-mapping main`。

## 0. 直接粘贴给 Codex 的开工指令

```text
你是「服装换装工作台」项目任务 T10b（云端优化错误映射小修）的执行者。
主仓库：D:\yunying_project\aicg学习\imagerunning（本地 Git，主分支 main；不要推送到任何远程）。
先阅读：docs/交接/Codex-T10b-错误映射小修.md（本文）、docs/报告/T10.md、docs/04-协作规范.md（第 2 节新增的两条规矩）。动手前查 OpenAI 官方文档，核对 Responses API 的 incomplete 状态与 incomplete_details、错误对象的 code 字段，以当时的文档为准。
按本文第 1 节准备工作树。只改 client/src/main/optimizer/** 和 T10 的测试。自动化测试一律用本机假服务器，不得访问真实网络，不得索要或接触用户的 API Key。
完成后在 docs/报告/T10.md 末尾追加「T10b 小修」一节，只提交到你自己的分支。不要合并到 main，也不要合并或改动其他任务的分支，合并由总控负责。
最后告诉我「T10b 已完成」，并附上 git log --oneline main..task/T10b-error-mapping 的输出。
```

## 1. 准备工作

```powershell
cd D:\yunying_project\aicg学习\imagerunning
git worktree add ..\imagerunning-wt\T10b -b task/T10b-error-mapping main
cd ..\imagerunning-wt\T10b\client
npm ci                      # 必须真实安装，不要用目录联接指向别处的 node_modules
npm run setup:electron
npm run typecheck
npm test                    # 基线：162 项通过、1 项跳过
```

## 2. 要修的问题

| 编号 | 级别 | 问题 | 位置 | 要求 |
|---|---|---|---|---|
| O1 | 重要 | **「测试连接」对推理模型误报失败**：`test()` 设了 `max_output_tokens: 64`，推理 token 也算在这个上限里，gpt-5-mini 这类模型经常返回 `incomplete`，被报成「内容无法使用」 | `adapters/openai.ts:102`、`:139` | 连通测试只验证地址、Key、模型和网络：收到 200 且状态为 `completed`，或因 `max_output_tokens` 而 `incomplete`，都算通过，不再校验输出内容。正式的「看图写描述」「润色」不受影响 |
| O2 | 重要 | **403 一律判为 Key 错误**：先按 401/403 判成 `OPTIMIZER_AUTH`，后面的 `model_not_found` 判断对 403 不起作用。地区不受支持（`unsupported_country_region_territory`）、项目没有该模型权限，都会提示用户重填 Key | `adapters/openai.ts:37`、`:43` | 先看错误对象的 `code` / `type`，再看状态码：<br>- 地区不受支持 → `OPTIMIZER_NETWORK`，提示检查代理所在地区；<br>- 模型不存在或无权使用 → `OPTIMIZER_MODEL`，提示换模型或检查项目权限；<br>- 只有 401，或明确是无效 Key 的 403 → `OPTIMIZER_AUTH`。<br>中文信息和恢复建议要分别写清楚 |
| O3 | 小 | 模型列表没有过滤：embedding、tts、whisper、dall-e、moderation 等不能看图写文字的模型也会列出；只要有一条缺 `id`，整张列表就报错 | `adapters/openai.ts:128-132` | 跳过没有 `id` 的条目，不报错。按名称过滤掉明显不适用的模型，规则写成常量并附注释，便于以后调整。过滤后为空时给出明确提示 |
| O4 | 小 | 404 一律判为「模型不存在」：服务地址填错时，也会提示用户「重新获取模型列表」 | `adapters/openai.ts:42` | `/models` 返回 404，或者返回的不是 JSON 时，判为地址配置错误（`OPTIMIZER_NETWORK`，提示检查服务地址是否以 `/v1` 结尾）；`/responses` 返回 404 并带 `model_not_found` 时，才判为 `OPTIMIZER_MODEL` |
| O5 | 小 | 报告里列出的证据 `T10-real-mode-settings.png`、`T10-local-ipc-smoke.cjs` 在仓库和工作树里都不存在 | `docs/报告/T10.md` | 把这两个文件补进 `evidence/T10/`。生成不了就删掉报告里的这两项，并写明原因 |

每一项都要补单测：本机假服务器分别返回对应的状态码和错误对象，断言映射到的错误码，并检查信息里不含 Key。

## 3. 边界

| 可以 | 不可以 |
|---|---|
| 改 `client/src/main/optimizer/**`、`tests/unit/T10-*`、`docs/报告/T10.md`、`evidence/T10/**` | 改 `shared/**`（需要新错误码时写进报告，由总控改）、`settings/**`、界面文件 |
