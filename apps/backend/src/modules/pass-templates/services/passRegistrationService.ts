/**
 * Registration runtime state — the holder's opening Pass values.
 *
 * @module modules/pass-templates/services/passRegistrationService
 * @description Turns a freshly registered holder row into the runtime
 * value state that the Pass must carry from its very first render.
 *
 * The idempotency key is `registered:<holderId>`, so the event ledger
 * holds AT MOST ONE opening event per holder. Re-registering an
 * existing holder therefore cannot append a second event, and the
 * snapshot is rebuilt from the ledger (never from the request).
 *
 * THE DB IS THE ARBITER (migration 029)
 *
 * The `registered:<holderId>` key is a CONVENTION, and a convention
 * can be broken (a replay path, a legacy row, a manual insert). The
 * ledger therefore ALSO carries a partial unique index
 * (`pass_events_one_registered_per_holder_idx`) that rejects a second
 * `registered` row for the same holder at the DATABASE level — with a
 * DIFFERENT idempotency key, which the `UNIQUE (pass_holder_id,
 * idempotency_key)` constraint cannot catch.
 *
 * That rejection arrives as a Postgres `unique_violation` (SQLSTATE
 * 23505). It is NOT a server error: it means "this holder already has
 * their opening event". So this service treats it as an IDEMPOTENT
 * REPLAY — the existing opening event stays the opening fact, the
 * snapshot is derived from the ledger that already exists, and
 * `duplicate` is true. A raw 500 here would mean "the Wallet balance
 * got reset", which is exactly the failure the index exists to
 * prevent.
 *
 * The event timestamp is the holder row's `created_at` — the moment
 * the holder actually registered. That matters for a legacy holder
 * who registers again after the runtime-value feature shipped: their
 * opening event carries their ORIGINAL registration date, exactly as
 * the backfill script would write it.
 */

import type { Sql } from '@/shared/db/client';
import type { CardType } from '@saome/shared/schemas/card';
import type { TemplateSettings } from '@saome/shared/schemas/card';
import type { PassValuesSnapshot } from '@saome/shared/schemas/passValues';
import type { PassEvent } from '@saome/shared/schemas/passValues';
import { passEventSchema, passValuesSnapshotSchema } from '@saome/shared/schemas/passValues';
import { buildInitialValues, reducePassValues } from '@saome/shared/logic/passValueCalculator';
import {
  formatPassValues,
  type PasscreatorPassValues,
} from '@saome/shared/logic/passFieldFormatter';
import { resolveExpiryRuleForCardType } from '@saome/shared/logic/passExpiry';
import {
  normalizeDiscountTiers,
  normalizeCashbackTiers,
  resolveSpendTier,
  type ResolvedSpendTier,
} from '@saome/shared/logic/spendTier';
import {
  normalizeMultipassTiers,
  type MultipassTierConfig,
} from '@saome/shared/logic/multipassTier';
import { listPassEvents, type PassEventRow } from '../db/passEvents';
import {
  updatePassHolderCurrentTier,
  updatePassHolderPassValuesSnapshot,
} from '../db/passHolders';
import {
  applyPassEvent,
  isOneRegisteredPerHolderViolation,
  replayPassRuntimeState,
  type ApplyPassEventResult,
} from './passValueService';

export interface RegistrationRuntimeStateInput {
  /** The holder row id (`pass_holders.id`). */
  passHolderId: string;
  /** The template's card type (NULL = the template has no type yet). */
  cardType: CardType | null;
  /** The template's full `settings` JSONB. */
  settings: TemplateSettings | null | undefined;
  /**
   * The holder's purchased points (gift card). Read from the PERSISTED
   * row, never recomputed from the request — the purchase price is
   * frozen at registration time.
   */
  purchasedPoints?: number | null;
  /**
   * The PAID membership tier duration the holder bought
   * (`monthly` / `yearly`), read from their PERSISTED frozen tier
   * snapshot (`pass_holders.membership_tier_snapshot`).
   *
   * It lives on the HOLDER, not on the template: a template can offer
   * a monthly AND a yearly tier at once, and only the holder's
   * purchase decides when THEIR pass expires.
   */
  membershipDurationType?: 'monthly' | 'yearly' | null;
  /**
   * The holder's registration timestamp (ISO datetime). This is the
   * holder row's `created_at`, so the opening event keeps the
   * original registration time even when the holder registers again
   * later.
   */
  registeredAt: string;
  /**
   * The holder's registration profile, read from the persisted holder
   * row. `phone` is the full E.164 string (country code + digits).
   */
  registrationProfile?: {
    memberName?: string | null;
    phone?: string | null;
    email?: string | null;
    birthday?: string | null;
  };
  /**
   * The holder's current tier name. For membership cards it is the
   * persisted frozen tier snapshot; for multipass it is resolved from
   * the stamp ladder.
   */
  memberLevel?: string | null;
}

export interface RegistrationRuntimeState {
  /** The opening event id in the ledger. */
  eventId: string;
  /** True when the event already existed (idempotent replay). */
  duplicate: boolean;
  /** The derived state (metrics + expiry). */
  snapshot: PassValuesSnapshot;
  /** The Passcreator payload for the FIRST issuance. */
  values: PasscreatorPassValues;
  /**
   * The holder's resolved discount tier (discount card only).
   *
   * Null for every other card type, and for a discount template whose
   * tier ladder is empty.
   */
  discountTier: ResolvedSpendTier | null;
  /**
   * The holder's resolved CASHBACK tier (cashback card only).
   *
   * Null for every other card type, and for a cashback template whose
   * tier ladder is empty.
   */
  cashbackTier: ResolvedSpendTier | null;
}

/**
 * Build the opening `registered` event for a holder.
 *
 * EXTRACTED so the backfill's dry-run report and the apply step
 * derive the event through the SAME function. The report therefore
 * shows exactly what the apply step would write — there is no second
 * implementation of "what a registration means" to drift.
 *
 * Pure: no I/O, no DB access. The caller decides when to persist it.
 */
export function buildRegistrationRuntimeEvent(
  input: RegistrationRuntimeStateInput,
): PassEvent {
  const registeredAt = input.registeredAt;
  const issuedOn = registeredAt.slice(0, 10);

  return buildInitialValues({
    // An unknown card type must not be treated as a gift card, so the
    // empty string is used instead of guessing a type.
    cardType: input.cardType ?? '',
    purchasedPoints: input.purchasedPoints ?? null,
    expiryRule: resolveExpiryRuleForCardType(
      input.cardType,
      input.settings,
      { durationType: input.membershipDurationType ?? null },
    ),
    issuedOn,
    at: registeredAt,
  });
}

/**
 * Ensure the holder has exactly one opening `registered` event and
 * return the Passcreator payload derived from the resulting snapshot.
 *
 * THE DB IS THE ARBITER (migration 029)
 *
 * The idempotency key `registered:<holderId>` is a CONVENTION, and a
 * convention can be broken (a replay path, a legacy row, a manual
 * insert). The ledger therefore ALSO carries a partial unique index
 * (`pass_events_one_registered_per_holder_idx`) that rejects a second
 * `registered` row for the same holder at the DATABASE level — with a
 * DIFFERENT idempotency key, which the `UNIQUE (pass_holder_id,
 * idempotency_key)` constraint (and therefore `appendPassEvent`'s
 * `ON CONFLICT` arbiter) cannot catch.
 *
 * That rejection arrives as SQLSTATE `23505` (`unique_violation`).
 * It is NOT a server error: it means "this holder already has their
 * opening event". So this function treats it as an IDEMPOTENT REPLAY:
 *
 *   - nothing is appended (the DB already refused the write),
 *   - the holder's EXISTING ledger is re-read and re-folded, so the
 *     snapshot reflects the opening fact that is already recorded
 *     (a rejected insert must never reset the holder's state),
 *   - `duplicate` is true, and the caller gets a normal result
 *     instead of a raw 500.
 *
 * A raw 500 here would mean "the Wallet balance got reset", which is
 * exactly the failure the index exists to prevent.
 *
 * ANY OTHER failure — a different constraint, a dropped connection, a
 * malformed payload — is re-thrown untouched. Only this one specific
 * violation is converted.
 *
 * @throws {Error} for every failure that is NOT the
 *         `pass_events_one_registered_per_holder_idx` unique violation.
 */
export async function ensureRegistrationRuntimeState(
  sql: Sql,
  input: RegistrationRuntimeStateInput,
): Promise<RegistrationRuntimeState> {
  const event = buildRegistrationRuntimeEvent(input);

  let applied: ApplyPassEventResult;
  try {
    applied = await applyPassEvent({
      sql,
      passHolderId: input.passHolderId,
      event,
      idempotencyKey: `registered:${input.passHolderId}`,
    });
  } catch (err) {
    // The DB refused a second `registered` row for this holder.
    if (!isOneRegisteredPerHolderViolation(err)) throw err;

    // Replay instead of append: re-read the ledger that already
    // exists and derive the state from it.
    const replayed = await replayPassRuntimeState(sql, input.passHolderId);
    applied = {
      eventId: replayed.eventId,
      duplicate: replayed.duplicate,
      snapshot: replayed.snapshot,
    };
  }

  // Resolve the holder's discount tier (discount card only).
  //
  // The tier is derived from TWO inputs: the template's tier ladder
  // (`settings.discountTiers`) and the holder's accumulated spend
  // (the snapshot's `spendAccumulated`). Both are available here.
  //
  // The resolution runs on EVERY path — the fresh-registration path
  // AND the duplicate/replay path — so a holder who registers again
  // gets their tier columns refreshed to match their current spend.
  const discountTier = resolveDiscountTier(input.cardType, input.settings, applied.snapshot);

  // Resolve the holder's cashback tier (cashback card only).
  //
  // 2026-12-06 — added alongside the cashback runtime tier logic.
  // The two resolvers are mutually exclusive by card type, so exactly
  // one of them can be non-null for a given template.
  const cashbackTier = resolveCashbackTier(input.cardType, input.settings, applied.snapshot);

  // Persist the resolved tier. A null tier (a card type with no tier
  // ladder, or a template with an empty ladder) CLEARS the columns,
  // so a card type change never leaves a stale tier behind.
  //
  // The discount tier wins when both are somehow present — impossible
  // today (the resolvers are gated on distinct card types), but the
  // precedence keeps the write deterministic.
  await updatePassHolderCurrentTier(
    sql,
    input.passHolderId,
    discountTier ? discountTier.current : cashbackTier ? cashbackTier.current : null,
  );

  const values = formatPassValues({
    cardType: input.cardType,
    snapshot: applied.snapshot,
    boundFieldKeys: [input.settings?.leftField, input.settings?.rightField],
    discountTier,
    cashbackTier,
    currency: input.settings?.currency,
    language: input.settings?.language,
    multipassTiers: resolveMultipassTiers(input.cardType, input.settings),
    stampGridRows: input.settings?.stampGridRows,
    rewardTiers: input.settings?.rewardTiers,
    rewardName: input.settings?.rewardName,
    coupon: {
      discountType: input.settings?.couponDiscountType,
      discountAmount: input.settings?.couponDiscountAmount,
      discountPercent: input.settings?.couponDiscountPercent,
    },
    memberLevel: input.memberLevel,
    registrationProfile: input.registrationProfile,
  });

  return {
    eventId: applied.eventId,
    duplicate: applied.duplicate,
    snapshot: applied.snapshot,
    values,
    discountTier,
    cashbackTier,
  };
}

/**
 * Resolve the holder's discount tier, or null when there is none.
 *
 * Only the discount card has a discount tier ladder. The cashback
 * card has its own ladder — see `resolveCashbackTier` below.
 */
function resolveDiscountTier(
  cardType: CardType | null,
  settings: TemplateSettings | null | undefined,
  snapshot: PassValuesSnapshot,
): ResolvedSpendTier | null {
  if (cardType !== 'discount_card') return null;

  const rules = normalizeDiscountTiers(settings?.discountTiers);
  return resolveSpendTier(rules, snapshot.metrics.spendAccumulated);
}

/**
 * Resolve the holder's CASHBACK tier, or null when there is none.
 *
 * Structurally identical to `resolveDiscountTier` — the cashback
 * ladder has the same shape as the discount ladder, only the
 * percentage column is named differently (`cashbackPercent` instead
 * of `discountPercent`). `normalizeCashbackTiers` maps it onto the
 * SAME `SpendTierRule` shape, so the SAME `resolveSpendTier` serves
 * both card types.
 *
 * 2026-12-06 — added when the cashback card's runtime tier logic
 * was brought in line with the preview. Before this the cashback
 * card had NO tier resolution: `accumulatedSpendCashback` fell back
 * to a bare `spendAccumulated` number and `pointsToNextTierCashback`
 * was not emitted at all, while the preview showed formatted amounts
 * for both.
 */
function resolveCashbackTier(
  cardType: CardType | null,
  settings: TemplateSettings | null | undefined,
  snapshot: PassValuesSnapshot,
): ResolvedSpendTier | null {
  if (cardType !== 'cashback_card') return null;

  const rules = normalizeCashbackTiers(settings?.cashbackTiers);
  return resolveSpendTier(rules, snapshot.metrics.spendAccumulated);
}

/**
 * Resolve the template's multipass tier ladder, or an empty list
 * when there is none.
 *
 * Only the multipass card has a multipass ladder. The persisted rows
 * are normalised (corrupt rows dropped) so the formatter never sees a
 * tier with a missing reward type or a NaN threshold.
 *
 * The ladder is a TEMPLATE constant — it does not depend on the
 * holder — so it is resolved once here and handed to the formatter
 * together with the snapshot.
 */
function resolveMultipassTiers(
  cardType: CardType | null,
  settings: TemplateSettings | null | undefined,
): MultipassTierConfig[] {
  if (cardType !== 'multipass') return [];

  return normalizeMultipassTiers(settings?.multipassTiers);
}
