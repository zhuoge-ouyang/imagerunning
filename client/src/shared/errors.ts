/**
 * 错误码表（契约 v1）
 *
 * 规则：主路径失败必须显式报错，每个错误都要给出「发生了什么」和「怎么恢复」。
 * 不允许静默降级或吞掉错误；需要降级时先在决策记录里登记并经用户同意。
 */
import type { AppErrorShape } from './types';

export type ErrorCode =
  // ComfyUI
  | 'COMFY_UNREACHABLE'
  | 'COMFY_START_FAILED'
  | 'COMFY_NODE_MISSING'
  | 'COMFY_MODEL_MISSING'
  | 'COMFY_PROMPT_REJECTED'
  | 'COMFY_EXECUTION_ERROR'
  | 'COMFY_OOM'
  | 'COMFY_TIMEOUT'
  | 'COMFY_INTERRUPTED'
  | 'UPLOAD_FAILED'
  | 'RESULT_FETCH_FAILED'
  // 显存占用处理
  | 'GPU_SCAN_FAILED'
  | 'GPU_RELEASE_FAILED'
  | 'GPU_RELEASE_NOT_CONFIRMED'
  // 素材
  | 'ASSET_UNSUPPORTED'
  | 'ASSET_READ_FAILED'
  | 'CLIPBOARD_EMPTY'
  // 任务存储
  | 'PROJECT_NOT_FOUND'
  | 'PROJECT_IO'
  | 'PROJECT_CORRUPT'
  | 'INVALID_COMMAND'
  // 生成
  | 'NOT_READY'
  | 'PROMPT_TOO_LONG'
  | 'TEMPLATE_NOT_FOUND'
  // 导出
  | 'EXPORT_NOTHING'
  | 'EXPORT_IO'
  // 云端提示词优化
  | 'OPTIMIZER_NOT_CONFIGURED'
  | 'OPTIMIZER_NOT_CONSENTED'
  | 'OPTIMIZER_AUTH'
  | 'OPTIMIZER_RATE_LIMIT'
  | 'OPTIMIZER_HTTP'
  | 'OPTIMIZER_TIMEOUT'
  | 'OPTIMIZER_BAD_OUTPUT'
  | 'OPTIMIZER_NETWORK'
  | 'OPTIMIZER_MODEL'
  | 'OPTIMIZER_KIND_UNSUPPORTED'
  // Nano Banana 云端生图
  | 'NANOBANANA_NOT_CONFIGURED'
  | 'NANOBANANA_AUTH'
  | 'NANOBANANA_RATE_LIMIT'
  | 'NANOBANANA_BLOCKED'
  | 'NANOBANANA_TIMEOUT'
  | 'NANOBANANA_NETWORK'
  | 'NANOBANANA_HTTP'
  // 云端视频与机器控制
  | 'CLOUD_AUTH_REQUIRED'
  | 'CLOUD_CLI_ERROR'
  | 'CLOUD_MACHINE_START_FAILED'
  | 'CLOUD_MACHINE_STOP_FAILED'
  | 'CLOUD_VIDEO_FAILED'
  // 其他
  | 'NOT_IMPLEMENTED'
  | 'UNKNOWN';

export const ERROR_TEXT: Record<ErrorCode, { message: string; recovery: string }> = {
  COMFY_UNREACHABLE: {
    message: '连接不上本地 ComfyUI 服务。',
    recovery: '在「全局设置」里检查服务地址，或点击「启动本地 ComfyUI」。',
  },
  COMFY_START_FAILED: {
    message: '本地 ComfyUI 启动失败。',
    recovery: '在设置里查看启动日志，确认安装目录、Python 路径和模型文件都在。',
  },
  COMFY_NODE_MISSING: {
    message: 'ComfyUI 缺少本软件需要的节点。',
    recovery: '确认使用的是 ComfyUI 0.45.0 及以上版本，并且安装目录指向带 H3 节点的那一套。',
  },
  COMFY_MODEL_MISSING: {
    message: 'ComfyUI 找不到需要的模型文件。',
    recovery: '检查 models 目录和 shared-models.yaml（文本编码器在兄弟目录 MiniMax-H3 里）。',
  },
  COMFY_PROMPT_REJECTED: {
    message: 'ComfyUI 拒绝了这次生成请求。',
    recovery: '查看技术细节里的节点报错；多半是工作流模板与当前 ComfyUI 版本不匹配。',
  },
  COMFY_EXECUTION_ERROR: {
    message: '生成过程中 ComfyUI 报错。',
    recovery: '查看技术细节；可以减少参考图数量或降低尺寸后重试。',
  },
  COMFY_OOM: {
    message: '显存不足，生成中断。',
    recovery: '关闭其他占用显存的程序，或减少参考图、降低输出尺寸后重试。',
  },
  COMFY_TIMEOUT: {
    message: '生成超时。',
    recovery: '首次加载模型会比较慢，可以在设置里调大超时，或查看 ComfyUI 日志是否卡住。',
  },
  COMFY_INTERRUPTED: {
    message: '生成已被中断。',
    recovery: '需要时重新点击生成。',
  },
  UPLOAD_FAILED: {
    message: '参考图上传到 ComfyUI 失败。',
    recovery: '确认 ComfyUI 正在运行、磁盘空间充足，然后重试。',
  },
  RESULT_FETCH_FAILED: {
    message: '生成完成，但取回图片失败。',
    recovery: '重试取回；仍失败时到 ComfyUI 的 output 目录查找。',
  },
  GPU_SCAN_FAILED: {
    message: '检查显存占用时出错。',
    recovery: '可以跳过检查继续使用；出图慢或报显存不足时再手动关闭其他程序。',
  },
  GPU_RELEASE_FAILED: {
    message: '没能释放或关闭占用显存的程序。',
    recovery: '手动关闭该程序窗口，或在任务管理器里结束对应进程。',
  },
  GPU_RELEASE_NOT_CONFIRMED: {
    message: '关闭其他程序前需要你的确认。',
    recovery: '在弹出的确认框里勾选并确认后再执行。',
  },
  ASSET_UNSUPPORTED: {
    message: '不支持这个文件格式。',
    recovery: '请导入 PNG、JPG 或 WebP 图片。',
  },
  ASSET_READ_FAILED: {
    message: '读取图片失败。',
    recovery: '确认文件没有被占用或损坏，然后重新导入。',
  },
  CLIPBOARD_EMPTY: {
    message: '剪贴板里没有图片。',
    recovery: '先复制一张图片，再按 Ctrl+V。',
  },
  PROJECT_NOT_FOUND: {
    message: '找不到这个任务。',
    recovery: '它可能已被删除或移动；回到任务列表重新选择。',
  },
  PROJECT_IO: {
    message: '保存或读取任务时出错。',
    recovery: '检查数据目录是否可写、磁盘空间是否充足。',
  },
  PROJECT_CORRUPT: {
    message: '任务文件已损坏，无法打开。',
    recovery: '任务目录里会保留上一次的备份 project.json.bak，可以用它恢复。',
  },
  INVALID_COMMAND: {
    message: '这个操作的参数不正确。',
    recovery: '这是程序错误，请把技术细节发给开发者。',
  },
  NOT_READY: {
    message: '素材还没准备好，不能生成。',
    recovery: '按提示补齐缺少的图片或确认 AI 补图后再生成。',
  },
  PROMPT_TOO_LONG: {
    message: '提示词太长，超出模型支持的长度。',
    recovery: '精简服装描述或角度补充后重试。',
  },
  TEMPLATE_NOT_FOUND: {
    message: '找不到所选的模板。',
    recovery: '重新选择一个模板。',
  },
  EXPORT_NOTHING: {
    message: '没有可以导出的图片。',
    recovery: '先生成并选定结果；未通过审核的图片需要确认后才会导出。',
  },
  EXPORT_IO: {
    message: '导出文件时出错。',
    recovery: '检查导出目录是否存在、可写。',
  },
  OPTIMIZER_NOT_CONFIGURED: {
    message: '还没有配置提示词优化服务。',
    recovery: '在「全局设置 › 提示词优化」里添加「ChatGPT（OpenAI 官方）」，填写 API Key，再从模型列表里选一个模型。',
  },
  OPTIMIZER_NOT_CONSENTED: {
    message: '上传图片到云端服务前需要你的同意。',
    recovery: '在确认框里同意后再试。',
  },
  OPTIMIZER_AUTH: {
    message: '提示词优化服务拒绝了 API Key。',
    recovery:
      '在设置里重新填写 API Key，并确认账户可用。注意：OpenAI 的 API Key 要在 OpenAI 开发者平台（platform.openai.com）创建并单独计费，ChatGPT 会员订阅不包含 API 额度。',
  },
  OPTIMIZER_RATE_LIMIT: {
    message: '提示词优化服务限流或额度不足。',
    recovery: '稍后再试，或检查服务商账户的额度。',
  },
  OPTIMIZER_HTTP: {
    message: '提示词优化服务返回错误。',
    recovery: '查看技术细节；确认接口地址和模型名正确，网络可用。',
  },
  OPTIMIZER_TIMEOUT: {
    message: '提示词优化服务响应超时。',
    recovery: '检查网络后重试，或在设置里调大超时。',
  },
  OPTIMIZER_BAD_OUTPUT: {
    message: '提示词优化服务返回的内容无法使用。',
    recovery: '重试一次；仍然失败时换一个模型。',
  },
  OPTIMIZER_NETWORK: {
    message: '连接不上云端服务。',
    recovery:
      '检查网络。访问 OpenAI 一般需要代理：在「全局设置 › 提示词优化 › 代理」里确认是「跟随系统代理」且代理软件已开启，或手动填写代理地址。',
  },
  OPTIMIZER_MODEL: {
    message: '所选模型不可用，或不支持图片输入。',
    recovery: '点「获取模型列表」重新选择一个支持图片输入的模型。',
  },
  OPTIMIZER_KIND_UNSUPPORTED: {
    message: '这种云端接口还没有接入。',
    recovery: '目前只支持「ChatGPT（OpenAI 官方）」；其他服务商会在后续版本加入。',
  },
  NANOBANANA_NOT_CONFIGURED: {
    message: '还没有可用的 Nano Banana API Key。',
    recovery: '在「全局设置 › 生图模型」里填写 API Key，或确认默认密钥文件路径存在且有效。',
  },
  NANOBANANA_AUTH: {
    message: 'Nano Banana 接口拒绝了当前 API Key。',
    recovery: '检查 API Key 是否有效、是否已开通付费，以及鉴权方式（官方选 x-goog-api-key，中转常选 Bearer）。',
  },
  NANOBANANA_RATE_LIMIT: {
    message: 'Nano Banana 接口限流或余额不足。',
    recovery: '稍后重试，或检查对应账户的额度与限流状态。',
  },
  NANOBANANA_BLOCKED: {
    message: 'Nano Banana 未返回有效图片（可能触发内容审核或模型仅返回了文字）。',
    recovery: '查看技术细节，调整提示词或参考图后重试。',
  },
  NANOBANANA_TIMEOUT: {
    message: 'Nano Banana 生图超时。',
    recovery: '检查网络与代理状态后重试，或在「全局设置」里调大单张生图超时时间。',
  },
  NANOBANANA_NETWORK: {
    message: '连接不上 Nano Banana 接口地址。',
    recovery: '国内直连谷歌通常需要代理：请确认系统代理已开启、在「提示词优化 › 代理」里配置正确，或改填中转地址。',
  },
  NANOBANANA_HTTP: {
    message: 'Nano Banana 接口返回错误。',
    recovery: '查看技术细节，核对接口地址和模型名是否正确。',
  },
  CLOUD_AUTH_REQUIRED: {
    message: '云端 Colab 账号尚未登录授权。',
    recovery: '在「云端视频」面板点击「获取谷歌授权链接」，浏览器授权后粘贴授权码完成登录即可（只需一次）。',
  },
  CLOUD_CLI_ERROR: {
    message: '调用本机 WSL / Colab 命令行失败。',
    recovery: '确认 WSL（Ubuntu-24.04）正常运行且已安装 google-colab-cli，并查看技术细节。',
  },
  CLOUD_MACHINE_START_FAILED: {
    message: '云端 GPU 机器开机或部署视频服务失败。',
    recovery: '查看云端日志与技术细节；高峰期 PRO 6000 紧缺时可稍后重试，或核对算力余额。',
  },
  CLOUD_MACHINE_STOP_FAILED: {
    message: '关闭云端 GPU 机器时出错。',
    recovery: '请点击「刷新状态」核实在线机器数，必要时到 Colab 网页端手动断开运行时避免持续扣费。',
  },
  CLOUD_VIDEO_FAILED: {
    message: '云端生成视频失败。',
    recovery: '查看技术细节或云端日志，调整提示词/分辨率后重试。',
  },
  NOT_IMPLEMENTED: {
    message: '这个功能还没有实现。',
    recovery: '等待对应工作包完成。',
  },
  UNKNOWN: {
    message: '发生了未知错误。',
    recovery: '查看技术细节；必要时重启软件。',
  },
};

export interface AppError extends AppErrorShape {
  code: ErrorCode;
}

export function makeError(code: ErrorCode, detail: string | null = null, override?: Partial<Pick<AppError, 'message' | 'recovery'>>): AppError {
  const text = ERROR_TEXT[code];
  return {
    code,
    message: override?.message ?? text.message,
    recovery: override?.recovery ?? text.recovery,
    detail,
  };
}

/** 在界面进程抛出的错误：renderer/src/api.ts 的 createApi() 把 IPC 返回的错误包装成它（见决策 D11） */
export class StudioError extends Error {
  readonly appError: AppError;
  constructor(appError: AppError) {
    super(appError.message);
    this.name = 'StudioError';
    this.appError = appError;
  }
}

export function isAppError(value: unknown): value is AppError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AppError).code === 'string' &&
    typeof (value as AppError).message === 'string' &&
    typeof (value as AppError).recovery === 'string'
  );
}
