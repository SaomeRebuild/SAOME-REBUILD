import { describe, expect, it } from 'vitest';
import { formatPassValues } from './passFieldFormatter';
import { emptyPassValuesMetrics } from '../schemas/passValues';

const keys = ['stampsRemaining', 'totalStamps', 'availableRewards'] as const;
const snapshot = {
  metrics: { ...emptyPassValuesMetrics(), stampCount: 23, stampRewardsRedeemed: 1, stampBalance: 120 },
  expiryDate: null,
};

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
