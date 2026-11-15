import { refKey } from '@shared/constants';
import type { Angle, JobSpec, Project, RefOverride, Result, StaleReason } from '@shared/types';

const frontResultKey = refKey.result('front');

function isFrontInclude({ op, key }: RefOverride): boolean {
  return op === 'include' && key === frontResultKey;
}

export function includesFront(overrides: RefOverride[]): boolean {
  return overrides.some(isFrontInclude);
}

export function withFrontReference(overrides: RefOverride[], include: boolean): RefOverride[] {
  const next = overrides.filter((item) => !isFrontInclude(item));
  return include ? [...next, { op: 'include', key: frontResultKey }] : next;
}

export function selectedResult(project: Project, angle: Angle): Result | undefined {
  const id = project.angles[angle].selectedResultId;
  return id ? project.results[id] : undefined;
}

export function staleReasons(result: Result | undefined, saved: JobSpec | undefined, current: JobSpec | undefined, demo: boolean): StaleReason[] {
  if (!result || !current) return [];
  const keys = ['refs', 'prompt', 'settings'] as const;
  if (!demo || !saved) return keys.filter((key) => result.hashes[key] !== current.hashes[key]);

  // 演示样例使用占位哈希，比较实际保存的参考、提示词和设置。
  const refs = (spec: JobSpec) => spec.inputs.map(({ picture, key, role, assetId, mirrored }) => [picture, key, role, assetId, mirrored]);
  const settings = (spec: JobSpec) => [spec.width, spec.height, spec.workflowId, spec.model];
  const values = (spec: JobSpec) => ({ refs: JSON.stringify(refs(spec)), prompt: spec.prompt, settings: JSON.stringify(settings(spec)) });
  const before = values(saved);
  const after = values(current);
  return keys.filter((key) => before[key] !== after[key]);
}
