import { describe, expect, it } from 'vitest';
import { computeStampRewardDiscount } from './stampReward';

const base = {
  rewardType: 'amount_off' as const,
  rewardValue: 10,
  maxDiscountAmount: null,
  rewardsToUse: 1,
  subtotal: 100,
};

describe('computeStampRewardDiscount', () => {
  it('amount_off: each reward takes a fixed amount off', () => {
    expect(computeStampRewardDiscount(base)).toEqual({ discount: 10, excessToBalance: 0, perReward: [10] });
  });

  it('amount_off: never discounts more than the subtotal', () => {
    expect(computeStampRewardDiscount({ ...base, rewardValue: 80, rewardsToUse: 2, subtotal: 100 }))
      .toEqual({ discount: 100, excessToBalance: 0, perReward: [80, 20] });
  });

  it('percent_off: applies sequentially on the remaining amount', () => {
    const r = computeStampRewardDiscount({ ...base, rewardType: 'percent_off', rewardValue: 10, rewardsToUse: 2, subtotal: 100 });
    expect(r).toEqual({ discount: 19, excessToBalance: 0, perReward: [10, 9] });
  });

  it('percent_off: excess above maxDiscountAmount is reported for stampBalance', () => {
    const r = computeStampRewardDiscount({ ...base, rewardType: 'percent_off', rewardValue: 50, maxDiscountAmount: 20, subtotal: 100 });
    expect(r).toEqual({ discount: 20, excessToBalance: 30, perReward: [20] });
  });

  it('percent_off: no ceiling means no excess', () => {
    const r = computeStampRewardDiscount({ ...base, rewardType: 'percent_off', rewardValue: 25, maxDiscountAmount: null, subtotal: 200 });
    expect(r).toEqual({ discount: 50, excessToBalance: 0, perReward: [50] });
  });

  it('zero rewards to use is a valid no-op', () => {
    expect(computeStampRewardDiscount({ ...base, rewardsToUse: 0 })).toEqual({ discount: 0, excessToBalance: 0, perReward: [] });
  });

  it.each([
    ['missing type', { rewardType: null }],
    ['zero value', { rewardValue: 0 }],
    ['negative value', { rewardValue: -5 }],
    ['fractional count', { rewardsToUse: 1.5 }],
    ['negative count', { rewardsToUse: -1 }],
    ['negative subtotal', { subtotal: -1 }],
    ['negative ceiling', { maxDiscountAmount: -1, rewardType: 'percent_off' as const }],
    ['NaN value', { rewardValue: Number.NaN }],
  ])('rejects invalid reward config (%s) instead of guessing', (_label, over) => {
    expect(computeStampRewardDiscount({ ...base, ...over })).toBeNull();
  });
});
