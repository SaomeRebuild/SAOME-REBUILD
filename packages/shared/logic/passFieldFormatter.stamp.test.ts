import { describe, expect, it } from 'vitest';
import { formatPassValues } from './passFieldFormatter';
import { emptyPassValuesMetrics } from '../schemas/passValues';

const keys = ['stampsRemaining', 'totalStamps', 'availableRewards'] as const;
const snapshot = {
  metrics: { ...emptyPassValuesMetrics(), stampCount: 23, stampRewardsRedeemed: 1, stampBalance: 120 },
  expiryDate: null,
};

describe('reward points to next tier', () => {
  const rewardTiers = [{ name: 'First', threshold: 100 }, { name: 'Second', threshold: 200 }];
  it.each([
    [25, 'zh-TW', '75點'],
    [100, 'en', '100 pts'],
    [250, 'zh-TW', '0點'],
  ] as const)('formats the next threshold gap at %s points in %s', (pointsBalance, language, expected) => {
    const result = formatPassValues({
      cardType: 'reward_card', snapshot: { ...snapshot, metrics: { ...snapshot.metrics, pointsBalance } },
      rewardTiers, boundFieldKeys: ['pointsToNextTier'], language,
    });
    expect(result.properties.pointsToNextTier).toBe(expected);
  });
});

describe('coupon runtime display', () => {
  it('formats remaining count and amount discount with matching locale', () => {
    const result = formatPassValues({
      cardType: 'coupon_card', snapshot, coupon: { remainingCount: 3, discountType: 'amount_off', discountAmount: 10 },
      currency: 'TWD', language: 'zh-TW', boundFieldKeys: ['couponRemainingCount', 'couponDiscount'],
    });
    expect(result.properties).toMatchObject({ couponRemainingCount: '3張', couponDiscount: '10元折扣' });
  });

  it('omits the remaining count when no redeemed-count source exists', () => {
    const result = formatPassValues({
      cardType: 'coupon_card', snapshot, coupon: { discountType: 'amount_off', discountAmount: 10 },
      boundFieldKeys: ['couponRemainingCount', 'couponDiscount'],
    });
    expect(result.properties).not.toHaveProperty('couponRemainingCount');
    expect(result.properties.couponDiscount).toBe('10元折扣');
  });

  it('formats percent discount in English', () => {
    const result = formatPassValues({
      cardType: 'coupon_card', snapshot, coupon: { discountType: 'percent_off', discountPercent: 15 },
      language: 'en', boundFieldKeys: ['couponDiscount'],
    });
    expect(result.properties.couponDiscount).toBe('15% off');
  });
});

describe('runtime member level display', () => {
  it('emits the configured multipass tier name', () => {
    const result = formatPassValues({
      cardType: 'multipass', snapshot, multipassTiers: [{ name: 'Gold', stampsNeeded: 0, rewardType: 'amount_off', rewardValue: 10 }],
      boundFieldKeys: ['memberLevel'],
    });
    expect(result.properties.memberLevel).toBe('Gold');
  });

  it('emits the reward name for stamp cards', () => {
    const result = formatPassValues({ cardType: 'stamp_card', snapshot, stampGridRows: 2, rewardName: 'Free Drink', boundFieldKeys: ['memberLevel'] });
    expect(result.properties.memberLevel).toBe('Free Drink');
  });
});

describe('registration profile display', () => {
  const registrationProfile = { memberName: 'Wang Xiao Ming', phone: '+886912345678', email: 'a@b.com', birthday: '1990-01-15' };

  it.each(['stamp_card', 'membership_card', 'gift_card'] as const)(
    'emits the holder profile for %s',
    (cardType) => {
      const result = formatPassValues({
        cardType, snapshot, registrationProfile,
        boundFieldKeys: ['memberName', 'phone', 'email', 'birthday'],
      });
      expect(result.properties).toMatchObject(registrationProfile);
    },
  );

  it('does NOT emit the profile when the key is not bound', () => {
    const result = formatPassValues({ cardType: 'stamp_card', snapshot, registrationProfile, boundFieldKeys: ['phone'] });
    expect(result.properties).toMatchObject({ phone: '+886912345678' });
    expect(result.properties).not.toHaveProperty('email');
  });

  it('omits a profile field with no registered value', () => {
    const result = formatPassValues({
      cardType: 'stamp_card', snapshot, registrationProfile: { email: '' },
      boundFieldKeys: ['email', 'birthday'],
    });
    expect(result.properties).not.toHaveProperty('email');
    expect(result.properties).not.toHaveProperty('birthday');
  });
});

describe('stamp card runtime display', () => {
  it.each([
    ['zh-TW', '7個', '1個', '120元'],
    ['en', '7 stamps', '1 times', 'NT$ 120'],
  ] as const)('formats bound fields in %s', (language, remaining, rewards, balance) => {
    const result = formatPassValues({ cardType: 'stamp_card', snapshot, stampGridRows: 2, boundFieldKeys: keys, language });
    expect(result.properties).toEqual({ balance, stampsRemaining: remaining, totalStamps: '3/10', availableRewards: rewards });
  });

  it('emits only the bound stamp fields', () => {
    expect(formatPassValues({ cardType: 'stamp_card', snapshot, stampGridRows: 2, boundFieldKeys: ['totalStamps'] }).properties)
      .toEqual({ balance: '120元', totalStamps: '3/10' });
  });

  it.each([undefined, 0, -1, 1.5, 5, NaN])('omits stamp fields for invalid rows %s', (stampGridRows) => {
    expect(formatPassValues({ cardType: 'stamp_card', snapshot, stampGridRows, boundFieldKeys: keys }).properties)
      .toEqual({ balance: '120元' });
  });

  it('resets cycle progress and clamps redeemed rewards', () => {
    const result = formatPassValues({ cardType: 'stamp_card', snapshot: { ...snapshot, metrics: { ...snapshot.metrics, stampCount: 20, stampRewardsRedeemed: 4 } }, stampGridRows: 2, boundFieldKeys: keys });
    expect(result.properties).toMatchObject({ totalStamps: '0/10', stampsRemaining: '10個', availableRewards: '0個' });
  });

  it('does not apply stamp rules to other card types', () => {
    expect(formatPassValues({ cardType: 'reward_card', snapshot, stampGridRows: 2, boundFieldKeys: keys }).properties)
      .toEqual({ balance: '0元' });
  });
});
