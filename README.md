# 服装换装工作台

个人学习实验用的 Windows 桌面软件：导入同一模特的正/侧/背底图和 1–2 件服装的参考图，用本机 ComfyUI + MiniMax H3 Image 逐角度生成试穿图，人工审核、按角度返修，导出三张 PNG。

## 目录

| 路径 | 内容 |
|---|---|
| `client/` | Electron + React + TypeScript 应用 |
| `client/src/shared/` | 数据契约（只有总控能改） |
| `docs/` | 决策记录、总体方案、数据契约说明、协作规范、任务书、交接文档、报告 |
| `docs/design/` | 界面设计稿 |
| `spike/` | 技术验证脚本与报告（P0-2） |
| `evidence/` | 各任务的验收证据（截图、日志） |
| `data/` | 运行时数据（不入库） |
| `tools/` | 本机 ComfyUI、Python 环境与模型（不入库） |

## 从这里开始

1. `docs/01-决策记录.md`：已经拍板和仍待定的事项。
2. `docs/02-总体方案.md`：范围、界面、架构。
3. `docs/03-数据契约.md`：进程边界、数据结构与规则。
4. `docs/04-协作规范.md`：分支、工作树、代码归属、GPU 锁、完成标准。
5. `docs/任务书/00-派工总表.md`：谁做什么、先后顺序。
6. `docs/交接/README.md`：可以直接发给 Codex / Claude 的交接文档（带开工指令）。

## 开发

```powershell
cd client
npm install
npm run setup:electron   # Electron 45 不会自动下载程序本体；慢的话先设 $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run dev:demo      # 演示模式（不需要 ComfyUI）
npm run mock:comfy    # 模拟 ComfyUI，端口 8190
npm run typecheck
npm test
npm run test:e2e
```
