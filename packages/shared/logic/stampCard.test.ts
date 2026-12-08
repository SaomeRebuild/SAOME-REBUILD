import { describe, expect, it } from 'vitest';
import { calculateStampCard } from './stampCard';
import { emptyPassValuesMetrics, passEventSchema, passValuesSnapshotSchema } from '../schemas/passValues';
import { applyEvent, reducePassValues } from './passValueCalculator';

const at = '2026-12-09T00:00:00Z';

describe('stamp runtime contract', () => {
  it('defaults legacy snapshots and registration metrics to zero redemptions', () => {
    const { stampRewardsRedeemed: omitted, ...legacy } = emptyPassValuesMetrics();
    void omitted;
    expect(passValuesSnapshotSchema.parse({ metrics: legacy, expiryDate: null }).metrics.stampRewardsRedeemed).toBe(0);
    const event = passEventSchema.parse({ type: 'registered', at, payload: { metrics: legacy, expiryDate: null } });
    expect(reducePassValues([event]).metrics.stampRewardsRedeemed).toBe(0);
  });

  it.each([-1, 0.5, Infinity, NaN])('rejects invalid redemption counts %s', (value) => {
    expect(passValuesSnapshotSchema.safeParse({ metrics: { ...emptyPassValuesMetrics(), stampRewardsRedeemed: value }, expiryDate: null }).success).toBe(false);
  });

  it('folds redemptions identically in full and incremental calculations', () => {
    const registered = passEventSchema.parse({ type: 'registered', at, payload: { metrics: emptyPassValuesMetrics(), expiryDate: null } });
    const stamps = passEventSchema.parse({ type: 'metric_delta', at, payload: { metric: 'stampCount', delta: 23 } });
    const redeemed = passEventSchema.parse({ type: 'metric_delta', at, payload: { metric: 'stampRewardsRedeemed', delta: 1 } });
    const full = reducePassValues([registered, stamps, redeemed]);
    expect(applyEvent(reducePassValues([registered, stamps]), redeemed)).toEqual(full);
    expect(full.metrics.stampCount).toBe(23);
    expect(full.metrics.stampRewardsRedeemed).toBe(1);
  });

  it('rejects fractional redemption deltas', () => {
    expect(passEventSchema.safeParse({ type: 'metric_delta', at, payload: { metric: 'stampRewardsRedeemed', delta: 0.5 } }).success).toBe(false);
  });
});

describe('calculateStampCard', () => {
  it.each([
    [0, 0, 0, 10, 0],
    [3, 0, 3, 7, 0],
    [10, 0, 0, 10, 1],
    [23, 1, 3, 7, 1],
    [20, 2, 0, 10, 0],
  ])('derives progress for %s stamps and %s redemptions', (count, redeemed, progress, remaining, rewards) => {
    expect(calculateStampCard(2, count, redeemed)).toEqual({ capacity: 10, currentCycleStamps: progress, completedCycles: Math.floor(count / 10), stampsRemaining: remaining, availableRewards: rewards });
  });

  it('recalculates from latest capacity and retains past redemption debt', () => {
    expect(calculateStampCard(3, 23, 1)).toMatchObject({ currentCycleStamps: 8, stampsRemaining: 7, availableRewards: 0 });
    expect(calculateStampCard(4, 23, 2)?.availableRewards).toBe(0);
    expect(calculateStampCard(4, 60, 2)?.availableRewards).toBe(1);
  });

  it.each([undefined, 0, -1, 1.5, 5, NaN, Infinity])('omits invalid capacity %s', (rows) => {
    expect(calculateStampCard(rows, 3)).toBeNull();
  });

  it.each([-1, 0.5, NaN, Infinity])('omits invalid counters %s', (count) => {
    expect(calculateStampCard(2, count)).toBeNull();
    expect(calculateStampCard(2, 3, count)).toBeNull();
  });
});
