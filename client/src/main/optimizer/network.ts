import { session } from 'electron';
import { makeError, StudioError } from '@shared/errors';
import type { OptimizerProxy } from '@shared/types';

export function proxyConfig(proxy: OptimizerProxy): Electron.ProxyConfig {
  if (proxy.mode !== 'manual') return { mode: proxy.mode };
  const address = proxy.url.trim();
  if (!address) {
    throw new StudioError(makeError('OPTIMIZER_NETWORK', null, {
      message: '已选择手动代理，但还没有填写代理地址。',
      recovery: '在「全局设置 › 提示词优化 › 代理」中填写代理地址，或选择「跟随系统代理」。',
    }));
  }
  return { proxyRules: address };
}

let appliedProxy: Electron.ProxyConfig | undefined;
let pending = Promise.resolve();

export function withOptimizerFetch<T>(proxy: OptimizerProxy, run: (fetch: typeof globalThis.fetch) => Promise<T>): Promise<T> {
  // 代理属于整个会话。等当前请求读完响应，再切换代理并关闭旧连接。
  const result = pending.then(async () => {
    const config = proxyConfig(proxy);
    const optimizerSession = session.fromPartition('persist:optimizer');
    if (config.mode !== appliedProxy?.mode || config.proxyRules !== appliedProxy?.proxyRules) {
      appliedProxy = undefined;
      try {
        await optimizerSession.setProxy(config);
        await optimizerSession.closeAllConnections();
      } catch {
        // Chromium 的异常可能包含代理地址。恢复提示已经提供设置入口。
        throw new StudioError(makeError('OPTIMIZER_NETWORK', '无法应用 Electron 会话的代理设置。'));
      }
      appliedProxy = config;
    }
    return run((input, init) => optimizerSession.fetch(input instanceof URL ? input.href : input, init));
  });
  // 把请求异常留给调用方，后续请求仍可进入会话。
  pending = result.then(() => undefined, () => undefined);
  return result;
}
