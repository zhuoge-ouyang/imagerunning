import { useId, useState, type FormEvent } from 'react';
import { OUTFIT_LABEL } from '@shared/constants';
import type { CreateProjectInput, DuplicateProjectInput } from '@shared/ipc';
import type { OutfitType } from '@shared/types';
import { Button, Dialog, ErrorNotice } from '../components/controls';
import type { Failure } from '../state/workbench';
import styles from './dialogs.module.css';

const keepOptions = { model: '模特底图', garments: '服装参考', prompt: '提示词', output: '输出设置' } as const;
type KeepKey = keyof typeof keepOptions;

type ProjectDialogProps = { close: () => void; busy: boolean; failure: Failure | null } & (
  | { existingName: string; onDuplicate: (input: DuplicateProjectInput) => void }
  | { existingName?: undefined; onCreate: (input: CreateProjectInput) => void }
);

export function ProjectDialog(props: ProjectDialogProps) {
  const formId = useId();
  const { existingName, busy, failure, close } = props;
  const [name, setName] = useState(existingName ? `${existingName} 副本` : '');
  const [outfitType, setOutfit] = useState<OutfitType>('dress');
  const [keep, setKeep] = useState<KeepKey[]>(['model']);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    if ('onDuplicate' in props) props.onDuplicate({ name: name.trim(), keep });
    else props.onCreate({ name: name.trim(), outfitType });
  }

  return <Dialog title={existingName ? '复制当前任务' : '新建任务'} close={close} footer={<>
    <Button onClick={close}>取消</Button>
    <Button type="submit" form={formId} variant="primary" disabled={!name.trim() || busy}>{existingName ? '复制任务' : '创建任务'}</Button>
  </>}>
    <form className={styles.form} id={formId} onSubmit={submit}>
      <label className={styles.field}><span>任务名称</span><input required placeholder="输入任务名称" value={name}
        onChange={(event) => setName(event.currentTarget.value)} /></label>
      {existingName ? <fieldset className={styles.retention}><legend>保留内容</legend>
        {(Object.keys(keepOptions) as KeepKey[]).map((key) => <label key={key}>
          <input type="checkbox" checked={keep.includes(key)} onChange={(event) =>
            setKeep(event.currentTarget.checked ? [...keep, key] : keep.filter((item) => item !== key))} />{keepOptions[key]}
        </label>)}
      </fieldset> : <label className={styles.field}><span>服装品类</span><select value={outfitType}
        onChange={(event) => setOutfit(event.currentTarget.value as OutfitType)}>
        {(Object.keys(OUTFIT_LABEL) as OutfitType[]).map((option) => <option value={option} key={option}>{OUTFIT_LABEL[option]}</option>)}
      </select></label>}
    </form>
    {failure && <ErrorNotice {...failure} />}
  </Dialog>;
}
