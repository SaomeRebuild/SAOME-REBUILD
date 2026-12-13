/**
 * Scanner operation -> metric deltas (pure).
 * @module shared/logic/scannerActions
 * @description Single derivation used by the web preview AND the backend
 * recompute. No platform API, so RN reuses it unchanged.
 * See runs/decisions/2026-12-10-pass-scanner-event-semantics.md (Q1-Q6).
 */

import { calculateStampCard, computeStampEarn, resolveStampAccrualMode } from './stampCard';
import { computeStampRewardDiscount } from './stampReward';
import {
  normalizeCashbackTiers,
  normalizeDiscountTiers,
  resolveSpendTier,
} from './spendTier';
import type { CardType } from '../schemas/card/enums';
import type {
  PassValueMetric,
  PassValuesMetrics,
  PassValuesSnapshot,
} from '../schemas/passValues';
import { isNonNegativePassValueMetric } from '../schemas/passValues';

export interface ScannerDelta { metric: PassValueMetric; delta: number }

export interface RewardTierLike {
  name: string; threshold: number;
  pointsPerVisit?: number | null;
  pointsPerSpendAmount?: number | null;
  pointsPerSpendPoints?: number | null;
}

export interface ScannerTemplateSettings {
  earningMode?: 'based_on_points' | 'based_on_visits' | 'based_on_spending' | null;
  rewardTiers?: RewardTierLike[];
  cashbackTiers?: Array<{ name: string; thresholdSpend: number; cashbackPercent: number }>;
  discountTiers?: Array<{ name: string; thresholdSpend: number; discountPercent: number }>;
  stampGridRows?: number;
  stampAccrualMode?: 'per_stamp' | 'per_visit' | 'per_spend' | null;
  stampsPerSpendAmount?: number | null;
  stampsPerSpendStamps?: number | null;
  stampsPerVisitCount?: number | null;
  stampsPerVisitStamps?: number | null;
  rewardType?: 'amount_off' | 'percent_off' | null;
  rewardValue?: number | null;
  maxDiscountAmount?: number | null;
  multipassAccrualMode?: 'per_stamp' | 'per_visit' | 'per_spend' | null;
  multipassTiers?: Array<{ perSpendAmount?: number | null; perSpendStamps?: number | null }>;
}

export type ScannerOperationKind =
  | 'checkout' | 'membership_discount_checkout' | 'visit' | 'stamp'
  | 'redeem_stamp_reward' | 'gift_spend' | 'manual_adjust' | 'refund'
  | 'stamp_checkout' | 'unstamp' | 'stamp_refund';

export interface ScannerActionInput {
  cardType: CardType | null;
  settings?: ScannerTemplateSettings | null;
  snapshot: PassValuesSnapshot;
  kind: ScannerOperationKind;
  amount?: number;
  discountPercent?: number;
  pointsToSpend?: number;
  cashbackToReverse?: number;
  stamps?: number;
  metric?: PassValueMetric;
  delta?: number;
  /** Number of stamp rewards used on this transaction (stamp_checkout). */
  rewardsToUse?: number;
  /** How much of stampBalance a refund should reverse (stamp_refund). */
  stampBalanceToReverse?: number;
  /** How many redeemed rewards a refund should reverse (stamp_refund). */
  rewardsToReverse?: number;
  lastVisitAt?: string | null;
  now: string;
}

export type ScannerActionResult =
  | { ok: true; deltas: ScannerDelta[]; visitCounted: boolean; tierPercent: number | null; estimatedPoints: number }
  | { ok: false; code: 'insufficient_balance' | 'no_earn_rule' | 'invalid_input' | 'no_reward_available'; message: string };

const VISIT_WINDOW_MS = 24 * 60 * 60 * 1000;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function isVisitCounted(lastVisitAt: string | null | undefined, now: string): boolean {
  if (!lastVisitAt) return true;
  const last = Date.parse(lastVisitAt);
  const cur = Date.parse(now);
  if (Number.isNaN(last) || Number.isNaN(cur)) return true;
  return cur - last >= VISIT_WINDOW_MS;
}

function resolveRewardTier(tiers: RewardTierLike[] | undefined, points: number): RewardTierLike | null {
  if (!tiers?.length) return null;
  const sorted = [...tiers].sort((a, b) => a.threshold - b.threshold);
  let current: RewardTierLike | null = null;
  for (const t of sorted) if (points >= t.threshold) current = t;
  return current;
}

function stampEarnFromSpend(cardType: string | null, s: ScannerTemplateSettings, amount: number): number {
  if (cardType === 'stamp_card' && s.stampAccrualMode === 'per_spend' && s.stampsPerSpendAmount && s.stampsPerSpendStamps) {
    return Math.floor(amount / s.stampsPerSpendAmount) * s.stampsPerSpendStamps;
  }
  if (cardType === 'multipass' && s.multipassAccrualMode === 'per_spend') {
    for (const t of s.multipassTiers ?? []) {
      if (t.perSpendAmount && t.perSpendStamps) return Math.floor(amount / t.perSpendAmount) * t.perSpendStamps;
    }
  }
  return 0;
}

/** Earn-rule kind for lookup summaries / UI labels. Never guesses a default. */
export function summarizeEarnKind(
  cardType: CardType | null,
  s: ScannerTemplateSettings | null | undefined,
): string {
  if (!cardType) return 'none';
  if (cardType === 'membership_card') return 'membership-manual-discount';
  if (cardType === 'gift_card') return 'gift-points-spend';
  if (cardType === 'cashback_card') return s?.cashbackTiers?.length ? 'cashback-tier' : 'none';
  if (cardType === 'discount_card') return s?.discountTiers?.length ? 'discount-tier' : 'none';
  if (cardType === 'reward_card') {
    if (s?.earningMode === 'based_on_spending' && s.rewardTiers?.some((t) => t.pointsPerSpendAmount && t.pointsPerSpendPoints)) return 'reward-per-spend';
    if (s?.earningMode === 'based_on_visits' && s.rewardTiers?.some((t) => t.pointsPerVisit)) return 'reward-per-visit';
    return 'none';
  }
  return 'none';
}

export function computeScannerDeltas(input: ScannerActionInput): ScannerActionResult {
  const { cardType, snapshot, kind, now } = input;
  const s: ScannerTemplateSettings = input.settings ?? {};
  const metrics: PassValuesMetrics = snapshot.metrics;
  const visitCounted = isVisitCounted(input.lastVisitAt, now);
  const deltas: ScannerDelta[] = [];
  let tierPercent: number | null = null;
  let estimatedPoints = 0;
  const push = (metric: PassValueMetric, delta: number) => { if (delta !== 0) deltas.push({ metric, delta }); };
  const fail = (code: Extract<ScannerActionResult, { ok: false }>['code'], message: string): ScannerActionResult => ({ ok: false, code, message });

  const amount = input.amount ?? 0;
  if ((kind === 'checkout' || kind === 'membership_discount_checkout' || kind === 'refund'
    || kind === 'stamp_checkout' || kind === 'stamp_refund') && !(amount > 0)) {
    return fail('invalid_input', 'A positive amount is required.');
  }

  switch (kind) {
    case 'stamp_checkout': {
      const calc = calculateStampCard(s.stampGridRows, metrics.stampCount, metrics.stampRewardsRedeemed);
      const rewardsToUse = input.rewardsToUse ?? 0;
      if (!Number.isInteger(rewardsToUse) || rewardsToUse < 0) return fail('invalid_input', 'Rewards to use must be a non-negative integer.');
      if (rewardsToUse > 0) {
        if (!calc) return fail('invalid_input', 'Stamp capacity is not configured.');
        if (rewardsToUse > calc.availableRewards) return fail('no_reward_available', 'Not enough stamp rewards available.');
      }
      const reward = rewardsToUse > 0
        ? computeStampRewardDiscount({
          rewardType: s.rewardType, rewardValue: s.rewardValue, maxDiscountAmount: s.maxDiscountAmount,
          rewardsToUse, subtotal: amount,
        })
        : { discount: 0, excessToBalance: 0, perReward: [] as number[] };
      if (!reward) return fail('invalid_input', 'The stamp reward configuration is invalid.');
      push('spendAccumulated', amount);
      push('stampRewardsRedeemed', rewardsToUse);
      push('stampBalance', reward.excessToBalance);
      if (visitCounted) push('visitCount', 1);
      estimatedPoints = reward.discount;
      const earned = computeStampEarn({
        mode: resolveStampAccrualMode(s), settings: s, amount, visitCounted,
      });
      push('stampCount', earned);
      break;
    }
    case 'unstamp': {
      const n = input.stamps ?? 1;
      if (!Number.isInteger(n) || n <= 0) return fail('invalid_input', 'Stamps must be a positive integer.');
      push('stampCount', -n);
      break;
    }
    case 'stamp_refund': {
      push('spendAccumulated', -amount);
      if (input.stampBalanceToReverse) push('stampBalance', -input.stampBalanceToReverse);
      if (input.rewardsToReverse) push('stampRewardsRedeemed', -input.rewardsToReverse);
      break;
    }
    case 'visit': {
      if (visitCounted) push('visitCount', 1);
      break;
    }
    case 'stamp': {
      const n = input.stamps ?? 1;
      if (!Number.isInteger(n) || n <= 0) return fail('invalid_input', 'Stamps must be a positive integer.');
      push('stampCount', n);
      if (visitCounted) push('visitCount', 1);
      break;
    }
    case 'redeem_stamp_reward': {
      const calc = calculateStampCard(s.stampGridRows, metrics.stampCount, metrics.stampRewardsRedeemed);
      if (!calc || calc.availableRewards < 1) return fail('no_reward_available', 'No stamp reward is available to redeem.');
      push('stampRewardsRedeemed', 1);
      break;
    }
    case 'gift_spend': {
      const pts = input.pointsToSpend ?? 0;
      if (!Number.isInteger(pts) || pts <= 0) return fail('invalid_input', 'Points to spend must be a positive integer.');
      if (metrics.giftPoints < pts) return fail('insufficient_balance', 'Gift points balance is insufficient.');
      push('giftPoints', -pts);
      if (visitCounted) push('visitCount', 1);
      break;
    }
    case 'manual_adjust': {
      if (!input.metric || !input.delta) return fail('invalid_input', 'Metric and a non-zero delta are required.');
      push(input.metric, input.delta);
      break;
    }
    case 'refund': {
      push('spendAccumulated', -amount);
      if (input.pointsToSpend) push('pointsBalance', -input.pointsToSpend);
      if (input.cashbackToReverse) push('cashbackBalance', -round2(input.cashbackToReverse));
      break;
    }
    case 'membership_discount_checkout': {
      const pct = input.discountPercent ?? 0;
      if (!(pct > 0 && pct < 100)) return fail('invalid_input', 'Discount percent must be between 0 and 100 exclusive.');
      tierPercent = pct;
      push('spendAccumulated', round2(amount * (1 - pct / 100)));
      if (visitCounted) push('visitCount', 1);
      break;
    }
    case 'checkout': {
      if (cardType === 'membership_card') return fail('invalid_input', 'Membership cards use membership_discount_checkout.');
      push('spendAccumulated', amount);
      if (visitCounted) push('visitCount', 1);
      if (cardType === 'reward_card') {
        const tier = resolveRewardTier(s.rewardTiers, metrics.pointsBalance);
        if (s.earningMode === 'based_on_spending' && tier?.pointsPerSpendAmount && tier?.pointsPerSpendPoints) {
          estimatedPoints = Math.floor(amount / tier.pointsPerSpendAmount) * tier.pointsPerSpendPoints;
          push('pointsBalance', estimatedPoints);
        } else if (s.earningMode === 'based_on_visits' && tier?.pointsPerVisit && visitCounted) {
          estimatedPoints = tier.pointsPerVisit;
          push('pointsBalance', estimatedPoints);
        }
      } else if (cardType === 'cashback_card') {
        const resolved = resolveSpendTier(normalizeCashbackTiers(s.cashbackTiers), metrics.spendAccumulated + amount);
        if (resolved) {
          tierPercent = resolved.current.percent;
          const cashback = round2((amount * resolved.current.percent) / 100);
          estimatedPoints = cashback;
          push('cashbackBalance', cashback);
        }
      } else if (cardType === 'discount_card') {
        const resolved = resolveSpendTier(normalizeDiscountTiers(s.discountTiers), metrics.spendAccumulated + amount);
        if (resolved) tierPercent = resolved.current.percent;
      }
      const stamps = stampEarnFromSpend(cardType, s, amount);
      if (stamps > 0) push('stampCount', stamps);
      break;
    }
  }

  // Balance guard mirrors the reducer: reject, never clamp.
  const next: Record<string, number> = { ...(metrics as unknown as Record<string, number>) };
  for (const d of deltas) {
    next[d.metric] = (next[d.metric] ?? 0) + d.delta;
    if (isNonNegativePassValueMetric(d.metric) && next[d.metric] < 0) {
      return fail('insufficient_balance', `Metric ${d.metric} would go below zero.`);
    }
  }
  return { ok: true, deltas, visitCounted: kind === 'manual_adjust' || kind === 'redeem_stamp_reward' ? false : visitCounted, tierPercent, estimatedPoints };
}
