/**
 * Stamp-card reward discount math (pure).
 *
 * @module shared/logic/stampReward
 * @description One derivation shared by the scanner preview and the
 * backend recompute (Rule 000 Part D). Given the template's reward
 * configuration and how many rewards the staff wants to use on a
 * single transaction, it returns the discount to apply, the excess
 * that could not be discounted (a percentage reward above its cash
 * ceiling) and the per-reward breakdown.
 *
 * Business rules (confirmed 2026-12-14):
 *   - `amount_off`  : each reward takes a fixed amount off the
 *                     remaining subtotal.
 *   - `percent_off` : each reward takes a percentage of the remaining
 *                     subtotal, capped at `maxDiscountAmount`. The part
 *                     above the cap is NOT lost - it is reported as
 *                     `excessToBalance` so the caller can credit it to
 *                     the holder's `stampBalance`.
 *   - Several rewards may be used on the same transaction, applied
 *     one after another on the remaining amount.
 *
 * No platform API is used, so React Native reuses this unchanged
 * (Rule 024).
 */

export interface StampRewardDiscountInput {
  rewardType: 'amount_off' | 'percent_off' | null | undefined;
  rewardValue: number | null | undefined;
  /** Cash ceiling for a percentage reward. null / undefined = no ceiling. */
  maxDiscountAmount: number | null | undefined;
  /** How many rewards the staff wants to use. */
  rewardsToUse: number;
  /** Gross amount before any reward discount. */
  subtotal: number;
}

export interface StampRewardDiscountResult {
  /** Total discount actually applied. */
  discount: number;
  /** Part of the percentage reward above the cash ceiling, credited to stampBalance. */
  excessToBalance: number;
  /** The applied discount of each used reward, in order. */
  perReward: number[];
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Compute the reward discount for one transaction.
 *
 * @returns the result, or `null` when the reward configuration is
 *          invalid (the caller must not guess a default - it shows the
 *          configuration error instead).
 */
export function computeStampRewardDiscount(
  input: StampRewardDiscountInput,
): StampRewardDiscountResult | null {
  const { rewardType, rewardValue, rewardsToUse, subtotal } = input;
  const maxDiscount = input.maxDiscountAmount ?? null;

  if (!Number.isFinite(subtotal) || subtotal < 0) return null;
  if (!Number.isInteger(rewardsToUse) || rewardsToUse < 0) return null;
  if (!rewardType || rewardValue == null || !Number.isFinite(rewardValue) || rewardValue <= 0) {
    return null;
  }
  if (maxDiscount !== null && (!Number.isFinite(maxDiscount) || maxDiscount < 0)) return null;

  let remaining = subtotal;
  let discount = 0;
  let excessToBalance = 0;
  const perReward: number[] = [];

  for (let i = 0; i < rewardsToUse; i += 1) {
    if (remaining <= 0) {
      perReward.push(0);
      continue;
    }
    const raw = rewardType === 'amount_off'
      ? rewardValue
      : (remaining * rewardValue) / 100;
    const capped = maxDiscount === null ? raw : Math.min(raw, maxDiscount);
    const applied = round2(Math.min(capped, remaining));
    if (rewardType === 'percent_off' && capped < raw) {
      // Only the percentage mode can exceed a ceiling.
      excessToBalance = round2(excessToBalance + Math.min(raw - capped, remaining));
    }
    perReward.push(applied);
    discount = round2(discount + applied);
    remaining = round2(Math.max(0, remaining - applied));
  }

  return { discount, excessToBalance, perReward };
}
