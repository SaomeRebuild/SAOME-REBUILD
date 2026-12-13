import { describe, it, expect } from 'vitest';
import { computeScannerDeltas, isVisitCounted, type ScannerActionInput } from './scannerActions';
import { emptyPassValuesMetrics } from '../schemas/passValues';

const NOW = '2026-12-10T12:00:00.000Z';
function base(over: Partial<ScannerActionInput> = {}): ScannerActionInput {
  return {
    cardType: 'reward_card',
    settings: { earningMode: 'based_on_spending', rewardTiers: [{ name: 'base', threshold: 1, pointsPerSpendAmount: 100, pointsPerSpendPoints: 1 }] },
    snapshot: { metrics: { ...emptyPassValuesMetrics(), pointsBalance: 50 }, expiryDate: null },
    kind: 'checkout', amount: 250, now: NOW, lastVisitAt: null,
    ...over,
  };
}

describe('scannerActions', () => {
  it('reward checkout: template rate only, staff enters amount', () => {
    const r = computeScannerDeltas(base());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.deltas).toContainEqual({ metric: 'spendAccumulated', delta: 250 });
    expect(r.deltas).toContainEqual({ metric: 'pointsBalance', delta: 2 });
    expect(r.deltas).toContainEqual({ metric: 'visitCount', delta: 1 });
  });

  it('membership checkout: manual discount percent controls recorded spend', () => {
    const r = computeScannerDeltas(base({ cardType: 'membership_card', kind: 'membership_discount_checkout', amount: 1000, discountPercent: 10 }));
    expect(r).toMatchObject({ ok: true, tierPercent: 10 });
    if (!r.ok) return;
    expect(r.deltas).toContainEqual({ metric: 'spendAccumulated', delta: 900 });
  });

  it('visit 24h boundary: 23h59m skips, exactly 24h counts', () => {
    expect(isVisitCounted('2026-12-09T12:01:00.000Z', NOW)).toBe(false);
    expect(isVisitCounted('2026-12-09T12:00:00.000Z', NOW)).toBe(true);
    const r = computeScannerDeltas(base({ kind: 'visit', lastVisitAt: '2026-12-09T12:01:00.000Z' }));
    expect(r).toMatchObject({ ok: true, visitCounted: false, deltas: [] });
  });

  it('checkout within 24h still records spend/points but not visit', () => {
    const r = computeScannerDeltas(base({ lastVisitAt: '2026-12-10T01:00:00.000Z' }));
    if (!r.ok) throw new Error('expected ok');
    expect(r.deltas.find((d) => d.metric === 'visitCount')).toBeUndefined();
    expect(r.deltas).toContainEqual({ metric: 'pointsBalance', delta: 2 });
  });

  it('cashback tier resolves from spend after purchase', () => {
    const r = computeScannerDeltas(base({
      cardType: 'cashback_card',
      settings: { cashbackTiers: [{ name: 'vip', thresholdSpend: 1000, cashbackPercent: 5 }, { name: 'base', thresholdSpend: 0, cashbackPercent: 1 }] },
      amount: 200,
      snapshot: { metrics: { ...emptyPassValuesMetrics(), spendAccumulated: 900 }, expiryDate: null },
    }));
    if (!r.ok) throw new Error('expected ok');
    expect(r.tierPercent).toBe(5);
    expect(r.deltas).toContainEqual({ metric: 'cashbackBalance', delta: 10 });
  });

  it('refund over-reversal and gift overspend are rejected, never clamped', () => {
    const refund = computeScannerDeltas(base({ kind: 'refund', amount: 999 }));
    expect(refund).toMatchObject({ ok: false, code: 'insufficient_balance' });
    const gift = computeScannerDeltas(base({ cardType: 'gift_card', kind: 'gift_spend', pointsToSpend: 1 }));
    expect(gift).toMatchObject({ ok: false, code: 'insufficient_balance' });
  });

  it('stamp redeem requires an available cycle', () => {
    const none = computeScannerDeltas(base({ cardType: 'stamp_card', kind: 'redeem_stamp_reward', settings: { stampGridRows: 2 } }));
    expect(none).toMatchObject({ ok: false, code: 'no_reward_available' });
    const ok = computeScannerDeltas(base({
      cardType: 'stamp_card', kind: 'redeem_stamp_reward', settings: { stampGridRows: 2 },
      snapshot: { metrics: { ...emptyPassValuesMetrics(), stampCount: 10 }, expiryDate: null },
    }));
    expect(ok).toMatchObject({ ok: true, deltas: [{ metric: 'stampRewardsRedeemed', delta: 1 }] });
  });

  it('checkout with no earn rule records spend only (no guessed default)', () => {
    const r = computeScannerDeltas(base({ settings: {}, amount: 500 }));
    if (!r.ok) throw new Error('expected ok');
    expect(r.deltas.find((d) => d.metric === 'pointsBalance')).toBeUndefined();
    expect(r.estimatedPoints).toBe(0);
  });

  describe('stamp card operations', () => {
    const stampBase = (over: Partial<ScannerActionInput> = {}) => base({
      cardType: 'stamp_card',
      settings: { stampGridRows: 2, stampAccrualMode: 'per_stamp' },
      snapshot: { metrics: { ...emptyPassValuesMetrics(), stampCount: 10 }, expiryDate: null },
      kind: 'stamp_checkout',
      amount: 100,
      ...over,
    });

    it('stamp_checkout records spend, used rewards, excess and the visit', () => {
      const r = computeScannerDeltas(stampBase({
        rewardsToUse: 1,
        settings: { stampGridRows: 2, stampAccrualMode: 'per_stamp', rewardType: 'percent_off', rewardValue: 50, maxDiscountAmount: 20 },
      }));
      if (!r.ok) throw new Error('expected ok');
      expect(r.deltas).toContainEqual({ metric: 'spendAccumulated', delta: 100 });
      expect(r.deltas).toContainEqual({ metric: 'stampRewardsRedeemed', delta: 1 });
      expect(r.deltas).toContainEqual({ metric: 'stampBalance', delta: 30 });
      expect(r.deltas).toContainEqual({ metric: 'visitCount', delta: 1 });
      expect(r.estimatedPoints).toBe(20);
    });

    it('stamp_checkout rejects more rewards than available', () => {
      const r = computeScannerDeltas(stampBase({ rewardsToUse: 2 }));
      expect(r).toMatchObject({ ok: false, code: 'no_reward_available' });
    });

    it('stamp_checkout rejects an invalid reward configuration', () => {
      const r = computeScannerDeltas(stampBase({ rewardsToUse: 1, settings: { stampGridRows: 2, rewardType: 'percent_off' } }));
      expect(r).toMatchObject({ ok: false, code: 'invalid_input' });
    });

    it('stamp_checkout earns stamps by accrual mode', () => {
      const visit = computeScannerDeltas(stampBase({
        settings: { stampGridRows: 2, stampAccrualMode: 'per_visit', stampsPerVisitCount: 10, stampsPerVisitStamps: 1 },
      }));
      if (!visit.ok) throw new Error('expected ok');
      expect(visit.deltas).toContainEqual({ metric: 'stampCount', delta: 1 });

      const spend = computeScannerDeltas(stampBase({
        amount: 250,
        settings: { stampGridRows: 2, stampAccrualMode: 'per_spend', stampsPerSpendAmount: 100, stampsPerSpendStamps: 2 },
      }));
      if (!spend.ok) throw new Error('expected ok');
      expect(spend.deltas).toContainEqual({ metric: 'stampCount', delta: 4 });
    });

    it('unstamp removes stamps and never goes below zero', () => {
      const ok = computeScannerDeltas(stampBase({ kind: 'unstamp', stamps: 2 }));
      if (!ok.ok) throw new Error('expected ok');
      expect(ok.deltas).toEqual([{ metric: 'stampCount', delta: -2 }]);

      const tooMany = computeScannerDeltas(stampBase({
        kind: 'unstamp', stamps: 20,
        snapshot: { metrics: { ...emptyPassValuesMetrics(), stampCount: 1 }, expiryDate: null },
      }));
      expect(tooMany).toMatchObject({ ok: false, code: 'insufficient_balance' });
    });

    it('stamp_refund reverses spend, balance and redeemed rewards', () => {
      const r = computeScannerDeltas(stampBase({
        kind: 'stamp_refund', amount: 100, stampBalanceToReverse: 30, rewardsToReverse: 1,
        snapshot: { metrics: { ...emptyPassValuesMetrics(), spendAccumulated: 500, stampCount: 10, stampBalance: 30, stampRewardsRedeemed: 1 }, expiryDate: null },
      }));
      if (!r.ok) throw new Error('expected ok');
      expect(r.deltas).toEqual([
        { metric: 'spendAccumulated', delta: -100 },
        { metric: 'stampBalance', delta: -30 },
        { metric: 'stampRewardsRedeemed', delta: -1 },
      ]);
    });

    it('stamp_refund over-reversal is rejected, never clamped', () => {
      const r = computeScannerDeltas(stampBase({
        kind: 'stamp_refund', amount: 100, stampBalanceToReverse: 5,
        snapshot: { metrics: { ...emptyPassValuesMetrics(), spendAccumulated: 50 }, expiryDate: null },
      }));
      expect(r).toMatchObject({ ok: false, code: 'insufficient_balance' });
    });
  });
});
