import { OUTFIT_LABEL, OUTFIT_LAYOUT } from '@shared/constants';
import type { OutfitType } from '@shared/types';
import type { FittingTemplate } from '../src/main/prompt/catalog';

const introduction = [
  'Edit <Picture 1> in place as a realistic e-commerce fitting photograph.',
  'Use the exact same subject from <Picture 1>, including the face, hair, body proportions, stance, hands, and camera angle. Keep the original shoes, foot positions, and full-body head-to-toe framing.',
  '{{baseClothing}}',
  '{{pictureRoles}}',
].join('\n');

const angles = {
  front: 'Preserve the straight-on front pose. Keep the actual placement and scale of front closures, waist details, and visible trims.',
  side: 'Preserve the exact {{sideFacing}} from <Picture 1>. Use angled garment references only to gauge volume, silhouette projection, and drape. Keep the natural overlap of the near arm and waist.',
  back: 'Preserve the straight-on rear view and the original loose hair. Treat the original hair as a protected foreground layer: preserve its placement, spread, ends, and natural overlap with the garment. Render rear construction only where visible under the original hair and pose.',
};

const outfits: Record<OutfitType, { replacement: string; preserve: string }> = {
  top: {
    replacement: 'Replace only the original upper garment with {{g1}}.',
    preserve: 'Keep the original lower garment and its fit, color, and length. Match the new neckline, sleeve shape, hem, and closures.',
  },
  pants: {
    replacement: 'Replace only the original lower garment with {{g1}}.',
    preserve: 'Keep the original upper garment and how it sits at the waist. Match the new rise, waistband, leg shape, pockets, seams, and hems.',
  },
  skirt: {
    replacement: 'Replace only the original lower garment with {{g1}}.',
    preserve: 'Keep the original upper garment and its natural overlap at the waist. Match the new waistband, pleat placement, silhouette, and hem length. Retain any small waistband tabs, buttons, and closures in their exact positions where visible.',
  },
  dress: {
    replacement: 'Replace the original upper and lower garments with {{g1}}.',
    preserve: 'Keep the original shoes and any exposed areas outside the dress. Match the dress neckline, bodice, waist, skirt length, and silhouette.',
  },
  'top+pants': {
    replacement: 'Replace the original upper garment with {{g1}}. Also replace the original lower garment with {{g2}}.',
    preserve: 'Keep the two garments distinct. Match each garment’s construction, including the pants waistband, seams, pockets, and hems. Preserve the natural overlap of the top and waistband.',
  },
  'top+skirt': {
    replacement: 'Replace the original upper garment with {{g1}}. Also replace the original lower garment with {{g2}}.',
    preserve: 'Keep the two garments distinct and show their natural overlap at the waist. Match the skirt pleats, silhouette, and hem length; retain any tiny waistband tabs, buttons, and closures in their exact positions where visible.',
  },
};

export const fittingTemplates: FittingTemplate[] = (Object.keys(OUTFIT_LAYOUT) as OutfitType[]).map((outfitType) => {
  const { replacement, preserve } = outfits[outfitType];
  const frame = [
    replacement + ' ' + preserve,
    'Match the reference garment’s actual color, fit, fabric texture, opacity, and trim. Use the clothing references for garment construction only. Keep the subject, pose, and framing from <Picture 1>.',
  ].join(' ');
  const render = (angle: string) => [introduction, frame, angle, '{{textOnly}}'].join('\n\n');
  return {
    id: 'fitting/' + outfitType + '@1',
    kind: 'fitting',
    name: OUTFIT_LABEL[outfitType] + ' · 标准',
    outfitTypes: [outfitType],
    angles: { front: render(angles.front), side: render(angles.side), back: render(angles.back) },
    garmentDescription: '{{label}}: {{description}}',
  };
});
