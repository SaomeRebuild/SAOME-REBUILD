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
});
