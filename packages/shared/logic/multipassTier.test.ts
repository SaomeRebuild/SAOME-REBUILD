/**
 * Multipass tier resolution + formatting — test contract.
 *
 * @module shared/logic/multipassTier.test
 *
 * Pins three separate contracts:
 *
 *   1. `resolveMultipassTier` — the tier ladder resolution, including
 *      the three "To Next Tier" rules the plan specifies:
 *        - 3-1: first tier needs n > 0 stamps → the gap is n
 *        - 3-2: first tier needs 0 stamps and there is NO further tier
 *                → the gap is 0 (the holder already qualifies)
 *        - 3-3: first tier needs 0 stamps and a further tier exists
 *                → the gap is that further tier's threshold
 *   2. The three formatters' "number + unit" contract, keyed by the
 *      TEMPLATE's language (not the reader's locale).
 *   3. `normalizeMultipassTiers` — corrupt rows are DROPPED, not
 *      repaired.
 *
 * Rule references:
 *   - Rule 023 § Shared Package 邊界 — pure function, no I/O.
 *   - Rule 024 § Mobile Future-Proof — no platform API used.
 */

import { describe, it, expect } from 'vitest';
import {
  formatMultipassCompleted,
  formatMultipassPointsToNextTier,
  formatMultipassRewardContent,
  normalizeMultipassTiers,
  resolveMultipassTier,
  type MultipassTierConfig,
} from './multipassTier';

function tier(overrides: Partial<MultipassTierConfig> = {}): MultipassTierConfig {
  return {
    name: '新戶禮',
    stampsNeeded: 0,
    rewardType: 'amount_off',
    rewardValue: 10,
    ...overrides,
  };
}

describe('resolveMultipassTier', () => {
  it('returns an empty resolution for an empty ladder', () => {
    expect(resolveMultipassTier([], 0)).toEqual({
      current: null,
      next: null,
      stampsToNextTier: 0,
    });
    expect(resolveMultipassTier(null as never, 5)).toEqual({
      current: null,
      next: null,
      stampsToNextTier: 0,
    });
  });

  it('rule 3-1 — a first tier that needs n > 0 stamps leaves a gap of n', () => {
    // The holder has no stamps, so the ONLY tier is unreached — it is
    // both the fallback current tier AND the next tier to work toward.
    const result = resolveMultipassTier([tier({ stampsNeeded: 2 })], 0);
    expect(result.current?.stampsNeeded).toBe(2);
    expect(result.next?.stampsNeeded).toBe(2);
    expect(result.stampsToNextTier).toBe(2);
  });

  it('rule 3-2 — a welcome tier with no further tier leaves a gap of 0', () => {
    const result = resolveMultipassTier([tier({ stampsNeeded: 0 })], 0);
    expect(result.current?.stampsNeeded).toBe(0);
    expect(result.next).toBeNull();
    expect(result.stampsToNextTier).toBe(0);
  });

  it('rule 3-3 — a welcome tier followed by another tier leaves that tier threshold as the gap', () => {
    const result = resolveMultipassTier(
      [tier({ name: '新戶禮', stampsNeeded: 0 }), tier({ name: 'VIP', stampsNeeded: 5 })],
      0,
    );
    expect(result.current?.name).toBe('新戶禮');
    expect(result.next?.name).toBe('VIP');
    expect(result.stampsToNextTier).toBe(5);
  });

  it('a holder inside a tier sees the NEXT tier as next', () => {
    const result = resolveMultipassTier(
      [tier({ name: 'A', stampsNeeded: 0 }), tier({ name: 'B', stampsNeeded: 5 })],
      5,
    );
    expect(result.current?.name).toBe('B');
    expect(result.next).toBeNull();
    expect(result.stampsToNextTier).toBe(0);
  });

  it('the gap shrinks as the holder accumulates stamps', () => {
    const ladder = [tier({ name: 'A', stampsNeeded: 0 }), tier({ name: 'B', stampsNeeded: 10 })];
    expect(resolveMultipassTier(ladder, 0).stampsToNextTier).toBe(10);
    expect(resolveMultipassTier(ladder, 4).stampsToNextTier).toBe(6);
    expect(resolveMultipassTier(ladder, 10).stampsToNextTier).toBe(0);
  });

  it('sorts the ladder by threshold, ignoring the caller order', () => {
    const result = resolveMultipassTier(
      [tier({ name: 'C', stampsNeeded: 10 }), tier({ name: 'A', stampsNeeded: 0 })],
      0,
    );
    expect(result.current?.name).toBe('A');
    expect(result.next?.name).toBe('C');
  });

  it('treats a NaN / -Infinity stamp count as zero', () => {
    const ladder = [tier({ stampsNeeded: 3 })];
    expect(resolveMultipassTier(ladder, Number.NaN).stampsToNextTier).toBe(3);
    expect(
      resolveMultipassTier(ladder, Number.NEGATIVE_INFINITY).stampsToNextTier,
    ).toBe(3);
  });

  it('resolves +Infinity to the top tier', () => {
    const result = resolveMultipassTier(
      [tier({ name: 'A', stampsNeeded: 0 }), tier({ name: 'B', stampsNeeded: 5 })],
      Number.POSITIVE_INFINITY,
    );
    expect(result.current?.name).toBe('B');
    expect(result.next).toBeNull();
    expect(result.stampsToNextTier).toBe(0);
  });

  it('never returns a negative gap', () => {
    const result = resolveMultipassTier(
      [tier({ name: 'A', stampsNeeded: 0 }), tier({ name: 'B', stampsNeeded: 5 })],
      99,
    );
    expect(result.stampsToNextTier).toBe(0);
  });
});

describe('formatMultipassCompleted', () => {
  it('renders the unit in the TEMPLATE language', () => {
    expect(formatMultipassCompleted(0, 'zh-TW')).toBe('0次');
    expect(formatMultipassCompleted(0, 'en')).toBe('0x');
    expect(formatMultipassCompleted(3, 'zh-TW')).toBe('3次');
    expect(formatMultipassCompleted(3, 'en')).toBe('3x');
  });

  it('renders a non-finite count as the em-dash placeholder', () => {
    expect(formatMultipassCompleted(Number.NaN, 'zh-TW')).toBe('—');
    expect(formatMultipassCompleted(Number.POSITIVE_INFINITY, 'en')).toBe('—');
  });
});

describe('formatMultipassPointsToNextTier', () => {
  it('renders the unit in the TEMPLATE language', () => {
    expect(formatMultipassPointsToNextTier(0, 'zh-TW')).toBe('0次集滿');
    expect(formatMultipassPointsToNextTier(0, 'en')).toBe('0x to complete');
    expect(formatMultipassPointsToNextTier(2, 'zh-TW')).toBe('2次集滿');
    expect(formatMultipassPointsToNextTier(2, 'en')).toBe('2x to complete');
  });

  it('renders a non-finite count as the em-dash placeholder', () => {
    expect(formatMultipassPointsToNextTier(Number.NaN, 'en')).toBe('—');
  });
});

describe('formatMultipassRewardContent', () => {
  it('renders an amount reward in the TEMPLATE language + currency', () => {
    expect(formatMultipassRewardContent(tier({ rewardType: 'amount_off', rewardValue: 10 }), 'TWD', 'zh-TW')).toBe('10元折扣');
    expect(formatMultipassRewardContent(tier({ rewardType: 'amount_off', rewardValue: 10 }), 'TWD', 'en')).toBe('NT$10 off');
    expect(formatMultipassRewardContent(tier({ rewardType: 'amount_off', rewardValue: 10 }), 'ZAR', 'en')).toBe('R10 off');
    // The rand symbol is a currency mark, not a translated unit, so it
    // stays in front in both languages.
    expect(formatMultipassRewardContent(tier({ rewardType: 'amount_off', rewardValue: 10 }), 'ZAR', 'zh-TW')).toBe('R10 off');
  });

  it('renders a percent reward in the TEMPLATE language', () => {
    expect(formatMultipassRewardContent(tier({ rewardType: 'percent_off', rewardValue: 10 }), 'TWD', 'zh-TW')).toBe('10%折扣');
    expect(formatMultipassRewardContent(tier({ rewardType: 'percent_off', rewardValue: 10 }), 'TWD', 'en')).toBe('10% off');
    expect(formatMultipassRewardContent(tier({ rewardType: 'percent_off', rewardValue: 10 }), 'ZAR', 'en')).toBe('10% off');
  });

  it('drops trailing zeros on a fractional amount', () => {
    expect(formatMultipassRewardContent(tier({ rewardValue: 8.5 }), 'TWD', 'en')).toBe('NT$8.5 off');
    expect(formatMultipassRewardContent(tier({ rewardValue: 10.256 }), 'TWD', 'en')).toBe('NT$10.26 off');
  });

  it('renders a non-finite reward value as the em-dash placeholder', () => {
    expect(formatMultipassRewardContent(tier({ rewardValue: Number.NaN }), 'TWD', 'zh-TW')).toBe('—');
    expect(
      formatMultipassRewardContent(tier({ rewardValue: Number.POSITIVE_INFINITY }), 'TWD', 'en'),
    ).toBe('—');
  });
});

describe('normalizeMultipassTiers', () => {
  it('maps the persisted shape onto the resolver shape', () => {
    expect(
      normalizeMultipassTiers([
        { name: 'A', stampsNeeded: 0, rewardType: 'amount_off', rewardValue: 10 },
      ]),
    ).toEqual([
      { name: 'A', stampsNeeded: 0, rewardType: 'amount_off', rewardValue: 10 },
    ]);
  });

  it('drops rows with a missing reward type or a non-finite number', () => {
    expect(
      normalizeMultipassTiers([
        { name: 'A', stampsNeeded: 0, rewardType: null, rewardValue: 10 },
        { name: 'B', stampsNeeded: Number.NaN, rewardType: 'amount_off', rewardValue: 10 },
        { name: 'C', stampsNeeded: 1, rewardType: 'amount_off', rewardValue: null },
      ]),
    ).toEqual([]);
  });

  it('returns an empty array for absent tiers', () => {
    expect(normalizeMultipassTiers(undefined)).toEqual([]);
    expect(normalizeMultipassTiers(null)).toEqual([]);
  });
});
