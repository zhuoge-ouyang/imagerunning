import { DEFAULT_OUTPUT_SIZE, LIMITS } from '@shared/constants';
import type { OutputTemplate } from '../src/main/prompt/catalog';
import { DEFAULT_SEED } from '../src/main/store/factory';

const defaultOutput = {
  width: DEFAULT_OUTPUT_SIZE.width, height: DEFAULT_OUTPUT_SIZE.height,
  candidates: LIMITS.defaultCandidates, seedMode: 'fixed', seed: DEFAULT_SEED,
} as const;
const framing = ' Preserve the original camera angle, centered full-body head-to-toe framing, and visible shoes.';

export const outputTemplates: OutputTemplate[] = [
  {
    id: 'output/keep-background@1',
    kind: 'output',
    name: '保持原背景',
    text: 'Keep the original background and studio lighting from <Picture 1>.' + framing,
    defaultOutput,
  },
  {
    id: 'output/studio-white@1',
    kind: 'output',
    name: '纯白影棚',
    text: 'Use a seamless pure-white studio background with soft, even studio lighting and a natural contact shadow.' + framing,
    defaultOutput,
  },
  {
    id: 'output/studio-gray@1',
    kind: 'output',
    name: '浅灰影棚',
    text: 'Use a seamless light-gray studio background with soft, neutral studio lighting and a natural contact shadow.' + framing,
    defaultOutput,
  },
];
