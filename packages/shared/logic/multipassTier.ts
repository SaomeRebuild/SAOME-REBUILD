/**
 * Multipass tier resolution + display formatting for multipass cards.
 *
 * @module shared/logic/multipassTier
 * @description Answers the two questions the multipass card's three
 * face slots ask about a holder:
 *
 *  1. `resolveMultipassTier` — maps (tier ladder, stamp count) onto
 *     the current tier, the next tier, and the stamp gap between the
 *     holder and the next tier.
 *  2. `formatMultipassCompleted` / `formatMultipassPointsToNextTier` /
 *     `formatMultipassRewardContent` — renders those numbers as the
 *     "number + unit" strings the Wallet shows.
 *
 * THE THREE SLOTS
 *
 * | slot | label | meaning |
 * |---|---|---|
 * | `multipassCompleted` | 累積已滿 / Cumulative | how many times the holder has completed a tier |
 * | `multipassPointsToNextTier` | 到下個等級還差 / To Next Tier | how many more stamps to the next tier |
 * | `multipassRewardContent` | 獎勵內容 / Reward | what the FIRST tier rewards |
 *
 * All three are "number + unit" packs or unit-carrying strings, NOT
 * bare numbers. The unit follows the TEMPLATE's language — the same
 * rule the discount amount slots and the visit counter follow (see
 * `logic/spendTier.ts::formatTierAmount` and
 * `logic/visitCount.ts::formatVisitCount`).
 *
 * WHY A SEPARATE LEAF MODULE
 *
 * `spendTier.ts` owns the DISCOUNT card's tier ladder. The multipass
 * ladder is a different business concept with a different unit
 * (stamps, not currency) and a different reward shape (per-tier
 * `rewardType` + `rewardValue`, not a single percentage). Merging
 * them would couple the discount tier resolver — which the coupon,
 * gift and reward paths already depend on — to the multipass
 * contract, and would make the discount module change whenever a
 * multipass rule changes.
 *
 * WHY THE UNIT IS NOT IN THE i18n DICTIONARY
 *
 * The unit is part of the VALUE the Wallet renders, not UI chrome.
 * Two consumers must agree on it byte for byte:
 *
 *   1. The backend, which writes `properties.multipassCompleted` into
 *      the Passcreator payload.
 *   2. The editor preview, which must show what the issued pass shows.
 *
 * A shared i18n dictionary would only work if BOTH sides resolved the
 * same locale, and the backend resolves the TEMPLATE's language while
 * the preview resolves the APP's locale — two different inputs.
 * Putting the unit in a pure function keyed by `PassLanguage`
 * removes that mismatch entirely.
 *
 * Rule references:
 *   - Rule 023 § Shared Package 邊界 — pure function, no I/O, no
 *     framework import, so React Native gets it for free.
 *   - Rule 024 § Mobile Future-Proof — no platform API is touched.
 *   - Rule 019 § D.3 — the formatted string is a wire contract with
 *     Passcreator and with the editor preview; both read it here.
 *
 * @see packages/shared/logic/passFieldFormatter.ts — emits the values
 * @see packages/shared/logic/spendTier.ts — the discount card's analogue
 * @see packages/shared/logic/visitCount.ts — the common counter analogue
 */

import type { Currency } from '../schemas/card';
import type { PassLanguage } from '../i18n/fieldLabels';

/**
 * The reward a tier grants.
 *
 * Mirrors `MultipassRewardType` in
 * `packages/shared/constants/multipass-card.ts` and the
 * `rewardType` enum in the shared template-settings schema.
 */
export type MultipassRewardKind = 'amount_off' | 'percent_off';

/**
 * One rung of a multipass tier ladder.
 *
 * `stampsNeeded` is the number of stamps required to unlock this
 * tier's reward. `0` is the legitimate "welcome gift" case — the
 * holder qualifies immediately upon downloading the card.
 */
export interface MultipassTierConfig {
  /** The tier's display name — e.g. '新戶禮', 'VIP 回饋'. */
  readonly name: string;
  /** Stamps required to unlock this tier reward. 0 = welcome gift. */
  readonly stampsNeeded: number;
  /** The reward kind this tier grants. */
  readonly rewardType: MultipassRewardKind;
  /** The reward amount (amount_off) or percentage (percent_off). */
  readonly rewardValue: number;
}

/**
 * The outcome of resolving a holder's stamp count against a
 * multipass tier ladder.
 */
export interface ResolvedMultipassTier {
  /**
   * The tier the holder currently sits in.
   *
   * `null` when the template has no tiers at all — there is then
   * nothing to show, and the caller keeps the slot unset rather than
   * inventing a tier.
   */
  readonly current: MultipassTierConfig | null;
  /**
   * The next tier the holder can reach, or `null` when the holder is
   * already at the top of the ladder (or the ladder is empty).
   */
  readonly next: MultipassTierConfig | null;
  /**
   * How many more stamps the holder needs to reach `next`.
   *
   * Zero when there is no next tier, and never negative.
   */
  readonly stampsToNextTier: number;
}

/**
 * The placeholder rendered when a value cannot be formatted.
 *
 * Matches the fallback in `logic/spendTier.ts::formatTierAmount` and
 * `logic/visitCount.ts::formatVisitCount` — one visual language for
 * "this value is not available".
 */
const INVALID_VALUE = '—';

/**
 * Resolve a holder's tier from their accumulated stamps.
 *
 * THE LADDER IS ORDERED BY THRESHOLD, NOT BY ARRAY POSITION
 *
 * A tenant edits the tier list in the Step 6 editor and may reorder
 * it, so the resolver sorts by `stampsNeeded` ascending. A tier with
 * `stampsNeeded = 0` is the WELCOME tier: it sorts first, and a
 * holder with any stamp count is already inside it.
 *
 * THE "NEXT TIER" IS THE LOWEST UNREACHED THRESHOLD
 *
 * The next tier is the first rung the holder has NOT yet reached —
 * NOT simply "the rung after the current one". The two differ in one
 * important case: a holder below every threshold has no current tier
 * to advance from, yet the first rung is still the one they are
 * working toward.
 *
 * This is what makes the three "To Next Tier" rules fall out of one
 * expression:
 *
 *   - 3-1: first tier needs n > 0 stamps → the holder is below it →
 *     it is the next tier → the gap is n − 0 = n
 *   - 3-2: first tier needs 0 stamps and there is NO further tier →
 *     every threshold is reached → no next tier → the gap is 0
 *   - 3-3: first tier needs 0 stamps and a further tier exists → the
 *     further tier is the next one → the gap is m − 0 = m
 *
 * @param tiers      — the tier ladder. Sorted internally, so the
 *                     caller's order does not matter.
 * @param stampCount — the holder's accumulated stamps. NaN and
 *                     -Infinity are treated as zero; +Infinity
 *                     resolves to the top tier.
 * @returns          — the resolved tier. `current` is `null` when the
 *                     ladder is empty.
 */
export function resolveMultipassTier(
  tiers: readonly MultipassTierConfig[],
  stampCount: number,
): ResolvedMultipassTier {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    return { current: null, next: null, stampsToNextTier: 0 };
  }

  // A NaN stamp count must not silently become NaN in every comparison
  // below (NaN >= x is always false, which would strand the holder in
  // the base tier regardless of their real count). -Infinity is
  // clamped for the same reason.
  //
  // +Infinity is deliberately NOT clamped: "infinitely many stamps"
  // legitimately means the top tier.
  const stamps =
    Number.isNaN(stampCount) || stampCount === Number.NEGATIVE_INFINITY
      ? 0
      : stampCount;

  const sorted = [...tiers].sort((a, b) => a.stampsNeeded - b.stampsNeeded);

  // The current tier is the highest rung the holder has reached. The
  // lowest rung is the fallback for a holder below every threshold.
  let current: MultipassTierConfig = sorted[0];
  // The next tier is the lowest rung they have NOT reached yet.
  let next: MultipassTierConfig | null = null;

  for (const tier of sorted) {
    if (stamps >= tier.stampsNeeded) {
      // Reached — this rung (or a higher one) is the current tier.
      current = tier;
    } else if (next === null) {
      // Not reached, and no lower unreached rung was seen yet — this
      // is the next tier. Everything above it is further away.
      next = tier;
    }
  }

  const stampsToNextTier = next ? Math.max(0, next.stampsNeeded - stamps) : 0;

  return { current, next, stampsToNextTier };
}

/**
 * Render the "Cumulative" slot — how many times the holder has
 * completed a tier.
 *
 *   - zh-TW → `0次`
 *   - en    → `0x`
 *
 * The unit follows the TEMPLATE's language, not the reader's locale.
 *
 * @param count    — the completed count. A non-finite value renders
 *                  as '—'.
 * @param language — the TEMPLATE's display language.
 */
export function formatMultipassCompleted(
  count: number,
  language: PassLanguage,
): string {
  if (!Number.isFinite(count)) return INVALID_VALUE;

  switch (language) {
    case 'zh-TW':
      // Traditional Chinese puts the unit right after the number.
      return `${count}次`;
    case 'en':
      return `${count}x`;
    default: {
      // Exhaustiveness check — a new language is a compile error here
      // rather than a silent "undefined" on a live card.
      const _exhaustive: never = language;
      void _exhaustive;
      return INVALID_VALUE;
    }
  }
}

/**
 * Render the "To Next Tier" slot — how many more stamps the holder
 * needs to reach the next tier.
 *
 *   - zh-TW → `2次集滿`
 *   - en    → `2x to complete`
 *
 * @param count    — the stamp gap. A non-finite value renders as '—'.
 * @param language — the TEMPLATE's display language.
 */
export function formatMultipassPointsToNextTier(
  count: number,
  language: PassLanguage,
): string {
  if (!Number.isFinite(count)) return INVALID_VALUE;

  switch (language) {
    case 'zh-TW':
      return `${count}次集滿`;
    case 'en':
      return `${count}x to complete`;
    default: {
      const _exhaustive: never = language;
      void _exhaustive;
      return INVALID_VALUE;
    }
  }
}

/**
 * Render the "Reward" slot — what the tier rewards.
 *
 *   - amount_off + zh-TW → `10元折扣` (TWD)
 *   - amount_off + en    → `NT$10 off` (TWD)
 *   - amount_off (ZAR)   → `R10 off` in BOTH languages
 *   - percent_off         → `10%折扣` (zh-TW) / `10% off` (en)
 *
 * The unit placement follows the TEMPLATE's language. The rand symbol
 * is a currency MARK, not a translated unit, so it stays in front in
 * both languages — the same rule `logic/spendTier.ts::formatTierAmount`
 * follows.
 *
 * @param tier     — the tier whose reward is being rendered.
 * @param currency — the card's currency.
 * @param language — the TEMPLATE's display language.
 */
export function formatMultipassRewardContent(
  tier: MultipassTierConfig,
  currency: Currency,
  language: PassLanguage,
): string {
  const value = tier?.rewardValue;
  if (!Number.isFinite(value)) return INVALID_VALUE;

  switch (tier.rewardType) {
    case 'percent_off': {
      const numeric = formatRewardNumber(value);
      return language === 'zh-TW'
        ? `${numeric}%折扣`
        : `${numeric}% off`;
    }
    case 'amount_off': {
      const numeric = formatRewardNumber(value);
      switch (currency) {
        case 'TWD':
          // Traditional Chinese puts the unit right after the number;
          // English uses the ISO 4217 symbol in front.
          return language === 'zh-TW'
            ? `${numeric}元折扣`
            : `NT$${numeric} off`;
        case 'ZAR':
          // The rand symbol is identical in both languages — it is
          // the currency, not a translated unit.
          return `R${numeric} off`;
        default: {
          const _exhaustive: never = currency;
          void _exhaustive;
          return INVALID_VALUE;
        }
      }
    }
    default: {
      const _exhaustive: never = tier.rewardType;
      void _exhaustive;
      return INVALID_VALUE;
    }
  }
}

/**
 * Render a reward number with at most two decimals and no trailing
 * zeros.
 *
 * `10` → `10`, `8.5` → `8.5`, `10.256` → `10.26`.
 */
function formatRewardNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  // `toString` drops the trailing zeros for us: 10.00 → '10'.
  return String(rounded);
}

/**
 * Map the template's persisted tier shape onto the resolver's shape.
 *
 * Rows with a missing reward type or a non-finite threshold / reward
 * value are DROPPED rather than repaired: a corrupt row must not
 * become a tier that silently claims the holder reached it (or never
 * will). Dropping it degrades to a shorter ladder, which is the safe
 * direction.
 *
 * @param tiers — the template's `settings.multipassTiers`, possibly absent.
 */
export function normalizeMultipassTiers(
  tiers:
    | readonly {
        name?: string;
        stampsNeeded?: number;
        rewardType?: MultipassRewardKind | null;
        rewardValue?: number | null;
      }[]
    | null
    | undefined,
): MultipassTierConfig[] {
  if (!Array.isArray(tiers)) return [];

  const normalized: MultipassTierConfig[] = [];
  for (const tier of tiers) {
    if (!tier || typeof tier !== 'object') continue;
    if (!Number.isFinite(tier.stampsNeeded)) continue;
    // A tier with no reward cannot be rendered in the "Reward" slot.
    if (tier.rewardType !== 'amount_off' && tier.rewardType !== 'percent_off') {
      continue;
    }
    if (!Number.isFinite(tier.rewardValue)) continue;
    normalized.push({
      name: tier.name ?? '',
      stampsNeeded: tier.stampsNeeded as number,
      rewardType: tier.rewardType,
      rewardValue: tier.rewardValue as number,
    });
  }
  return normalized;
}
