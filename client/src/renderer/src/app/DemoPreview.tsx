import { ChevronDown, FlaskConical } from 'lucide-react';
import { Button, Popup } from '../components/controls';

const scenes = [
  ['design', '设计稿状态'],
  ['double', '双件'],
  ['empty', '空任务'],
  ['running', '生成中'],
  ['approved', '全部通过'],
  ['error', '错误提示'],
  ['compare', '全屏对照'],
  ['settings', '全局设置'],
  ['new', '新建任务'],
  ['duplicate', '复制任务'],
  ['gpu', '显存确认框'],
] as const;
export type DemoScene = typeof scenes[number][0];

export function DemoPreview({ onScene, onGenerateBack, busy }: {
  onScene: (scene: DemoScene) => void;
  onGenerateBack: () => void;
  busy: boolean;
}) {
  return <Popup label="状态预览" align="end" trigger={<><FlaskConical size={15} />状态预览<ChevronDown size={13} /></>}>
    {(close) => <>
      {scenes.map(([scene, label]) => <Button key={scene} disabled={busy} onClick={() => { close(); onScene(scene); }}>
        {label}
      </Button>)}
      <Button disabled={busy} onClick={() => { close(); onGenerateBack(); }}>模拟生成背面</Button>
    </>}
  </Popup>;
}
