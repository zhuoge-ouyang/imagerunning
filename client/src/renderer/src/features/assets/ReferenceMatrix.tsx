import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { AlertTriangle, FileText, Plus } from 'lucide-react';
import { ANGLES, ANGLE_LABEL, GARMENT_CATEGORY_LABEL, LIMITS } from '@shared/constants';
import { makeError, StudioError, type AppError } from '@shared/errors';
import { assetUrl, type EditCommand, type ImportResult } from '@shared/ipc';
import type { Asset, Facing, Garment, GarmentId, Project, RefKey, SlotTarget, ViewSlot } from '@shared/types';
import { referenceResolutionWarning } from '@shared/rules';
import { Badge, Button, Dialog, Popup } from '../../components/controls';
import { orderedSlots, placeAssets, referenceCommand, slotAddress, type SlotAddress } from './placement';
import { SlotMenu, type SlotMenuAction } from './SlotMenu';
import styles from './assets.module.css';

interface MatrixProps {
  project: Project;
  selected: RefKey | null;
  onSelect: (key: RefKey) => void;
  onInspect: (src: string, label: string) => void;
  onError: (title: string, error: unknown) => void;
  onNotice: (message: string) => void;
}

type MenuState = { key: RefKey; x: number; y: number; anchor: HTMLButtonElement };
type TextState = { address: SlotAddress; label: string; value: string };
const FACING: Record<Facing, string> = { left: '朝左', right: '朝右', unknown: '未标记' };

function slotLabel(slot: ViewSlot) {
  if (slot.source === 'ai_fill') return slot.fillApproved ? 'AI 补图·已确认' : 'AI 补图·待确认';
  if (slot.source === 'original') return '原图';
  if (slot.source === 'text_only') return '文字描述';
  return '待补齐';
}

function Thumbnail({ src, label, warning, mirrored, testId }: {
  src: string; label: string; warning?: string; mirrored?: boolean; testId?: string;
}) {
  return <>
    <img src={src} alt={label} data-testid={testId} className={mirrored ? styles.mirroredImage : undefined} />
    {warning && <span className={styles.warning} title={warning}>
      <AlertTriangle size={14} aria-label="低清参考" />
    </span>}
  </>;
}

function SlotCell({ project, label, address, selected, onSelect, onMenu, onDrop, onText }: {
  project: Project;
  label: string;
  address: SlotAddress;
  selected: boolean;
  onSelect: () => void;
  onMenu: (menu: MenuState) => void;
  onDrop: (event: DragEvent, address: SlotAddress) => void;
  onText: () => void;
}) {
  const { view, angle, key, target } = address;
  const assetId = view.assetId;
  const asset = assetId ? project.assets[assetId] : undefined;
  const warning = asset && referenceResolutionWarning(asset, label, target.type);
  const canUseText = selected && target.type === 'garment' && angle !== 'front';
  const textAction = view.source === 'text_only' ? '编辑文字描述' : '改用文字描述';
  return <div className={styles.cell}>
    <button type="button" className={`${styles.thumb} ${!assetId ? styles.empty : ''}`}
      aria-label={`${label} · ${slotLabel(view)}`} aria-description={warning} aria-pressed={selected}
      title={view.source === 'empty' && target.type === 'garment'
        ? '建议用真人穿着照，或白底、白光拍摄的照片，长边 ≥' + LIMITS.garmentRecommendedLongEdge + ' 像素'
        : view.textDescription || undefined}
      data-slot={key} aria-haspopup="menu" onClick={onSelect}
      onDragOver={acceptFiles} onDrop={(event) => onDrop(event, address)}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ key, x: event.clientX, y: event.clientY, anchor: event.currentTarget });
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        const anchor = event.currentTarget;
        const { left, bottom } = anchor.getBoundingClientRect();
        onMenu({ key, x: left, y: bottom, anchor });
      }}>
      {assetId ? <Thumbnail src={assetUrl(project.id, assetId)} label={label} warning={warning}
        mirrored={view.mirrored} testId={target.type === 'model' && angle === 'front' ? 'demo-thumb' : undefined} /> :
        <span>{view.source === 'text_only' ? <FileText size={20} /> : '待补齐'}</span>}
    </button>
    <strong>{ANGLE_LABEL[angle]}</strong>
    {view.source === 'original' && <span className={styles.origin}>原图</span>}
    {view.source === 'ai_fill' && <Badge tone={view.fillApproved ? 'blue' : 'amber'}>AI 补图<wbr />·<wbr /><span className={styles.sourceState}>{view.fillApproved ? '已确认' : '待确认'}</span></Badge>}
    {view.source === 'text_only' && <Badge>{slotLabel(view)}</Badge>}
    {assetId && view.mirrored && <Badge tone="blue">已镜像</Badge>}
    {assetId && angle === 'side' && view.facing !== 'unknown' && <Badge>{FACING[view.facing]}</Badge>}
    {canUseText && <Button className={styles.textAction} variant="text" onClick={onText}>{textAction}</Button>}
  </div>;
}

function acceptFiles(event: DragEvent): void {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
}

function ReferenceRow({ title, row, target, views, project, selected, busy, onSelect, onMenu, onDrop, onText, onImport }: {
  title: string;
  row: string;
  target: SlotTarget;
  views: Record<SlotAddress['angle'], ViewSlot>;
  project: Project;
  selected: RefKey | null;
  busy: boolean;
  onSelect: MatrixProps['onSelect'];
  onMenu: (menu: MenuState) => void;
  onDrop: (event: DragEvent, address: SlotAddress) => void;
  onText: (address: SlotAddress) => void;
  onImport: () => void;
}) {
  return <details className={styles.group} open>
    <summary>{title}</summary>
    <div className={styles.grid}>
      {ANGLES.map((angle) => {
        const address = slotAddress(target, angle, views[angle]);
        return <SlotCell key={address.key} project={project} label={`${row}${ANGLE_LABEL[angle]}`}
          address={address} selected={selected === address.key} onSelect={() => onSelect(address.key)}
          onMenu={onMenu} onDrop={onDrop} onText={() => onText(address)} />;
      })}
    </div>
    <div className={styles.rowActions}>
      <Button onClick={onImport} disabled={busy} aria-label={`导入${row}照片`}><Plus size={15} />导入</Button>
      <span title="AI 补齐将在 M2 开放"><Button variant="outline" disabled>AI 补齐</Button></span>
    </div>
  </details>;
}

function ExtraRefs({ project, busy, title, kind, onAddRef, onInspect }: Pick<MatrixProps, 'project' | 'onInspect'> & {
  title: string;
  kind: 'aux' | 'details';
  busy: boolean;
  onAddRef: (id: GarmentId) => void;
}) {
  const [garment] = project.garments;
  const refs = project.garments.flatMap((item) => item[kind]);
  return <details className={styles.group} open>
    <summary>{title}</summary>
    <div className={styles.refActions}>
      {project.garments.length > 1 ? <Popup label={`添加${title}`} trigger={<><Plus size={15} />添加{title}</>}>
        {(close) => project.garments.map((item: Garment) => <Button key={item.id} disabled={busy} onClick={() => {
          close(); onAddRef(item.id);
        }}>{GARMENT_CATEGORY_LABEL[item.category]}</Button>)}
      </Popup> : <Button onClick={() => onAddRef(garment.id)} disabled={busy || !garment}>
        <Plus size={15} />添加{title}
      </Button>}
      {refs.length === 0 && <span>暂无{title}</span>}
    </div>
    {refs.length > 0 && <div className={styles.grid}>
      {refs.map(({ id, assetId, label }) => {
        const asset = project.assets[assetId];
        const warning = asset && referenceResolutionWarning(asset, label || title, 'garment');
        return <button type="button" className={`${styles.thumb} ${styles.extra}`} key={id} title={label} aria-description={warning}
          onClick={() => onInspect(assetUrl(project.id, assetId, 'full'), label)}>
          <Thumbnail src={assetUrl(project.id, assetId)} label={label} warning={warning} />
        </button>;
      })}
    </div>}
  </details>;
}

function mergeImports(result: ImportResult, next: ImportResult): void {
  for (const asset of next.assets) {
    if (!result.assets.some(({ id }) => id === asset.id)) result.assets.push(asset);
  }
  result.errors.push(...next.errors);
}

async function readDroppedFiles(id: string, files: File[]): Promise<ImportResult> {
  const imported: ImportResult = { assets: [], errors: [], warnings: [] };
  for (const file of files) {
    try {
      if (file.size > LIMITS.maxImportBytes) {
        throw new StudioError(makeError('ASSET_UNSUPPORTED', file.name, { message: '图片文件不能超过 64 MB。' }));
      }
      const data = new Uint8Array(await file.arrayBuffer());
      mergeImports(imported, await window.api.assets.importBytes(id, data, file.name));
    } catch (err) {
      imported.errors.push(err instanceof StudioError ? err.appError :
        makeError('ASSET_READ_FAILED', `${file.name}：${err instanceof Error ? err.message : String(err)}`));
    }
  }
  return imported;
}

function checkImportErrors(errors: AppError[]): void {
  const first = errors[0];
  if (first) {
    throw new StudioError({
      ...first,
      detail: errors.map(({ detail, message }) => detail ? `${detail} · ${message}` : message).join('\n'),
    });
  }
}

function importResolutionNotice(assets: Asset[], commands: EditCommand[]): string | undefined {
  // 文件导入时尚未分配槽位。用最终编辑命令判断每张图的实际用途。
  const warnings = commands.flatMap((command) => {
    if (command.type !== 'assignSlot' && command.type !== 'addAux' && command.type !== 'addDetail') return [];
    const asset = assets.find(({ id }) => id === command.assetId);
    if (!asset) return [];
    const kind = command.type === 'assignSlot' ? command.target.type : 'garment';
    const label = asset.origin.type === 'import' ? asset.origin.fileName : '剪贴板图片';
    const warning = referenceResolutionWarning(asset, label, kind);
    return warning ? [warning] : [];
  });
  const [first] = warnings;
  if (warnings.length > 1) return first + '另有 ' + (warnings.length - 1) + ' 张分辨率偏低，请查看参考矩阵。';
  return first;
}

export function ReferenceMatrix({ project, selected, onSelect, onInspect, onError, onNotice }: MatrixProps) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [text, setText] = useState<TextState | null>(null);
  const [busy, setBusy] = useState(false);
  const operating = useRef(false);
  const slots = orderedSlots(project);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeText = () => setText(null);

  const run = useCallback(async (title: string, action: () => Promise<void>) => {
    if (operating.current) return;
    operating.current = true;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      onError(title, err);
    } finally {
      operating.current = false;
      setBusy(false);
    }
  }, [onError]);

  const apply = useCallback((command: EditCommand) => window.api.edit.apply(project.id, command), [project.id]);

  const place = useCallback(async (result: ImportResult, first?: SlotAddress, row?: SlotTarget) => {
    const commands = placeAssets(project, result.assets, first, row);
    // 目标槽位互不相同。并发发送可由主进程合并为一个后沿批次。
    await Promise.all(commands.map(apply));
    const warning = importResolutionNotice(result.assets, commands);
    if (warning) onNotice(warning);
    checkImportErrors(result.errors);
  }, [project, apply, onNotice]);

  useEffect(() => {
    function paste(event: KeyboardEvent) {
      const editable = event.target instanceof HTMLElement &&
        (event.target.isContentEditable || !!event.target.closest('input, textarea, select'));
      if (event.defaultPrevented || event.repeat || event.altKey || !(event.ctrlKey || event.metaKey) ||
          event.key.toLowerCase() !== 'v' || editable || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      closeMenu();
      const first = orderedSlots(project).find(({ key }) => key === selected);
      void run('粘贴素材失败', async () => place(await window.api.assets.importClipboard(project.id), first));
    }
    window.addEventListener('keydown', paste);
    return () => window.removeEventListener('keydown', paste);
  }, [project, selected, run, place, closeMenu]);

  function drop(event: DragEvent, address?: SlotAddress) {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    const files = Array.from(event.dataTransfer.files);
    closeMenu();
    if (address) onSelect(address.key);
    void run('导入素材失败', async () => place(await readDroppedFiles(project.id, files), address));
  }

  function pick(address?: SlotAddress, row?: SlotTarget) {
    void run('导入素材失败', async () => place(await window.api.assets.pickAndImport(project.id), address, row));
  }

  function addReferences(garmentId: GarmentId, kind: 'aux' | 'detail') {
    void run('添加参考失败', async () => {
      const result = await window.api.assets.pickAndImport(project.id);
      const commands = result.assets.map((asset) => referenceCommand(kind, garmentId, asset));
      await Promise.all(commands.map(apply));
      const warning = importResolutionNotice(result.assets, commands);
      if (warning) onNotice(warning);
      checkImportErrors(result.errors);
    });
  }

  function openMenu(state: MenuState) {
    if (operating.current) return;
    onSelect(state.key);
    setMenu(state);
  }

  function addressLabel({ target, angle }: SlotAddress): string {
    if (target.type === 'model') return `模特${ANGLE_LABEL[angle]}`;
    const letter = target.garmentId === 'g1' ? 'A' : 'B';
    return `服装 ${letter}${ANGLE_LABEL[angle]}`;
  }

  function editText(address: SlotAddress) {
    setText({ address, label: addressLabel(address), value: address.view.textDescription });
  }

  function saveText(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text || text.address.target.type !== 'garment' || !text.value.trim()) return;
    const { address: { angle }, value } = text;
    const { garmentId } = text.address.target;
    void run('保存文字描述失败', async () => {
      await apply({ type: 'setSlotTextOnly', garmentId, angle, text: value.trim() });
      closeText();
    });
  }

  function actions(address: SlotAddress): SlotMenuAction[] {
    const { target, angle, view } = address;
    const items: SlotMenuAction[] = [];
    const asset = view.assetId ? project.assets[view.assetId] : undefined;
    const label = addressLabel(address);
    const update = (command: EditCommand) => void run('更新素材失败', async () => { await apply(command); });
    const clear: EditCommand = { type: 'clearSlot', target, angle };
    if (asset) {
      items.push({ label: '查看原图', run: () => onInspect(assetUrl(project.id, asset.id, 'full'), label) });
      // 换槽或转为参考会登记为原图，AI 补图需保留确认状态和来源。
      if (view.source === 'original') {
        for (const destination of ANGLES.filter((item) => item !== angle)) {
          items.push({
            label: `设为${ANGLE_LABEL[destination]}`,
            run: () => void run('移动素材失败', async () => {
              await apply({ type: 'assignSlot', target, angle: destination, assetId: asset.id });
              await apply({ type: 'setSlotOptions', target, angle: destination, mirrored: view.mirrored, facing: 'unknown' });
              await apply(clear);
              const destinationSlot = slotAddress(target, destination, view);
              onSelect(destinationSlot.key);
            }),
          });
        }
        const garmentId = target.type === 'garment' ? target.garmentId : project.garments[0]!.id;
        for (const kind of ['aux', 'detail'] as const) {
          items.push({
            label: kind === 'aux' ? '设为辅助参考' : '设为特写',
            run: () => void run('移动素材失败', async () => {
              const updated = await apply(referenceCommand(kind, garmentId, asset));
              if (kind === 'aux' && view.mirrored) {
                const ref = updated.garments.find(({ id }) => id === garmentId)!.aux.at(-1)!;
                await apply({ type: 'updateAux', garmentId, auxId: ref.id, mirrored: true });
              }
              await apply(clear);
            }),
          });
        }
      }
      items.push({
        label: view.mirrored ? '取消水平镜像' : '水平镜像',
        run: () => void run('镜像失败', async () => {
          await apply({ type: 'setSlotOptions', target, angle, mirrored: !view.mirrored });
          if (target.type === 'garment' && !view.mirrored) onNotice('服装参考已水平镜像，非对称款式慎用。');
        }),
      });
      if (angle === 'side') {
        for (const [facing, facingLabel] of Object.entries(FACING) as [Facing, string][]) {
          items.push({
            label: `朝向 · ${facingLabel}`, checked: view.facing === facing,
            run: () => update({ type: 'setSlotOptions', target, angle, facing }),
          });
        }
      }
    }
    if (target.type === 'garment' && angle !== 'front') {
      items.push({
        label: view.source === 'text_only' ? '编辑文字描述' : '改用文字描述',
        run: () => editText(address),
      });
    }
    items.push({ label: view.source === 'empty' ? '导入图片' : '替换', run: () => pick(address) });
    if (view.source !== 'empty') items.push({ label: '清空', run: () => update(clear) });
    return items;
  }

  const address = menu && slots.find(({ key }) => key === menu.key);
  const rowProps = { project, selected, busy, onSelect, onMenu: openMenu, onDrop: drop, onText: editText };

  return <aside className={styles.matrix} aria-label="参考矩阵" aria-busy={busy} onDragOver={acceptFiles}
    onDrop={(event) => drop(event)}>
    <h2>参考矩阵</h2>
    <ReferenceRow {...rowProps} title="模特底图" row="模特" target={{ type: 'model' }}
      views={project.model.views} onImport={() => pick(undefined, { type: 'model' })} />
    {project.garments.map((garment, index) => {
      const category = GARMENT_CATEGORY_LABEL[garment.category];
      const title = index === 0 ? '服装 A' : '服装 B';
      const target: SlotTarget = { type: 'garment', garmentId: garment.id };
      return <ReferenceRow key={garment.id} {...rowProps} title={`${title} · ${category}`}
        row={`${title} ${category}`} target={target} views={garment.views} onImport={() => pick(undefined, target)} />;
    })}
    <ExtraRefs project={project} busy={busy} title="辅助参考" kind="aux" onInspect={onInspect} onAddRef={(id) => addReferences(id, 'aux')} />
    <ExtraRefs project={project} busy={busy} title="服装特写" kind="details" onInspect={onInspect} onAddRef={(id) => addReferences(id, 'detail')} />
    {menu && address && <SlotMenu {...menu} actions={actions(address)} close={closeMenu} />}
    {text && <Dialog title={`文字描述 · ${text.label}`} close={closeText}>
      <form className={styles.descriptionForm} onSubmit={saveText}>
        <label>服装文字描述
          <textarea autoFocus required value={text.value} onChange={(event) => setText({ ...text, value: event.target.value })} />
        </label>
        <p>使用文字描述生成时，需要这件服装的正面图。</p>
        <div className={styles.descriptionActions}>
          <Button onClick={closeText}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !text.value.trim()}>保存描述</Button>
        </div>
      </form>
    </Dialog>}
  </aside>;
}

export function ReferenceInspection({ src, label }: { src: string; label: string }) {
  return <img className={styles.inspection} src={src} alt={label} />;
}
