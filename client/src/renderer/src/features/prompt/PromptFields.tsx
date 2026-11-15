import type { GarmentCategory, GarmentId, Project } from '@shared/types';
import { ANGLE_LABEL, ANGLES } from '@shared/constants';
import { Button } from '../../components/controls';
import type { OptimizerAction } from '../optimizer/GarmentOptimizer';
import type { PromptEditor, PromptField } from './usePromptEdits';
import styles from './prompt.module.css';

type Field = { key: PromptField; label: string; saved: string };
export type GarmentField = Field & { key: GarmentId; category: GarmentCategory };
export type PromptInput = Field | GarmentField;
export type OptimizeProps = {
  canOptimize: boolean;
  onOptimize: (action: OptimizerAction, garmentId: GarmentId, text: string) => void;
};

export function inputsFor(project: Project): PromptInput[] {
  return [
    ...project.garments.map(({ id, category, description }): GarmentField => ({
      key: id,
      label: project.garments.length === 1 ? '服装描述' : '服装 ' + (id === 'g1' ? 'A' : 'B') + ' 描述',
      saved: description,
      category,
    })),
    { key: 'common', label: '通用补充', saved: project.prompt.common },
    ...ANGLES.map((key) => ({ key, label: ANGLE_LABEL[key] + '补充', saved: project.prompt.perAngle[key] })),
  ];
}

export function shownValue(projectId: Project['id'], input: PromptInput, editor: PromptEditor) {
  return editor.drafts[projectId]?.[input.key]?.value ?? input.saved;
}

export function PromptAiActions({ field, text, canOptimize, onOptimize }: OptimizeProps & {
  field: GarmentId;
  text: string;
}) {
  return <span className={styles.aiActions}
    title={canOptimize ? undefined : '先在全局设置里配置云端服务'} tabIndex={canOptimize ? undefined : 0}>
    <Button variant="text" disabled={!canOptimize} onClick={() => onOptimize('describe', field, text)}>AI 写描述</Button>
    <Button variant="text" disabled={!canOptimize || !text.trim()} onClick={() => onOptimize('refine', field, text)}>润色</Button>
  </span>;
}
