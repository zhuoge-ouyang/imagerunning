/** server.mjs 的类型声明（供 TypeScript 测试引用） */

export type MockFailMode = 'none' | 'node_missing' | 'model_missing' | 'reject' | 'exec_error' | 'oom' | 'timeout';

export interface MockComfyOptions {
  /** 0 表示随机端口；默认 8190 */
  port?: number;
  /** 文件目录（含 input/、output/、temp/）；默认系统临时目录下 garment-studio-mock-comfy */
  dir?: string;
  /** 每次生成的模拟耗时，默认 1500 毫秒 */
  durationMs?: number;
}

export interface MockComfy {
  port: number;
  url: string;
  dir: string;
  close(): Promise<void>;
}

export declare const DEFAULT_PORT: number;

export declare function startMockComfy(options?: MockComfyOptions): Promise<MockComfy>;
