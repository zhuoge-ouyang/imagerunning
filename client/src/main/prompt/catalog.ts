import { ANGLES, LIMITS, OUTFIT_LAYOUT } from '@shared/constants';
import { makeError, StudioError } from '@shared/errors';
import type { Angle, OutfitType, OutputSettings, TemplateSummary } from '@shared/types';
import { fittingTemplates } from '../../../templates/fitting';
import { outputTemplates } from '../../../templates/output';

export interface FittingTemplate {
  id: string;
  kind: 'fitting';
  name: string;
  outfitTypes: OutfitType[];
  angles: Record<Angle, string>;
  garmentDescription: string;
}

export interface OutputTemplate {
  id: string;
  kind: 'output';
  name: string;
  text: string;
  defaultOutput: OutputSettings;
}

export type Template = FittingTemplate | OutputTemplate;

export const CUSTOM_ID = /^custom\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const FRAME_FIELDS = ['pictureRoles', 'baseClothing', 'g1', 'g2', 'sideFacing', 'textOnly'] as const;
const DESCRIPTION_FIELDS = ['label', 'description'] as const;
const builtin = new Map<string, Template>([...fittingTemplates, ...outputTemplates].map((template) => [template.id, template]));
let customLookup: ((id: string) => Template | undefined) | undefined;

export function setCustomTemplateLookup(lookup: (id: string) => Template | undefined): void {
  // The real and demo backends install the lookup before handling IPC. Pure compiler tests use the built-ins.
  customLookup = lookup;
}

export function listBuiltins(): Template[] {
  return [...builtin.values()];
}

export function templateNotFound(id: string): StudioError {
  return new StudioError(makeError('TEMPLATE_NOT_FOUND', id));
}

export function getTemplate(id: string): Template {
  const template = builtin.get(id) ?? (CUSTOM_ID.test(id) ? customLookup?.(id) : undefined);
  if (!template) throw templateNotFound(id);
  return template;
}

export function fitsTemplate(template: FittingTemplate, outfitType: OutfitType): boolean {
  return template.outfitTypes.includes(outfitType);
}

export function summarize(template: Template): TemplateSummary {
  return {
    id: template.id,
    kind: template.kind,
    name: template.name,
    builtin: builtin.has(template.id),
    outfitTypes: template.kind === 'fitting' ? [...template.outfitTypes] : null,
    defaultOutput: template.kind === 'output' ? { ...template.defaultOutput } : null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;

export function renderBlock(block: string, fields: Record<string, string>): string {
  return block.replace(PLACEHOLDER, (_, key: string) => {
    if (!Object.hasOwn(fields, key)) throw new Error('未知模板占位符：' + key);
    return fields[key];
  }).trim();
}

function validBlock(value: unknown, allowed: readonly string[], required: readonly string[]): value is string {
  if (!nonEmpty(value)) return false;
  const fields = [...value.matchAll(PLACEHOLDER)].map((match) => match[1]);
  return fields.every((field) => allowed.includes(field)) && required.every((field) => fields.includes(field)) &&
    !/\{\{|\}\}/.test(value.replace(PLACEHOLDER, ''));
}

function validOutput(value: unknown): value is OutputSettings {
  if (!isRecord(value)) return false;
  const { width, height, candidates, seedMode, seed } = value;
  return typeof width === 'number' && Number.isInteger(width) && width >= 0 && width <= 16384 &&
    typeof height === 'number' && Number.isInteger(height) && height >= 0 && height <= 16384 &&
    typeof candidates === 'number' && Number.isInteger(candidates) &&
    candidates >= LIMITS.minCandidates && candidates <= LIMITS.maxCandidates &&
    (seedMode === 'fixed' || seedMode === 'random') &&
    typeof seed === 'number' && seed >= 0 && Number.isSafeInteger(seed) &&
    (seedMode === 'random' || Number.isSafeInteger(seed + (candidates - 1)));
}

/** 校验磁盘文件，避免把损坏或错误品类的模板当作有效提示词使用。 */
export function parseTemplate(value: unknown, id: string): Template {
  if (!isRecord(value) || value.version !== 1 || value.id !== id || !nonEmpty(value.name)) {
    throw new Error('模板版本、ID 或名称无效');
  }
  if (value.kind === 'output' && validBlock(value.text, [], []) && validOutput(value.defaultOutput)) {
    return { id, kind: 'output', name: value.name, text: value.text, defaultOutput: value.defaultOutput };
  }
  const { outfitTypes, angles, garmentDescription } = value;
  if (value.kind === 'fitting' && Array.isArray(outfitTypes) && outfitTypes.length > 0 &&
      outfitTypes.every((outfit) => typeof outfit === 'string' && Object.hasOwn(OUTFIT_LAYOUT, outfit)) &&
      isRecord(angles) && validBlock(garmentDescription, DESCRIPTION_FIELDS, DESCRIPTION_FIELDS)) {
    const required = ['pictureRoles', 'baseClothing', 'g1', 'textOnly'];
    if (outfitTypes.some((outfit: OutfitType) => OUTFIT_LAYOUT[outfit].length === 2)) required.push('g2');
    const blocks = {} as Record<Angle, string>;
    for (const angle of ANGLES) {
      const block = angles[angle];
      const fields = angle === 'side' ? [...required, 'sideFacing'] : required;
      if (!validBlock(block, FRAME_FIELDS, fields)) throw new Error('换装模板角度语句或占位符无效：' + angle);
      blocks[angle] = block;
    }
    return { id, kind: 'fitting', name: value.name, outfitTypes, angles: blocks, garmentDescription };
  }
  throw new Error('模板内容或出片设置无效');
}
