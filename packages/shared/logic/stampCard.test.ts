import { describe, expect, it } from 'vitest';
import {
  calculateStampCard,
  canGrantStamp,
  computeStampEarn,
  computeStampFillCount,
  resolveStampAccrualMode,
} from './stampCard';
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

describe('resolveStampAccrualMode', () => {
  it('reads the configured mode', () => {
    expect(resolveStampAccrualMode({ stampAccrualMode: 'per_visit' })).toBe('per_visit');
    expect(resolveStampAccrualMode({ stampAccrualMode: 'per_spend' })).toBe('per_spend');
    expect(resolveStampAccrualMode({ stampAccrualMode: 'per_stamp' })).toBe('per_stamp');
  });

  it('falls back to per_stamp (operator mode) when unset', () => {
    expect(resolveStampAccrualMode(null)).toBe('per_stamp');
    expect(resolveStampAccrualMode({ stampAccrualMode: null })).toBe('per_stamp');
    expect(resolveStampAccrualMode({})).toBe('per_stamp');
  });
});

describe('computeStampEarn', () => {
  it('per_stamp never earns automatically', () => {
    expect(computeStampEarn({ mode: 'per_stamp', amount: 500, visitCounted: true })).toBe(0);
  });

  it('per_visit grants the configured stamps only when the visit counts', () => {
    const settings = { stampsPerVisitCount: 10, stampsPerVisitStamps: 1 };
    expect(computeStampEarn({ mode: 'per_visit', settings, visitCounted: true })).toBe(1);
    expect(computeStampEarn({ mode: 'per_visit', settings, visitCounted: false })).toBe(0);
  });

  it('per_spend grants floor(amount / N) * M', () => {
    const settings = { stampsPerSpendAmount: 100, stampsPerSpendStamps: 2 };
    expect(computeStampEarn({ mode: 'per_spend', settings, amount: 250, visitCounted: true })).toBe(4);
    expect(computeStampEarn({ mode: 'per_spend', settings, amount: 99, visitCounted: true })).toBe(0);
  });

  it('incomplete configuration earns nothing (no guess)', () => {
    expect(computeStampEarn({ mode: 'per_spend', settings: { stampsPerSpendAmount: 100 }, amount: 500, visitCounted: true })).toBe(0);
    expect(computeStampEarn({ mode: 'per_visit', settings: {}, visitCounted: true })).toBe(0);
  });
});

describe('canGrantStamp', () => {
  it('allows when the capacity is valid', () => {
    expect(canGrantStamp(calculateStampCard(2, 3))).toEqual({ allowed: true, reason: 'ok' });
  });

  it('refuses with a reason when the state is invalid', () => {
    expect(canGrantStamp(calculateStampCard(undefined, 3))).toEqual({ allowed: false, reason: 'invalid_state' });
    expect(canGrantStamp(null)).toEqual({ allowed: false, reason: 'invalid_state' });
  });
});

describe('computeStampFillCount', () => {
  it('maps the stamp count onto the grid cycle', () => {
    expect(computeStampFillCount(0, 10)).toBe(0);
    expect(computeStampFillCount(1, 10)).toBe(1);
    expect(computeStampFillCount(3, 10)).toBe(3);
  });

  it('shows the FULL card on an exact boundary, then restarts at 1', () => {
    expect(computeStampFillCount(10, 10)).toBe(10);
    expect(computeStampFillCount(20, 10)).toBe(10);
    expect(computeStampFillCount(11, 10)).toBe(1);
  });

  it('clamps to the cost cap (4x5 grid has 20 cells but only 16 files)', () => {
    expect(computeStampFillCount(17, 20)).toBe(15);
    expect(computeStampFillCount(20, 20)).toBe(15);
  });

  it('returns 0 for invalid input instead of NaN', () => {
    expect(computeStampFillCount(3, 0)).toBe(0);
    expect(computeStampFillCount(3, -1)).toBe(0);
    expect(computeStampFillCount(Number.NaN, 10)).toBe(0);
    expect(computeStampFillCount(-4, 10)).toBe(0);
  });
});
