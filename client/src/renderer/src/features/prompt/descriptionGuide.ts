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

const QUANTITATIVE_SUGGESTIONS = {
  length: '长度写得笼统。「膝盖以上」容易被画成及膝，建议写到身体部位，例如「大腿中部，裆下约一掌，膝盖完全露出」。',
  waist: '还没写腰线位置（自然腰、高腰或低腰）。',
  volume: '写了蓬但没写多蓬。建议写下摆宽约为腰宽几倍、有没有衬裙撑起。',
  color: '颜色只写了色名。建议写冷暖、深浅和饱和度，例如「冷调、低饱和的灰紫粉」。',
} as const;
type QuantitativeWarning = keyof typeof QUANTITATIVE_SUGGESTIONS;

const vagueLength = /膝盖(?:以上|以下)|膝上|膝下|及膝|过膝|短款|长款|中长|迷你|\b(?:above (?:the )?knee|knee[- ]length|short|long|mini|midi|maxi)\b/u;
const lengthDetail = /大腿|小腿|脚踝|裆下|臀下|[一半]掌|[几一二三四五六七八九两\d]指|厘米|公分|\b(?:thigh|calf|ankle|crotch|hand[- ]widths?|inches|inch|cm)\b/u;
const lengthNumber = /(?:裙长|裤长|下摆长度|长度|\b(?:length|inseam)\b)\s*(?:约|为|[:=])?\s*\d/u;
const waistPosition = /自然腰|高腰|中腰|低腰|腰线|\b(?:natural waist(?:line)?|(?:high|mid|low|dropped)[- ]waisted|(?:high|mid|low|dropped|drop)[- ]waist|(?:high|mid|low)[- ]rise|empire)\b/u;
const vagueVolume = /蓬|伞|\ba\s*字|\b(?:full|flared|puffy|dome|a[- ]line)\b/u;
const volumeDetail = /倍|衬裙|撑|\b(?:times|petticoats?|crinolines?|underskirts?)\b|\d\s*[×x](?![a-z])/u;
const colorName = /[粉红蓝紫绿黄灰棕驼橙]|(?<![厘毫分千\d])米|\b(?:pink|red|blue|purple|lilac|green|yellow|grey|gray|brown|beige|orange|mauve|lavender|navy)\b/u;
const colorDetail = /冷|暖|浅|深|淡|灰调|饱和|雾|莫兰迪|\b(?:cool|warm|light|pale|dark|deep|dusty|muted|bright|vivid|pastel|greyish|grayish|saturated|desaturated)\b/u;

export function checkQuantitativeDescription(category: GarmentCategory, description: string): QuantitativeWarning[] {
  const text = description.trim().normalize('NFKC').toLowerCase().replace(/[\u2010-\u2015]/g, '-');
  if (!text) return [];

  // Sleeve, ribbon and other detail descriptions should not describe the length or volume of the whole garment.
  const shape = text
    .replace(/\b(?:short|long|full|flared|puff(?:y|ed)?)\s+(?:(?:fitted|tulip|bell|lace|ribbon)\s+)*(?:sleeves?|straps?|ties?|tails?|bodice|length)\b/g, '')
    .replace(/\bfull[- ]length\b|蓬松?袖|伞袖/g, '');

  const warnings: QuantitativeWarning[] = [];
  if (category !== 'top') {
    if (vagueLength.test(shape) && !lengthDetail.test(text) && !lengthNumber.test(text)) warnings.push('length');
    if (!waistPosition.test(text)) warnings.push('waist');
  }
  if ((category === 'dress' || category === 'skirt') && vagueVolume.test(shape) && !volumeDetail.test(text)) warnings.push('volume');
  if (colorName.test(text) && !colorDetail.test(text)) warnings.push('color');
  return warnings;
}

export function descriptionSuggestions(category: GarmentCategory, value: string): string[] {
  const { short, missing } = checkDescription(category, value);
  return [
    ...(short ? ['描述偏短，模型按字面发挥，结构容易画错。建议按节写清。'] : []),
    ...(missing.length ? ['还没写到：' + missing.join('、') + '（不适用可以忽略）'] : []),
    ...checkQuantitativeDescription(category, value).map((topic) => QUANTITATIVE_SUGGESTIONS[topic]),
  ];
}

export function countEquivalentCharacters(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    if (CJK.test(char)) cjk++;
    else other++;
  }
  return other + cjk * LIMITS.promptCjkWeight;
}

export function checkDescription(category: GarmentCategory, description: string) {
  const trimmed = description.trim();
  if (!trimmed) return { short: false, missing: [] };

  const text = trimmed.normalize('NFKC').toLowerCase();
  const length = countEquivalentCharacters(trimmed);
  const english = englishWords(text);
  const missing = GARMENT_DESCRIPTION_SECTIONS[category].filter(({ id, zh, en }) =>
    ![zh, en.toLowerCase(), ...(synonyms[id] ?? [])].some((term) =>
      CJK.test(term) ? text.includes(term) : english.includes(englishWords(term)),
    ),
  ).map(({ zh }) => zh);
  return { short: length < SHORT_DESCRIPTION_LENGTH, missing };
}
