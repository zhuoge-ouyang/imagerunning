import { useId, useState } from 'react';
import { DEFAULT_OUTPUT_SIZE, LIMITS, OUTPUT_SIZE_PRESETS } from '@shared/constants';
import type { Project } from '@shared/types';
import { aspectMismatchWarning, usableImage } from '../../../../main/store/readiness';
import { Button, Dialog, ErrorNotice } from '../../components/controls';
import { promptError } from './PromptPreview';
import styles from './prompt.module.css';

export function OutputSettingsDialog({ project, close }: { project: Project; close: () => void }) {
  const id = useId();
  const output = project.output;
  const preset = OUTPUT_SIZE_PRESETS.find(({ width, height }) => width === output.width && height === output.height);
  const [size, setSize] = useState(preset?.id ?? 'custom');
  const [width, setWidth] = useState(String(output.width));
  const [height, setHeight] = useState(String(output.height));
  const [candidates, setCandidates] = useState(output.candidates);
  const [seedMode, setSeedMode] = useState(output.seedMode);
  const [seed, setSeed] = useState(String(output.seed));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof promptError>>();
  const dimensions = { width: Number(width), height: Number(height) };
  const customTooLarge = size === 'custom' && dimensions.width > 0 && dimensions.height > 0 &&
    dimensions.width * dimensions.height > LIMITS.outputSoftPixels;
  const model = usableImage(project, project.model.views.front);
  const aspectWarning = model && aspectMismatchWarning(model, dimensions);
  const followHint = id + '-follow';
  const pixelHint = id + '-pixels';
  const aspectHint = id + '-aspect';
  const customHints = [customTooLarge ? pixelHint : '', aspectWarning ? aspectHint : ''].filter(Boolean).join(' ') || undefined;
  const selectHint = size === 'follow' ? followHint : size !== 'custom' && aspectWarning ? aspectHint : undefined;

  async function save() {
    setError(undefined);
    setBusy(true);
    try {
      await window.api.edit.apply(project.id, { type: 'setOutput', patch: {
        ...dimensions, candidates, seedMode,
        ...(seedMode === 'fixed' && { seed: Number(seed) }),
      } });
      close();
    } catch (failure) {
      setError(promptError(failure));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="出片设置" close={() => { if (!busy) close(); }} footer={<>
    <Button onClick={close} disabled={busy}>取消</Button>
    <Button form={id} type="submit" variant="primary" disabled={busy}>保存出片设置</Button>
  </>}>
    <form id={id} className={styles.outputForm} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {error && <ErrorNotice title="保存出片设置失败" error={error} onClose={() => setError(undefined)} />}
      <label>输出尺寸<select value={size} disabled={busy} aria-describedby={selectHint}
        onChange={(event) => {
          const next = event.target.value;
          setSize(next);
          const item = OUTPUT_SIZE_PRESETS.find(({ id }) => id === next);
          if (item) {
            setWidth(String(item.width));
            setHeight(String(item.height));
          }
        }}>
        {OUTPUT_SIZE_PRESETS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        <option value="custom">自定义</option>
      </select></label>
      {size === 'follow' && <p id={followHint} className={styles.outputHint}>
        出片尺寸随模特底图变化，清晰度取决于底图。推荐 3:4 · {DEFAULT_OUTPUT_SIZE.width}×{DEFAULT_OUTPUT_SIZE.height}。
      </p>}
      {size === 'custom' && <div className={styles.outputRow}>
        <label>宽度（像素）<input value={width} type="number" min={0} max={16384} step={1} required disabled={busy}
          aria-describedby={customHints} onChange={(event) => setWidth(event.target.value)} /></label>
        <label>高度（像素）<input value={height} type="number" min={0} max={16384} step={1} required disabled={busy}
          aria-describedby={customHints} onChange={(event) => setHeight(event.target.value)} /></label>
      </div>}
      {customTooLarge && <p id={pixelHint} className={styles.warning} role="status">
        超过约 250 万像素。P0-3 实测 1216×2048 时画面稳定，1536×2560 时出现小腿和鞋子发糊、重影及身形拉长。
      </p>}
      {aspectWarning && <p id={aspectHint} className={styles.warning} role="status">{aspectWarning}</p>}
      <div className={styles.outputRow}>
        <label>每角度候选数<select value={candidates} disabled={busy} onChange={(event) => setCandidates(Number(event.target.value))}>
          {Array.from({ length: LIMITS.maxCandidates - LIMITS.minCandidates + 1 }, (_, index) => LIMITS.minCandidates + index)
            .map((count) => <option key={count} value={count}>{count} 张</option>)}
        </select></label>
        <label>种子模式<select value={seedMode} disabled={busy} onChange={(event) =>
          setSeedMode(event.target.value === 'fixed' ? 'fixed' : 'random')}>
          <option value="fixed">固定</option><option value="random">随机</option>
        </select></label>
      </div>
      {seedMode === 'fixed' && <label>固定种子<input value={seed} type="number" min={0} step={1}
        max={Number.MAX_SAFE_INTEGER - (candidates - 1)} required disabled={busy}
        onChange={(event) => setSeed(event.target.value)} /></label>}
    </form>
  </Dialog>;
}
