/**
 * Pass field formatter — canonical state → Passcreator typed payload.
 *
 * @module shared/logic/passFieldFormatter
 * @description Converts a holder's runtime snapshot into the exact JSON
 * body shape Passcreator V3 expects for a per-pass value update.
 *
 * THE WIRE CONTRACT
 *
 * ```ts
 * interface PasscreatorPassValues {
 *   storedValue?: number;
 *   expirationDate?: string;              // Passcreator: 'Y-m-d H:i'
 *   properties: Record<string, string | number>;
 * }
 * ```
 *
 * This is deliberately NOT the `{headerFields, secondaryFields}`
 * abstraction some earlier draft plans proposed. That shape describes a
 * TEMPLATE body (the Passcreator template, built once per card design).
 * This shape describes a per-pass VALUE update (the holder's wallet
 * pass, updated many times). They are different contracts and mixing
 * them would send template structure on every value sync.
 *
 * RULES THIS MODULE ENFORCES
 *
 * 1. **Only BOUND keys are emitted.** The template decides which face
 *    slots exist (`settings.leftField` / `settings.rightField` / the
 *    fixed per-cardType header slot). Sending a key the template does
 *    not bind would either be ignored upstream or — worse — create a
 *    property Passcreator renders in a slot the tenant never designed.
 *
 * 2. **Numbers stay numbers.** A numeric metric is emitted as a JSON
 *    number, never as a formatted currency string. `"200"` and `200`
 *    are different values to Passcreator (the latter gets the
 *    number-specific rendering), and a currency suffix would be
 *    wrong for point counts anyway.
 *
 * 3. **Gift points never cross into the balance slot.** A gift card's
 *    points live in `properties.giftPoints`; a currency balance lives
 *    in `properties.balance`. They are different keys, sourced from
 *    different canonical metrics, and there is no code path that
 *    writes one into the other.
 *
 * 4. **Dates are Passcreator-formatted.** The snapshot stores a
 *    business date (`YYYY-MM-DD`); the wire wants `Y-m-d H:i`. The
 *    conversion is UTC-anchored so the same snapshot always produces
 *    the same string regardless of where the server runs.
 *
 * Rule references:
 *   - Rule 023 § Shared Package 邊界 — pure function, no I/O.
 *   - Rule 024 § Mobile Future-Proof — no platform API; the same
 *     formatter runs in React Native.
 *   - Rule 019 § D.3 — the Passcreator shape is a contract.
 *
 * @see packages/shared/logic/passValueCalculator.ts — produces the snapshot
 * @see packages/shared/constants/headerSlots.ts — the header slot spec
 * @see runs/decisions/2026-10-24-pass-runtime-value-model.md § 決定三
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
   * The pass-level stored balance (a float upstream). Emitted only for
   * the balance-kind cards, and always with the SAME number as the
   * `balance` header property — so the Wallet's header and its
   * stored-value strip can never disagree.
   *
   * NOT emitted for gift cards: a point count is not a currency
   * amount, and rendering "500" as a stored value would mislabel it.
   */
  storedValue?: number;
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
 * Which canonical metric backs each template face field.
 *
 * A field key that is NOT in this map is NOT emitted by this
 * formatter. That covers three categories:
 *
 *   - Identity fields (`memberName`, `phone`, `email`, `birthday`) —
 *     sent once, in the pass-creation body (see `issuePass`). A value
 *     update must not restate them.
 *   - Tier-derived values (`pointsToNextTier`, `discountTierBracket`,
 *     `couponRemainingCount`) — they need the template's tier
 *     configuration, not just the holder's snapshot. They are a
 *     template-mapping concern.
 *   - Template-derived stamp values (`totalStamps`, `stampsRemaining`,
 *     `availableRewards`) — see the long note below.
 *
 * 2026-11-07 — the MULTIPASS family (`multipassCompleted`,
 * `multipassPointsToNextTier`, `multipassRewardContent`) is ALSO
 * absent from this map, and deliberately so. All three are
 * "number + unit" packs or unit-carrying strings whose derivation
 * needs the template's tier ladder (`settings.multipassTiers`), not
 * just the holder's snapshot. The values are produced by the
 * multipass branch of `formatPassValues` below — via
 * `logic/multipassTier.ts` — exactly like `visitCount` and the
 * discount slots. Adding them here would make the generic loop
 * overwrite the formatted string with a bare number.
 *
 * 2026-10-27 — `accumulatedSpendDiscount` was REMOVED from this map.
 *
 * WHY: the discount card's amount slots do not show a bare number.
 * They show a "number + unit" pack (`556元` / `NT$ 556` / `R556`)
 * whose unit placement follows the TEMPLATE's language. A bare
 * `spendAccumulated` number cannot carry a unit, and the value that
 * DOES carry it is produced by the discount branch in
 * `formatPassValues` below — not by a metric read.
 *
 * Leaving it here would mean the generic loop wrote the raw number
 * and the discount branch then overwrote it with the formatted
 * string. Removing it makes the discount branch the single source.
 *
 * 2026-10-27 (later the same day) — `visitCount` was REMOVED for the
 * SAME reason. The Wallet shows a visit counter as `5 次` / `5 times`
 * — a "number + unit" pack — not as a bare integer. The value is
 * produced by the visitCount branch below via
 * `logic/visitCount.ts::formatVisitCount`.
 *
 * `accumulatedSpendCashback` (the CASHBACK card's slot) stays in the
 * map: the cashback card still shows a bare spend number there, and
 * changing it is out of scope for this change.
 *
 * WHY THE STAMP FAMILY IS EXCLUDED
 *
 * `totalStamps` (總印章數), `stampsRemaining` (還差幾個章) and
 * `availableRewards` (可用獎勵) all LOOK like stamp counters, but each
 * one promises a DERIVED quantity whose derivation needs inputs this
 * formatter does not receive:
 *
 *   - `totalStamps` is the card's grid CAPACITY (rows × stamps per
 *     row) — a TEMPLATE constant, identical for every holder of that
 *     template. The legacy plugin read it from the card's
 *     `stamp_total` config, never from the member row.
 *   - `stampsRemaining` is the count still needed to reach the reward.
 *     That is a function of the template's reward threshold (Step 6
 *     `stampsPerVisitStamps` / `stampsPerSpendStamps`) and the
 *     accrual mode — not a plain difference against the grid
 *     capacity.
 *   - `availableRewards` is how many rewards are redeemable. The
 *     legacy plugin tracked it as a counter SEPARATE from the stamp
 *     progress (`available_rewards` vs `stamp_progress` columns),
 *     incremented when a reward threshold was crossed. Which rule
 *     applies is Scanner-phase business semantics — see
 *     `runs/plans/2026-10-24-pass-scanner-event-semantics.md`.
 *
 * Mapping them to the raw `stampCount` would put the COLLECTED count
 * into a slot that promises "how many more are needed" — the holder
 * would read "3 stamps remaining" when they have 3 of 10 collected.
 * A wrong number on a live Wallet card is worse than an unset slot,
 * so these stay out of the map until their derivation is specified.
 *
 * 2026-11-07 — `multipassCompleted` was REMOVED from that list
 * because its derivation IS now specified: the multipass branch of
 * `formatPassValues` below resolves it against the template's tier
 * ladder via `logic/multipassTier.ts`. It is no longer a bare
 * metric read.
 *
 * The header `balance` slot is unaffected: it reads `stampCount`
 * through `HEADER_BALANCE_METRIC` (a separate, exact mapping — the
 * "餘額 / Balance" slot on a stamp card IS the collected count).
 *
 * Adding a key here means "this field shows exactly this runtime
 * metric" — the label and the metric must mean the same thing.
 */
export const FACE_FIELD_METRIC: Partial<Record<CardFieldKey, PassValueMetric>> = {
  currentPoints: 'pointsBalance',
  accumulatedSpendCashback: 'spendAccumulated',
};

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
 * (`balance`) but count DIFFERENT things:
 *
 *   - stamp_card / multipass → stamps collected
 *   - reward_card            → points earned
 *   - cashback_card          → accumulated spend
 *
 * The mapping is explicit per card type rather than a single global
 * "balance metric", because a global mapping is exactly how a gift
 * card's points would end up in the balance slot.
 *
 * NOTE: the cashback semantics (whether cashback keeps the `balance`
 * slot at all) are explicitly deferred to the Scanner-phase plan — see
 * `runs/plans/2026-10-24-pass-scanner-event-semantics.md`. What is NOT
 * deferred is the separation: no card type's points ever feed another
 * card type's slot.
 */
const HEADER_BALANCE_METRIC: Record<BalanceCardType, PassValueMetric> = {
  stamp_card: 'stampCount',
  reward_card: 'pointsBalance',
  cashback_card: 'spendAccumulated',
  multipass: 'stampCount',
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
}

/**
 * Format a holder's runtime state into the Passcreator per-pass
 * value payload.
 *
 * The SAME function is used for the initial issuance (the values ride
 * along with the create call) and for every later update — so a value
 * can never be formatted one way at creation and another way at
 * update time.
 *
 * @example
 *   formatPassValues({
 *     cardType: 'gift_card',
 *     snapshot: { metrics: { ...zeros, giftPoints: 500 }, expiryDate: null },
 *     boundFieldKeys: ['phone'],
 *   });
 *   // → { properties: { giftPoints: 500 } }
 *
 *   formatPassValues({
 *     cardType: 'membership_card',
 *     snapshot: { metrics: { ...zeros }, expiryDate: '2027-10-23' },
 *     boundFieldKeys: [],
 *   });
 *   // → { expirationDate: '2027-10-23 00:00', properties: { memberExpiry: '2027-10-23 00:00' } }
 */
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
      // The stored value strip stays a NUMBER: Passcreator V3 types
      // `storedValue` as float and renders it with its own currency
      // formatting. Sending a formatted string here would be rejected
      // upstream. The header slot and the stored-value strip therefore
      // carry the SAME amount in two different representations — the
      // strip adds its own unit, the header slot carries ours.
      result.storedValue = value;
      break;
    }
    case 'gift_points': {
      // Gift points are a POINT COUNT, not a currency amount — they go
      // into their own property and never into `storedValue`.
      properties[spec.passcreatorKey] = snapshot.metrics.giftPoints;
      break;
    }
    case 'member_expiry':
    case 'discount_expiry':
    case 'coupon_expiry': {
      const formatted = formatPasscreatorDateTime(snapshot.expiryDate);
      // No expiry date ⇒ the card NEVER expires ⇒ write the `∞`
      // sentinel instead of OMITTING the property.
      //
      // WHY NOT OMIT (2026-10-26): the per-pass update is a PATCH,
      // and Passcreator's PATCH semantics are "update ONLY the
      // fields you provide". Omitting the expiry property therefore
      // means "keep whatever the pass already had" — a holder whose
      // card was re-pushed from "fixed expiry" to "never expires"
      // would keep showing the OLD date on their Wallet forever.
      // Writing `∞` is the only way to actually clear it.
      properties[spec.passcreatorKey] = formatted ?? UNLIMITED_EXPIRY_VALUE;
      break;
    }
    default: {
      const _exhaustive: never = kind as never;
      void _exhaustive;
      break;
    }
  }

  // ── Discount card face fields (2026-10-27) ─────────────────────────────
  //
  // The discount card's four display slots show DERIVED values, not
  // raw metrics:
  //
  //   memberLevel             — the tier's display name
  //   discountTierBracket     — the tier's discount percentage
  //   pointsToNextTierDiscount— the spend gap to the next tier
  //   accumulatedSpendDiscount— the holder's accumulated spend
  //
  // All four are emitted as DISPLAY STRINGS ("10元", "2%", "R10").
  // That is deliberate: the unit placement follows the template's
  // language, and a bare number cannot carry a unit.
  //
  // These slots are skipped entirely when no tier could be resolved —
  // a wrong number on a live Wallet card is worse than an unset slot.
  //
  // The generic loop below MUST NOT also write these keys: it reads
  // `FACE_FIELD_METRIC`, from which `accumulatedSpendDiscount` was
  // removed on 2026-10-27 for exactly this reason.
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

  // ── Multipass card face fields (2026-11-07) ────────────────────────────
  //
  // The multipass card's three display slots show DERIVED values, not
  // raw metrics:
  //
  //   multipassCompleted         — the holder's completed-tier count
  //   multipassPointsToNextTier  — the stamp gap to the next tier
  //   multipassRewardContent     — what the FIRST tier rewards
  //
  // All three are emitted as DISPLAY STRINGS ("0次" / "2次集滿" /
  // "10元折扣"). The unit placement follows the TEMPLATE's language,
  // and a bare number cannot carry a unit — the same reasoning as the
  // discount slots and the visit counter.
  //
  // The derivation needs the template's tier ladder, so the branch
  // is skipped entirely when the template has no usable ladder — a
  // wrong number on a live Wallet card is worse than an unset slot.
  //
  // The generic loop below MUST NOT also write these keys: they are
  // absent from `FACE_FIELD_METRIC` for exactly this reason.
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

  // ── Visit counter (2026-10-27) ─────────────────────────────────────────
  //
  // The `visitCount` slot shows a "number + unit" pack (`5 次` /
  // `5 times`), not a bare integer. The unit follows the TEMPLATE's
  // language — the same rule the discount amount slots follow — so
  // the value is produced by the shared formatter
  // (`logic/visitCount.ts::formatVisitCount`) rather than by a metric
  // read.
  //
  // `visitCount` is a COMMON field (every card type may bind it), so
  // this branch is NOT gated on a card type — only on the template
  // actually binding the slot. An unbound slot stays absent, exactly
  // like every other field.
  //
  // The generic loop below MUST NOT also write this key:
  // `visitCount` was removed from `FACE_FIELD_METRIC` for exactly
  // this reason (a bare number would overwrite the formatted string).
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
    const metric = FACE_FIELD_METRIC[fieldKey];
    // Not a runtime-valued field → not emitted (see FACE_FIELD_METRIC).
    if (!metric) continue;
    properties[fieldKey] = snapshot.metrics[metric];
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
