import { COMFY_DEFAULTS } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { Id, JobSpec } from '@shared/types';
import template from '../../../workflows/fitting.h3@1.json';
import type { ComfyNode, ComfyWorkflow } from '../comfy/client';

export const WORKFLOW_ID = 'fitting.h3@1';
export const CONDITION_NODE = '4';
export const SAMPLER_NODE = '6';
export const DECODE_NODE = '7';
export const SAVE_NODE = '8';

// H3's Autogrow input exposes at most 100 images.
export const MAX_WORKFLOW_REFS = 100;

export function uploadFolder(projectId: Id): string {
  return COMFY_DEFAULTS.uploadSubfolder + '/' + projectId;
}

export function buildWorkflow(
  projectId: Id,
  jobId: Id,
  spec: JobSpec,
  uploaded: readonly string[],
  candidateIndex: number,
): ComfyWorkflow {
  if (spec.workflowId !== WORKFLOW_ID) throw new StudioError(makeError('TEMPLATE_NOT_FOUND', spec.workflowId));
  const seed = spec.seeds[candidateIndex];
  if (!Number.isSafeInteger(seed) || uploaded.length !== spec.inputs.length ||
      uploaded.length === 0 || uploaded.length > MAX_WORKFLOW_REFS ||
      spec.inputs[0].role !== 'model_base' || spec.inputs.some((input, i) => input.picture !== i + 1)) {
    throw new StudioError(makeError('INVALID_COMMAND', 'H3 工作流的种子、参考图数量或 Picture 顺序无效'));
  }
  const replacements: Record<string, string | number> = {
    ...spec.model,
    width: spec.width,
    height: spec.height,
    prompt: spec.prompt,
    seed,
    prefix: uploadFolder(projectId) + '/' + jobId + '_c' + (candidateIndex + 1),
  };
  const workflow: ComfyWorkflow = {};
  for (const [id, node] of Object.entries(template)) {
    const inputs: ComfyNode['inputs'] = {};
    for (const [name, value] of Object.entries(node.inputs)) {
      if (typeof value === 'string' && value.startsWith('$')) {
        inputs[name] = replacements[value.slice(1)];
      } else {
        inputs[name] = Array.isArray(value) ? [String(value[0]), Number(value[1])] : value;
      }
    }
    workflow[id] = { class_type: node.class_type, inputs };
  }
  for (const [index, image] of uploaded.entries()) {
    const id = String(21 + index);
    workflow[id] = { class_type: 'LoadImage', inputs: { image } };
    workflow[CONDITION_NODE].inputs['images.image_' + (index + 1)] = [id, 0];
  }
  return workflow;
}
