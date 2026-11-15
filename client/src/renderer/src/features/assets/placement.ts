import { ANGLES, refKey } from '@shared/constants';
import type { EditCommand } from '@shared/ipc';
import type { Angle, Asset, GarmentId, Project, RefKey, SlotTarget, ViewSlot } from '@shared/types';

export interface SlotAddress {
  target: SlotTarget;
  angle: Angle;
  key: RefKey;
  view: ViewSlot;
}

export function slotAddress(target: SlotTarget, angle: Angle, view: ViewSlot): SlotAddress {
  const key = target.type === 'model' ? refKey.modelView(angle) : refKey.garmentView(target.garmentId, angle);
  return { target, angle, key, view };
}

export function sameTarget(a: SlotTarget, b: SlotTarget): boolean {
  return a.type === 'model' ? b.type === 'model' : b.type === 'garment' && a.garmentId === b.garmentId;
}

export function orderedSlots(project: Project): SlotAddress[] {
  return [
    ...ANGLES.map((angle) => slotAddress({ type: 'model' }, angle, project.model.views[angle])),
    ...project.garments.flatMap((garment) =>
      ANGLES.map((angle) => slotAddress({ type: 'garment', garmentId: garment.id }, angle, garment.views[angle]))),
  ];
}

export function referenceCommand(kind: 'aux' | 'detail', garmentId: GarmentId, asset: Asset): EditCommand {
  const uses = {
    garmentId,
    assetId: asset.id,
    label: asset.origin.type === 'import' ? asset.origin.fileName : kind === 'aux' ? '辅助参考' : '服装特写',
  };
  // D14：特写仅在用户手动加入时参与生成。
  return kind === 'aux' ? { type: 'addAux', ...uses, useIn: [...ANGLES] } : { type: 'addDetail', ...uses, useIn: [] };
}

export function placeAssets(
  project: Project, assets: Asset[], first?: SlotAddress, row?: SlotTarget,
): EditCommand[] {
  const slots = orderedSlots(project);
  const empty = slots.filter((slot) =>
    slot.key !== first?.key && slot.view.source === 'empty' && (!row || sameTarget(row, slot.target)));
  const assignments = first ? [first, ...empty] : empty;
  const garmentId = row?.type === 'garment' ? row.garmentId :
    first?.target.type === 'garment' ? first.target.garmentId : project.garments[0]!.id;
  return assets.map((asset, index) => {
    const slot = assignments[index];
    return slot
      ? { type: 'assignSlot', target: slot.target, angle: slot.angle, assetId: asset.id }
      : referenceCommand('aux', garmentId, asset);
  });
}
