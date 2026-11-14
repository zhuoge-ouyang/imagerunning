import { makeError, StudioError } from '@shared/errors';

/** 尚未实现的门面统一抛 NOT_IMPLEMENTED，detail 写明由哪个工作包实现 */
export function notImplemented(what: string, owner: string): never {
  throw new StudioError(makeError('NOT_IMPLEMENTED', `${what} 由 ${owner} 实现`));
}
