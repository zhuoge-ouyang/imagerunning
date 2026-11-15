import { GARMENT_DESCRIPTION_SECTIONS, LIMITS } from '@shared/constants';
import type { GarmentCategory } from '@shared/types';

const SHORT_DESCRIPTION_LENGTH = 200;
const CJK = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;
const closures = [
  '拉链', '纽扣', '钮扣', '扣', '钩', '系带', '抽绳', 'zip', 'zips', 'zipper', 'zippers',
  'button', 'buttons', 'buttoned', 'hook', 'hooks', 'lace-up', 'lacing', 'snap', 'snaps', 'fastening', 'fastenings', 'closure',
];

const synonyms: Record<string, readonly string[]> = {
  neckline: ['领', '开口', '镂空', '钥匙孔', 'neckline', 'neck', 'collar', 'collarless', 'keyhole', 'cut-out', 'cutout', 'neck opening'],
  closures,
  sleeves: ['袖', '肩', '吊带', 'sleeve', 'sleeves', 'sleeveless', 'shoulder', 'shoulders', 'spaghetti strap', 'straps'],
  body: ['衣长', '下摆', '衣襟', '分割线', '廓形', 'torso', 'hem', 'silhouette', 'panel', 'panels', 'fitted'],
  bodice: ['胸衣', '束腰', '束身', '骨线', '上身', 'corset', 'boning', 'bust', 'waist seam'],
  skirt: ['裙长', '裙摆', '裙褶', '百褶', '荷叶边', 'ruffle', 'ruffles', 'pleat', 'pleats', 'pleated', 'hem'],
  waist: ['腰头', '腰围', '高腰', '低腰', '腰带', 'waistband', 'waist', 'high-rise', 'low-rise', ...closures],
  legs: ['裤长', '裤型', '裤脚', '裤腿', '口袋', '直筒', '阔腿', '裤身', 'leg', 'legs', 'inseam', 'cuff', 'cuffs', 'pocket', 'pockets', 'straight-leg', 'wide-leg'],
  trims: ['蝴蝶结', '吊坠', '刺绣', '印花', '珠片', '飘带', '饰边', 'trim', 'bow', 'bows', 'ribbon', 'ribbons', 'pendant', 'embroidery', 'print', 'sequins'],
  fabric: ['蕾丝', '棉', '缎', '雪纺', '牛仔', '丝绒', '针织', '皮革', '光泽', '透明', 'lace', 'cotton', 'linen', 'satin', 'silk', 'chiffon', 'denim', 'velvet', 'knit', 'mesh', 'wool', 'tweed', 'leather'],
};

function englishWords(text: string): string {
  // 分开连字符和标点，避免把 button 误认成 buttonwood 等长词的一部分。
  return ' ' + (text.match(/[a-z]+/g)?.join(' ') ?? '') + ' ';
}

export function checkDescription(category: GarmentCategory, description: string) {
  const trimmed = description.trim();
  if (!trimmed) return { short: false, missing: [] };

  const text = trimmed.normalize('NFKC').toLowerCase();
  const characters = [...trimmed];
  const cjkCount = characters.filter((char) => CJK.test(char)).length;
  const length = characters.length - cjkCount + cjkCount * LIMITS.promptCjkWeight;
  const english = englishWords(text);
  const missing = GARMENT_DESCRIPTION_SECTIONS[category].filter(({ id, zh, en }) =>
    ![zh, en.toLowerCase(), ...(synonyms[id] ?? [])].some((term) =>
      CJK.test(term) ? text.includes(term) : english.includes(englishWords(term)),
    ),
  ).map(({ zh }) => zh);
  return { short: length < SHORT_DESCRIPTION_LENGTH, missing };
}
