import { describe, expect, it } from 'vitest';
import { checkQuantitativeDescription } from '../../src/renderer/src/features/prompt/descriptionGuide';

// P0-4 fit 用例实际提交的服装描述。
export const QUANTIFIED_DRESS = "Dusty lilac-pink very short mini dress with a deeply cinched natural waist and a very full, stiff dome-shaped skirt that ends at upper-to-mid thigh, far above the knee.\nNeckline & openings: wide square neckline with crisp straight edges.\nSleeves: short tulip puff sleeves with overlapping petal-shaped layers that wrap over the shoulders like a small cropped shrug.\nBodice: short fitted bodice that ends at the natural waist (not a dropped waist), with a curved, slightly V-shaped seam under the bust and curved princess seams; a narrow flat center-front panel runs from the bust seam down to the hem.\nSkirt: very short; the hem sits at upper-to-mid thigh, about one hand-width below the crotch, with most of the thigh and the whole knee bare. The side panels are densely gathered at the high hip and puff out into a dome held up by a petticoat, about three times as wide at the hem as at the waist; the center-front panel stays flat.\nTrims: seven small pink ribbon bows with a rhinestone center: one at each corner of the square neckline, one at center front just below the bust seam, one on each hip, one at center front on the lower skirt, and one near the hem on the wearer's left.\nFabric: smooth, opaque matte twill in a cool dusty lilac-pink (mauve) with a slight purple undertone, not a warm pink or peach; soft sheen; no lace.";

describe('T6c 描述量化提醒', () => {
  it('用中文区分笼统裙长、腰线、蓬度和颜色', () => {
    expect(checkQuantitativeDescription('dress', '粉色连衣裙，长度在膝盖以上，蓬蓬的 A 字裙摆，方领泡泡袖。'))
      .toEqual(['length', 'waist', 'volume', 'color']);
  });

  it('P0-4 的定量描述没有量化提醒', () => {
    expect(checkQuantitativeDescription('dress', QUANTIFIED_DRESS)).toEqual([]);
  });

  it('支持英文混合大小写和标点', () => {
    expect(checkQuantitativeDescription('skirt', 'PINK A–LINE skirt, ABOVE THE KNEE.')).toEqual(['length', 'waist', 'volume', 'color']);
    expect(checkQuantitativeDescription('skirt', 'Cool muted pink, above the knee by 2 inches, natural waist. Flared hem 3× waist width.'))
      .toEqual([]);
    expect(checkQuantitativeDescription('dress', 'Knee-length, low rise, pale lilac, held by a crinoline.')).toEqual(['length']);
  });

  it('裤装识别身体部位和中腰，shorts 不等于 short', () => {
    expect(checkQuantitativeDescription('pants', '直筒牛仔短裤，裤长到大腿中部，中腰')).toEqual([]);
    expect(checkQuantitativeDescription('pants', 'Black shorts, mid-rise.')).toEqual([]);
    expect(checkQuantitativeDescription('pants', 'Black short pants, mid-rise.')).toEqual(['length']);
  });

  it('上衣只检查颜色，跳过黑白和普通英文子串', () => {
    expect(checkQuantitativeDescription('top', 'Blue short A-line top.')).toEqual(['color']);
    expect(checkQuantitativeDescription('top', 'A warm blue top.')).toEqual([]);
    expect(checkQuantitativeDescription('top', 'Black, white and embroidered with a covered zipper.')).toEqual([]);
    expect(checkQuantitativeDescription('top', '黑白上衣，纽扣间隔约3厘米。')).toEqual([]);
    expect(checkQuantitativeDescription('top', '灰色羊毛上衣')).toEqual(['color']);
  });

  it('写明独立的长度数字和蓬度支撑时通过', () => {
    expect(checkQuantitativeDescription('dress', '短款，裙长 40，自然腰，A字裙有衬裙撑起。')).toEqual([]);
    expect(checkQuantitativeDescription('dress', '膝盖以上，自然腰，白裙，裙摆是腰宽3倍，缀5枚纽扣。')).toEqual(['length']);
    expect(checkQuantitativeDescription('dress', 'Midi dress, dress length: 105, natural waist, off-white, full-length ribbon ties.'))
      .toEqual([]);
  });

  it('短袖或蓬袖不代表整件长度或裙摆蓬度，空白无提醒', () => {
    expect(checkQuantitativeDescription('dress', 'White dress with a natural waist, short tulip sleeves and puffy sleeves.'))
      .toEqual([]);
    expect(checkQuantitativeDescription('dress', ' \n')).toEqual([]);
  });
});
