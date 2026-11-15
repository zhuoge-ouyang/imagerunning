import { GARMENT_DESCRIPTION_SECTIONS } from '@shared/constants';
import type { GarmentCategory } from '@shared/types';
import { Button } from '../../components/controls';
import { checkDescription } from './descriptionGuide';
import styles from './prompt.module.css';

export function GarmentDescriptionGuide({ id, category, value }: { id: string; category: GarmentCategory; value: string }) {
  if (!value.trim()) return <>
    <Button variant="text" className={styles.descriptionGuideTrigger} popoverTarget={id}>填写提示</Button>
    <div id={id} className={styles.descriptionGuide} popover="auto" role="group" aria-label="服装描述填写提示">
      <p>按结构分节写，每节一行。不适用的节可以省略。</p>
      <dl>
        <div><dt>第一行</dt><dd>品类、主色、长度、廓形</dd></div>
        {GARMENT_DESCRIPTION_SECTIONS[category].map(({ id: sectionId, zh, hint }) => (
          <div key={sectionId}><dt>{zh}</dt><dd>{hint}</dd></div>
        ))}
      </dl>
    </div>
  </>;

  const { short, missing } = checkDescription(category, value);
  if (!short && !missing.length) return null;
  return <div className={styles.descriptionWarnings} role="status" tabIndex={0}>
    {short && <p>描述偏短，模型按字面发挥，结构容易画错。建议按节写清。</p>}
    {missing.length > 0 && <p>还没写到：{missing.join('、')}（不适用可以忽略）</p>}
  </div>;
}
