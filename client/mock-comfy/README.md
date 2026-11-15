# 模拟 ComfyUI

开发和测试用的假 ComfyUI 服务，不需要显卡、不需要模型。行为按真实 ComfyUI 0.45 的接口模拟，供界面开发（T1/T7）、ComfyUI 集成（T3）和自动化测试使用。

## 启动

```powershell
cd client
npm run mock:comfy                      # http://127.0.0.1:8190
$env:MOCK_COMFY_PORT = "8191"; npm run mock:comfy   # 换端口
```

文件目录默认在系统临时目录的 `garment-studio-mock-comfy\`（含 `input\`、`output\`、`temp\`）。

测试里直接引入：

```ts
import { startMockComfy } from '../../mock-comfy/server.mjs';
const mock = await startMockComfy({ port: 0, dir: 临时目录, durationMs: 100 });
// mock.url → http://127.0.0.1:<随机端口>
await mock.close();
```

## 已实现的接口

| 接口 | 说明 |
|---|---|
| `GET /system_stats` | 版本 `0.45.0-mock`，一块 12GB 的模拟显卡 |
| `GET /object_info`、`GET /object_info/{节点}` | 9 个必需节点；三个加载器的可选列表含 H3 的模型文件名；未知节点返回 `{}` |
| `POST /upload/image` | multipart（image、subfolder、type、overwrite）；不覆盖时自动改名为 `名字 (1).png` |
| `POST /prompt` | 校验节点类型、LoadImage 文件、加载器文件名；成功返回 `prompt_id`，失败 400 + `node_errors` |
| `GET /prompt`、`GET /queue`、`POST /queue`（delete / clear） | 队列状态与删除 |
| `GET /history`、`GET /history/{id}`、`POST /history`（clear / delete） | 与真实格式一致：outputs、status.messages（execution_start / execution_cached / execution_success 等） |
| `GET /view?filename=&subfolder=&type=` | 取 input / output / temp 下的文件 |
| `POST /interrupt` | 中断正在执行的任务（可带 `prompt_id` 只中断指定任务） |
| `POST /free` | 只计数，便于测试「只释放显存」 |
| `WS /ws?clientId=` | 推送 status、execution_start、execution_cached、executing、progress（按 KSampler 步数）、executed、execution_success / execution_error / execution_interrupted |

## 测试专用接口

| 接口 | 说明 |
|---|---|
| `POST /__mock/config` | `{ "fail": 模式, "durationMs": 毫秒 }`，改变之后的行为。可传入 websocketEnabled: false 关闭已有测试连接并拒绝升级，传 true 恢复 |
| `GET /__mock/state` | 当前配置、计数（prompts、uploads、interrupts、frees）、正在执行与排队的任务、WebSocket 连接总数（websocketConnections）和历史读取总数（historyReads） |

故障模式：

| fail | 效果 |
|---|---|
| `none` | 正常（默认） |
| `node_missing` | `object_info/MiniMaxH3ImageConditioning` 返回 `{}`；提交时 400 `missing_node_type` |
| `model_missing` | 三个加载器的可选列表为空；提交时 400 `value_not_in_list` |
| `reject` | 提交时 400 `prompt_outputs_failed_validation` |
| `exec_error` | 执行到 KSampler 时推送 `execution_error` |
| `oom` | 同上，`exception_message` 含 `out of memory` |
| `timeout` | 任务一直不结束，直到 `/interrupt` |

## 执行缓存

与真实 ComfyUI 一样按节点缓存：节点的类型与输入（连线换成上游签名；LoadImage 带文件内容哈希）和之前成功执行过的某个节点完全一致，就记为已缓存、不再执行。效果：

- 只改 KSampler 的种子：加载器、LoadImage、条件节点（4）、ConditioningZeroOut 被缓存，`execution_cached.nodes` 包含它们，采样与解码重新执行；
- 与之前某次提交完全相同：全部缓存，输出直接复用。

## 与真实 ComfyUI 的已知差异

- 输出图是 Picture 1（`images.image_1` 指向的 LoadImage）的原样副本，扩展名跟随原图；真实 ComfyUI 一律输出 PNG，并写入生成参数元数据。
- 只认识上表 9 种节点，工作流里出现其他节点会被当作「未安装的节点」。
- 加载器只接受 H3 的三个默认模型文件名。
- 不校验节点输入的类型与取值范围（只校验 LoadImage 文件与加载器文件名）。
- 耗时是按 `durationMs` 分配的固定比例（条件节点约 30%、采样约 60%），与真实显卡无关。
- 消息只发给提交任务时带的 `client_id` 对应的 WebSocket 连接；status 广播给所有连接。
