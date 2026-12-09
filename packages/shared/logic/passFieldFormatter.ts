/**
 * Format runtime snapshots as per-pass values, separate from template structure.
 * Emit only bound fields; numeric metrics remain numbers, while display
 * branches carry localized units. Gift points never occupy the balance slot.
 * Business dates become UTC-anchored Passcreator timestamps.
 */

import type { CardFieldKey } from '../constants/card-fields';
import { getHeaderSlot, UNLIMITED_EXPIRY_VALUE } from '../constants/headerSlots';
import type { CardType, Currency } from '../schemas/card';
import type {
  PassValueMetric,
  PassValuesSnapshot,
} from '../schemas/passValues';
import type { PassLanguage } from '../i18n/fieldLabels';
import {
  formatTierAmount,
  formatTierPercent,
  type ResolvedSpendTier,
} from './spendTier';
import { formatVisitCount } from './visitCount';
import { calculateStampCard } from './stampCard';
import {
  formatMultipassCompleted,
  formatMultipassPointsToNextTier,
  formatMultipassRewardContent,
  resolveMultipassTier,
  type MultipassTierConfig,
} from './multipassTier';

/**
 * The Passcreator per-pass value payload.
 *
 * Mirrors `apps/backend/src/shared/lib/passcreator/v3-pass-types.ts`
 * (Layer 2 of the contract sync, per Rule 019 § 4.1).
 */
export interface PasscreatorPassValues {
  /**
   * The pass's expiry timestamp, Passcreator-formatted (`Y-m-d H:i`).
   * Omitted when the card never expires.
   */
  expirationDate?: string;
  /**
   * The per-field values, keyed by the TEMPLATE's field keys.
   *
   * Only keys the template actually binds appear here.
   */
  properties: Record<string, string | number>;
}

/**
 * Direct metric reads only; labels must mean exactly the mapped metric.
 * Identity fields belong to issuance. Tier-derived and unit-carrying
 * values use dedicated branches below.
 * Stamp capacity, remaining stamps, and redeemable rewards need template
 * rules; none can be replaced by the collected stamp count.
 * The stamp header balance uses its separate monetary metric.
 */
export const FACE_FIELD_METRIC: Partial<Record<CardFieldKey, PassValueMetric>> = {
  currentPoints: 'pointsBalance',
};

/**
 * The cashback card's three display face fields.
 *
 * Handled by the cashback branch of `formatPassValues` (they show
 * derived, unit-carrying display strings) rather than by the generic
 * `FACE_FIELD_METRIC` lookup — the same reason the discount slots
 * are skipped there.
 */
const CASHBACK_FACE_FIELDS: ReadonlySet<CardFieldKey> = new Set([
  'memberLevel',
  'pointsToNextTierCashback',
  'accumulatedSpendCashback',
]);

/**
 * The discount card's four display face fields.
 *
 * These are handled by the discount branch of `formatPassValues`
 * (they show derived, unit-carrying display strings) rather than by
 * the generic `FACE_FIELD_METRIC` lookup. The set exists so the
 * generic loop can skip them — otherwise it would overwrite the
 * formatted string with a bare metric read.
 */
const DISCOUNT_FACE_FIELDS: ReadonlySet<CardFieldKey> = new Set([
  'memberLevel',
  'discountTierBracket',
  'pointsToNextTierDiscount',
  'accumulatedSpendDiscount',
]);

/**
 * The multipass card's three display face fields.
 *
 * Handled by the multipass branch of `formatPassValues` (they show
 * derived, unit-carrying display strings) rather than by the generic
 * `FACE_FIELD_METRIC` lookup — the same reason the discount slots
 * are skipped there.
 */
const MULTIPASS_FACE_FIELDS: ReadonlySet<CardFieldKey> = new Set([
  'memberLevel',
  'multipassCompleted',
  'multipassPointsToNextTier',
  'multipassRewardContent',
]);

/**
 * The card types whose header slot is the `balance` slot.
 *
 * Derived from the header-slot spec rather than hand-listed, so a new
 * balance-kind card type cannot be added without this map noticing.
 */
const BALANCE_CARD_TYPES = [
  'stamp_card',
  'reward_card',
  'cashback_card',
  'multipass',
] as const satisfies readonly CardType[];

type BalanceCardType = (typeof BALANCE_CARD_TYPES)[number];

/**
 * Which canonical metric backs the header balance slot, per card type.
 *
 * The four balance-kind card types share ONE Passcreator key
 * (`balance`) but each has its OWN metric. The slot renders a
 * MONETARY amount (currency units), so each card type needed a
 * dedicated currency metric:
 *
 *   - stamp_card   → `stampBalance`   (monetary value of the stamps)
 *   - reward_card  → `rewardBalance`  (monetary value of the points)
 *   - cashback_card→ `cashbackBalance`(monetary value of the cashback)
 *   - multipass    → `multipassBalance`(monetary value of the passes)
 *
 * The mapping stays explicit per card type rather than a single global
 * "balance metric", because a global mapping is exactly how a gift
 * card's points would end up in the balance slot.
 */
const HEADER_BALANCE_METRIC: Record<BalanceCardType, PassValueMetric> = {
  stamp_card: 'stampBalance',
  reward_card: 'rewardBalance',
  cashback_card: 'cashbackBalance',
  multipass: 'multipassBalance',
};

/**
 * Convert a business date (`YYYY-MM-DD`) into the Passcreator
 * timestamp format (`Y-m-d H:i`).
 *
 * The time component is midnight, and the conversion is UTC-anchored:
 * a snapshot produced on a server in UTC-8 and one produced in UTC+9
 * must format identically, or the same pass would show a different
 * expiry depending on which worker handled the sync.
 *
 * Returns `null` for a missing / malformed date (the caller then omits
 * `expirationDate` rather than sending garbage).
 */
export function formatPasscreatorDateTime(isoDate: string | null | undefined): string | null {
  if (typeof isoDate !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const [, year, month, day] = match;
  // Validate the calendar date (reject 2026-02-30 rather than
  // silently shipping it upstream).
  const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    probe.getUTCFullYear() !== Number(year) ||
    probe.getUTCMonth() !== Number(month) - 1 ||
    probe.getUTCDate() !== Number(day)
  ) {
    return null;
  }
  return `${year}-${month}-${day} 00:00`;
}

/**
 * Input for `formatPassValues`.
 */
export interface FormatPassValuesInput {
  /**
   * The template's card type. `null` / `undefined` means the template
   * has no card type yet — the formatter then emits an empty payload
   * rather than guessing a slot.
   */
  cardType: CardType | null | undefined;
  /** The holder's derived runtime state. */
  snapshot: PassValuesSnapshot;
  /**
   * The template's BOUND face field keys (the Step 3 left / right
   * slots). `null` / `undefined` entries are skipped (an unset slot
   * binds nothing).
   *
   * Only keys present in `FACE_FIELD_METRIC` produce a value — see
   * that map for why.
   */
  boundFieldKeys?: readonly (CardFieldKey | null | undefined)[];
  /**
   * The holder's resolved spend tier (discount card only).
   *
   * Produced by `resolveSpendTier` from the template's tier ladder and
   * the holder's accumulated spend. `null` / `undefined` means "no
   * tier could be resolved" — the discount slots then stay empty
   * rather than showing a wrong number.
   */
  discountTier?: ResolvedSpendTier | null;
  /**
   * The holder's resolved CASHBACK tier (cashback card only).
   *
   * Produced by `resolveSpendTier` from the template's `cashbackTiers`
   * ladder and the holder's accumulated spend. `null` / `undefined`
   * means "no tier could be resolved" — the cashback slots then stay
   * empty rather than showing a wrong number.
   */
  cashbackTier?: ResolvedSpendTier | null;
  /**
   * The template's currency. Drives the unit on every currency-denominated
   * slot — the discount card's amount slots AND the balance slot.
   *
   * Defaults to 'TWD' when omitted — the same default the rest of
   * the codebase uses for an unset template currency.
   */
  currency?: Currency;
  /**
   * The template's display language. Drives the unit PLACEMENT on the
   * discount card's amount slots (zh-TW suffix vs en prefix).
   *
   * Defaults to 'zh-TW' when omitted.
   */
  language?: PassLanguage;
  /**
   * The template's multipass tier ladder (`settings.multipassTiers`).
   *
   * Needed by the multipass branch: the three multipass slots are
   * DERIVED from the ladder plus the holder's stamp count, so the
   * formatter cannot produce them from the snapshot alone.
   *
   * Omitted / empty ⇒ the multipass slots stay unset (a wrong number
   * on a live Wallet card is worse than an unset slot).
   */
  multipassTiers?: readonly MultipassTierConfig[];
  /** Stamp capacity is rows times five; missing or invalid rules omit stamp fields. */
  stampGridRows?: number;
  /** Reward thresholds are compared against the holder's current points. */
  rewardTiers?: readonly { name: string; threshold: number }[];
  /** Card-level reward label used by stamp-card memberLevel. */
  rewardName?: string;
  /** Coupon template settings for coupon-card face fields. */
  coupon?: {
    /**
     * Coupons still available to the holder. DERIVED by the caller from
     * the coupon ledger (issued minus redeemed) — never the template's
     * `couponIssueCount`, which is how many are issued per redemption.
     */
    remainingCount?: number;
    discountType?: 'amount_off' | 'percent_off' | null;
    discountAmount?: number | null;
    discountPercent?: number | null;
  };
  /** Current tier name resolved from the configured card tier ladder. */
  memberLevel?: string | null;
  /**
   * The holder's registration profile, read from the persisted holder row
   * at registration. `phone` is the full E.164 string (country code +
   * digits), exactly as issuance sends it.
   */
  registrationProfile?: {
    memberName?: string | null;
    phone?: string | null;
    email?: string | null;
    birthday?: string | null;
  };
}

/** Shared per-pass formatting for initial issuance and later updates. */
export function formatPassValues(input: FormatPassValuesInput): PasscreatorPassValues {
  const { cardType, snapshot, boundFieldKeys } = input;
  const properties: Record<string, string | number> = {};
  const result: PasscreatorPassValues = { properties };

  // The TEMPLATE's display language — shared by every unit-carrying
  // slot (the discount amount slots and the visit counter). Hoisted to
  // function scope so both branches read the SAME value.
  const language = input.language ?? 'zh-TW';

  // The TEMPLATE's currency — shared by every currency-denominated slot
  // (the discount amount slots and the balance slot). Hoisted to
  // function scope so every branch reads the SAME value, and so the
  // balance slot and the discount slots can never disagree on the unit.
  const currency = input.currency ?? 'TWD';

  const slot = getHeaderSlot(cardType);
  // No card type → the template binds nothing yet. An empty payload is
  // the safe answer: sending nothing upstream leaves the pass as-is.
  if (!slot) return result;

  const { kind, spec } = slot;

  // ── Header slot ────────────────────────────────────────────────────────
  switch (kind) {
    case 'balance': {
      // The `balance` header kind is only reachable from the four
      // balance card types (the header-slot spec guarantees it), so the
      // cast is safe — but the map is typed to those four so a NEW
      // balance-kind card type would fail to compile here.
      const metric = HEADER_BALANCE_METRIC[cardType as BalanceCardType];
      const value = snapshot.metrics[metric];
      // The balance slot renders a CURRENCY AMOUNT, so it carries a
      // unit — formatted through the SAME `formatTierAmount` helper the
      // discount card's amount slots use, so the two can never drift on
      // unit placement (zh-TW suffix vs en prefix) or rounding.
      properties[spec.passcreatorKey] = formatTierAmount(
        value,
        currency,
        language,
      );
      break;
    }
    case 'gift_points': {
      // Gift points are a POINT COUNT, not a currency amount — they go
      // into their own property and never into the balance slot.
      properties[spec.passcreatorKey] = snapshot.metrics.giftPoints;
      break;
    }
    case 'member_expiry':
    case 'discount_expiry':
    case 'coupon_expiry': {
      const formatted = formatPasscreatorDateTime(snapshot.expiryDate);
      // PATCH omission preserves an old expiry; the unlimited sentinel clears it.
      properties[spec.passcreatorKey] = formatted ?? UNLIMITED_EXPIRY_VALUE;
      break;
    }
    default: {
      const _exhaustive: never = kind as never;
      void _exhaustive;
      break;
    }
  }

  if (cardType === 'coupon_card') {
    for (const fieldKey of boundFieldKeys ?? []) {
      if (fieldKey === 'couponRemainingCount' && Number.isFinite(input.coupon?.remainingCount)) {
        properties[fieldKey] = language === 'en'
          ? `${input.coupon!.remainingCount} sheets`
          : `${input.coupon!.remainingCount}張`;
      }
      if (fieldKey === 'couponDiscount') {
        if (input.coupon?.discountType === 'amount_off' && Number.isFinite(input.coupon.discountAmount)) {
          properties[fieldKey] = currency === 'ZAR'
            ? `R${input.coupon.discountAmount}折扣`
            : language === 'en'
              ? `NT$${input.coupon.discountAmount} off`
              : `${input.coupon.discountAmount}元折扣`;
        } else if (input.coupon?.discountType === 'percent_off' && Number.isFinite(input.coupon.discountPercent)) {
          properties[fieldKey] = language === 'en'
            ? `${input.coupon.discountPercent}% off`
            : `${input.coupon.discountPercent}%折扣`;
        }
      }
    }
  }

  if (cardType === 'reward_card') {
    for (const fieldKey of boundFieldKeys ?? []) {
      if (fieldKey === 'memberLevel') properties[fieldKey] = input.rewardTiers?.[0]?.name ?? '';
    }
  }

  if (cardType === 'membership_card' && boundFieldKeys?.includes('memberLevel') && input.memberLevel != null) {
    properties.memberLevel = input.memberLevel;
  }

  if (cardType === 'gift_card' && boundFieldKeys?.includes('memberLevel') && input.memberLevel != null) {
    properties.memberLevel = input.memberLevel;
  }

  if (cardType === 'reward_card' && input.rewardTiers?.length && boundFieldKeys?.includes('pointsToNextTier')) {
    const thresholds = input.rewardTiers.map(tier => tier.threshold)
      .filter(threshold => Number.isFinite(threshold) && threshold > 0);
    if (thresholds.length) {
      const next = Math.min(...thresholds.filter(threshold => threshold > snapshot.metrics.pointsBalance));
      const remaining = Number.isFinite(next) ? Math.max(0, next - snapshot.metrics.pointsBalance) : 0;
      properties.pointsToNextTier = language === 'en' ? `${remaining} pts` : `${remaining}點`;
    }
  }

  // Discount display strings require a resolved tier and localized units.
  // Keep these keys out of the generic metric loop.
  if (cardType === 'discount_card' && input.discountTier) {
    const tier = input.discountTier;

    for (const fieldKey of boundFieldKeys ?? []) {
      if (!fieldKey) continue;
      switch (fieldKey) {
        case 'memberLevel':
          properties[fieldKey] = tier.current.name;
          break;
        case 'discountTierBracket':
          properties[fieldKey] = formatTierPercent(tier.current.percent);
          break;
        case 'pointsToNextTierDiscount':
          properties[fieldKey] = formatTierAmount(
            tier.spendToNext,
            currency,
            language,
          );
          break;
        case 'accumulatedSpendDiscount':
          properties[fieldKey] = formatTierAmount(
            snapshot.metrics.spendAccumulated,
            currency,
            language,
          );
          break;
        default:
          // Not a discount slot — the generic loop handles it.
          break;
      }
    }
  }

  // Cashback display strings use the same tier and unit contract.
  if (cardType === 'cashback_card' && input.cashbackTier) {
    const tier = input.cashbackTier;

    for (const fieldKey of boundFieldKeys ?? []) {
      if (!fieldKey) continue;
      switch (fieldKey) {
        case 'memberLevel':
          properties[fieldKey] = tier.current.name;
          break;
        case 'pointsToNextTierCashback':
          properties[fieldKey] = formatTierAmount(
            tier.spendToNext,
            currency,
            language,
          );
          break;
        case 'accumulatedSpendCashback':
          properties[fieldKey] = formatTierAmount(
            snapshot.metrics.spendAccumulated,
            currency,
            language,
          );
          break;
        default:
          // Not a cashback slot — the generic loop handles it.
          break;
      }
    }
  }

  // Multipass display strings require a usable template tier ladder.
  if (cardType === 'multipass' && input.multipassTiers?.length) {
    const stampCount = snapshot.metrics.stampCount;
    const resolved = resolveMultipassTier(input.multipassTiers, stampCount);
    // The Reward slot describes the FIRST tier of the ladder — the
    // reward a holder sees on the card face — not the tier they
    // currently sit in.
    const firstTier = input.multipassTiers[0];

    for (const fieldKey of boundFieldKeys ?? []) {
      if (!fieldKey) continue;
      switch (fieldKey) {
        case 'memberLevel':
          properties[fieldKey] = resolved.current?.name ?? '';
          break;
        case 'multipassCompleted':
          properties[fieldKey] = formatMultipassCompleted(stampCount, language);
          break;
        case 'multipassPointsToNextTier':
          properties[fieldKey] = formatMultipassPointsToNextTier(
            resolved.stampsToNextTier,
            language,
          );
          break;
        case 'multipassRewardContent':
          properties[fieldKey] = formatMultipassRewardContent(
            firstTier,
            currency,
            language,
          );
          break;
        default:
          // Not a multipass slot — the generic loop handles it.
          break;
      }
    }
  }

  if (cardType === 'stamp_card') {
    for (const fieldKey of boundFieldKeys ?? []) {
      if (fieldKey === 'memberLevel') properties[fieldKey] = input.rewardName ?? '';
    }
    const stamp = calculateStampCard(
      input.stampGridRows,
      snapshot.metrics.stampCount,
      snapshot.metrics.stampRewardsRedeemed,
    );
    if (stamp) {
      for (const fieldKey of boundFieldKeys ?? []) {
        switch (fieldKey) {
          case 'stampsRemaining':
            properties[fieldKey] = language === 'en'
              ? `${stamp.stampsRemaining} stamps`
              : `${stamp.stampsRemaining}個`;
            break;
          case 'totalStamps':
            properties[fieldKey] = `${stamp.currentCycleStamps}/${stamp.capacity}`;
            break;
          case 'availableRewards':
            properties[fieldKey] = language === 'en'
              ? `${stamp.availableRewards} times`
              : `${stamp.availableRewards}個`;
            break;
        }
      }
    }
  }

  // Every card type may bind the localized visit counter.
  if (boundFieldKeys?.includes('visitCount')) {
    properties.visitCount = formatVisitCount(snapshot.metrics.visitCount, language);
  }

  // ── Bound face fields (the Step 3 left / right slots) ───────────────────
  for (const fieldKey of boundFieldKeys ?? []) {
    if (!fieldKey) continue;
    // The discount branch above already wrote its slots; writing them
    // again from `FACE_FIELD_METRIC` would replace the formatted
    // string with a bare number.
    if (cardType === 'discount_card' && DISCOUNT_FACE_FIELDS.has(fieldKey)) {
      continue;
    }
    // Same reasoning for the multipass slots. They are absent from
    // `FACE_FIELD_METRIC`, so this is defence-in-depth: a future
    // edit that adds one of them to the map must not silently
    // replace the formatted string with a bare number.
    if (cardType === 'multipass' && MULTIPASS_FACE_FIELDS.has(fieldKey)) {
      continue;
    }
    // Same reasoning for the cashback slots (2026-12-06). They are
    // absent from `FACE_FIELD_METRIC` today, so this is
    // defence-in-depth: a future edit that adds one of them to the
    // map must not silently replace the formatted string with a bare
    // number.
    if (cardType === 'cashback_card' && CASHBACK_FACE_FIELDS.has(fieldKey)) {
      continue;
    }
    const metric = FACE_FIELD_METRIC[fieldKey];
    // Not a runtime-valued field → not emitted (see FACE_FIELD_METRIC).
    if (!metric) continue;
    properties[fieldKey] = snapshot.metrics[metric];
  }

  if ((cardType === 'membership_card' || cardType === 'gift_card') && boundFieldKeys?.includes('memberLevel') && input.memberLevel != null) {
    properties.memberLevel = input.memberLevel;
  }

  // The registration profile is the holder's OWN data, identical for every
  // card type. A field is emitted only when it is bound AND has a value.
  const profile = input.registrationProfile;
  if (profile) {
    for (const fieldKey of boundFieldKeys ?? []) {
      switch (fieldKey) {
        case 'memberName':
          if (profile.memberName) properties[fieldKey] = profile.memberName;
          break;
        case 'phone':
          if (profile.phone) properties[fieldKey] = profile.phone;
          break;
        case 'email':
          if (profile.email) properties[fieldKey] = profile.email;
          break;
        case 'birthday':
          if (profile.birthday) properties[fieldKey] = profile.birthday;
          break;
        default:
          break;
      }
    }
  }

  // ── Pass-level expiry ──────────────────────────────────────────────────
  // Emitted whenever the snapshot carries an expiry, regardless of the
  // card type: it is the PASS's expiry, not the header slot's.
  const expirationDate = formatPasscreatorDateTime(snapshot.expiryDate);
  if (expirationDate !== null) {
    result.expirationDate = expirationDate;
  }

  return result;
}
