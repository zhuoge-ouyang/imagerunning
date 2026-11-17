import { GARMENT_DESCRIPTION_SECTIONS } from '@shared/constants';
import type { GarmentCategory } from '@shared/types';
import { Button } from '../../components/controls';
import { descriptionSuggestions } from './descriptionGuide';
import styles from './prompt.module.css';

export function GarmentDescriptionGuide({ id, category, value }: {
  id: string;
  category: GarmentCategory;
  value: string;
}) {
  const suggestions = descriptionSuggestions(category, value);

  return <div className={styles.guideControls}>
    {!value.trim() && <>
      <Button variant="text" className={styles.descriptionGuideTrigger} popoverTarget={id}>填写提示</Button>
      <div id={id} className={styles.descriptionGuide} popover="auto" role="group" aria-label="服装描述填写提示">
        <p>按结构分节写，每节一行。不适用的节可以省略。</p>
        <dl>
          <div><dt>第一行</dt><dd>品类、主色、长度、廓形</dd></div>
          {GARMENT_DESCRIPTION_SECTIONS[category].map(({ id: sectionId, zh, hint }) => (
            <div key={sectionId}><dt>{zh}</dt><dd>{hint}</dd></div>
          ))}
        </dl>
        <p className={styles.guideNote}>服装参考是人台照或平铺图时，模型看不出长度和蓬度，要在描述里写清。</p>
      </div>
    </>}
    {suggestions.length > 0 && <details className={styles.suggestions} onToggle={(event) => {
      if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' });
    }}>
      <summary><span aria-live="polite">{suggestions.length} 条建议</span></summary>
      <ul className={styles.descriptionWarnings} aria-label="描述建议" tabIndex={0}>
        {suggestions.map((message) => <li key={message}>{message}</li>)}
      </ul>
    </details>}
  </div>;
}
