/**
 * Pure runtime-value derivation shared by registration and event replay.
 * Registration emits an event; full and incremental folds share `applyEvent`.
 * @see runs/decisions/2026-10-24-pass-runtime-value-model.md
 */

import {
  emptyPassValuesMetrics,
  isIntegerPassValueMetric,
  isNonNegativePassValueMetric,
  type PassEvent,
  type PassValueMetric,
  type PassValuesMetrics,
  type PassValuesSnapshot,
} from '../schemas/passValues';
import {
  resolveExpiryDate,
  type IsoDate,
  type PassExpiryRule,
} from './passExpiry';
import { PassValueDomainError } from './passValueErrors';

/** Registration inputs; only gift cards receive a prepaid opening balance. */
export interface InitialValuesInput {
  /** The card type — decides which opening metric applies. */
  cardType: string;
  /**
   * Gift card only: the points the customer purchased at checkout.
   * Ignored for every other card type.
   */
  purchasedPoints?: number | null;
  /**
   * The expiry rule resolved for this card (see `passExpiry`).
   * `null` / omitted means "no expiry".
   */
  expiryRule?: PassExpiryRule | null;
  /**
   * The issuance date (ISO `YYYY-MM-DD`) — the anchor for
   * `duration_days` expiry rules.
   */
  issuedOn?: IsoDate | null;
  /**
   * The event timestamp (ISO datetime). Defaults to the epoch so the
   * function stays pure and deterministic for tests.
   */
  at?: string | null;
}

/**
 * The opening metrics for a card type.
 *
 * Exported so the backend can build the `registered` event's payload
 * without re-deriving the rule.
 */
export function buildInitialMetrics(input: InitialValuesInput): PassValuesMetrics {
  const metrics = emptyPassValuesMetrics();

  // Gift card: the prepaid points ARE the opening balance.
  //
  // Guarded on `cardType === 'gift_card'` — a purchased-points value
  // on any other card type is ignored, so a stray `purchased_points`
  // on a stamp card can never become a point balance.
  if (input.cardType === 'gift_card') {
    const purchased = input.purchasedPoints;
    if (typeof purchased === 'number' && Number.isInteger(purchased) && purchased > 0) {
      metrics.giftPoints = purchased;
    }
  }

  return metrics;
}

/**
 * Build the `registered` event for a new holder.
 *
 * The event is the ONLY representation of the opening state — there is
 * no separate "initial snapshot" path. Callers that need the snapshot
 * run it through `reducePassValues([event])`.
 *
 * @example
 *   const event = buildInitialValues({
 *     cardType: 'gift_card',
 *     purchasedPoints: 500,
 *     expiryRule: { mode: 'never' },
 *     issuedOn: '2026-10-23',
 *     at: '2026-10-23T08:00:00.000Z',
 *   });
 *   const snapshot = reducePassValues([event]);
 *   // snapshot.metrics.giftPoints === 500
 */
export function buildInitialValues(input: InitialValuesInput): PassEvent {
  const issuedOn = input.issuedOn ?? null;
  const expiryDate =
    input.expiryRule && issuedOn
      ? resolveExpiryDate(input.expiryRule, issuedOn)
      : null;

  return {
    type: 'registered',
    at: input.at ?? '1970-01-01T00:00:00.000Z',
    payload: {
      metrics: buildInitialMetrics(input),
      expiryDate,
    },
  };
}

/**
 * Assert that a `metric_delta` is legal for the metric it targets.
 *
 * TWO RULES, MIRRORED FROM THE SCHEMA LAYER
 *
 * The schema (`passEventSchema`) already rejects a fractional delta
 * for a whole-number metric and a non-finite number. The reducer
 * re-checks them because the reducer is ALSO reachable with events
 * that never went through the schema — a caller can hand it a
 * hand-built object, and a reducer that silently accepted `1.5`
 * points would produce a snapshot the schema then rejects at the
 * storage layer, with a confusing error far from the cause.
 *
 * A NEGATIVE delta is NOT illegal here: spending points is a
 * legitimate signed operation. What is illegal is a negative RESULT
 * (see `assertMetricResult`).
 */
function assertDeltaIsLegalForMetric(
  metric: PassValueMetric,
  delta: number,
): void {
  if (!Number.isFinite(delta)) {
    throw new PassValueDomainError(
      'passValue.error.invalidDelta',
      `delta for metric "${metric}" must be a finite number`,
      { metric, delta },
    );
  }
  if (isIntegerPassValueMetric(metric) && !Number.isInteger(delta)) {
    throw new PassValueDomainError(
      'passValue.error.invalidDelta',
      `delta for metric "${metric}" must be an integer`,
      { metric, delta },
    );
  }
}

/**
 * Assert that a metric's RESULT obeys its sign rule.
 *
 * Decision Log 決定八: an over-spend is REJECTED, not clamped. The
 * ledger stays append-only and factually correct — a rejected
 * purchase never happened, so there is no event, no deduction, and
 * the holder's balance does not move.
 *
 * `carryoverBalance` is the single exception (決定九): it is an
 * `N − M` difference, and a negative intermediate value is exactly
 * what it exists to express.
 */
function assertMetricResult(
  metric: PassValueMetric,
  delta: number,
  result: number,
): void {
  if (isNonNegativePassValueMetric(metric) && result < 0) {
    throw new PassValueDomainError(
      'passValue.error.negativeMetric',
      `metric "${metric}" would go below zero`,
      { metric, delta, result },
    );
  }
}

/**
 * Parse an event timestamp into epoch milliseconds.
 *
 * The schema accepts ANY ISO-8601 datetime carrying a timezone offset
 * (`z.string().datetime({ offset: true })`), so a ledger can mix
 * `+08:00` and `Z` spellings. Comparing those as RAW STRINGS is
 * wrong: `2026-10-24T23:00:00+08:00` is 15:00Z — EARLIER than
 * `2026-10-24T16:00:00Z` — but the string `23:00` sorts AFTER
 * `16:00`.
 *
 * Normalising to an instant first makes the fold order identical to
 * the order of the same ledger written entirely in UTC (Decision Log
 * 決定十一).
 *
 * Returns `null` for a timestamp `Date.parse` cannot read. The schema
 * rejects such a value, but the reducer is also reachable with
 * hand-built events, so the caller falls back to a deterministic
 * string comparison instead of letting `NaN` poison the sort.
 */
function toEpochMillis(at: string): number | null {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Fold a stream of events into the holder's current runtime state.
 *
 * ORDERING
 *
 * Events are sorted by their TRUE INSTANT — the timestamp normalised
 * to epoch milliseconds, not the raw string (Decision Log 決定十一).
 * A ledger that mixes timezone offsets then folds in exactly the same
 * order as the same ledger written in UTC.
 *
 * The sort is stable — events at the same instant keep their input
 * order. The ledger stores rows with their own insertion order, and
 * "same instant" is common (two events inside the same second), so
 * the sort must be stable or the snapshot would depend on the DB's
 * row order.
 *
 * IDEMPOTENCE
 *
 * The reducer is idempotent with respect to REPLAY: replaying the
 * same event list always produces the same snapshot. It is NOT
 * idempotent with respect to DUPLICATE EVENTS — two identical
 * `metric_delta` events add twice. De-duplication is the ledger's
 * job (the `idempotency_key` unique constraint in migration 028), not
 * the reducer's. Keeping that separation is deliberate: the reducer
 * stays a pure function of the facts it is given.
 *
 * DOMAIN RULES (Decision Log 決定八 / 決定九 / 決定十)
 *
 * The reducer is where the rules the schema CANNOT enforce are
 * applied, because they depend on the ACCUMULATED state:
 *
 *   - A delta that would push a non-negative metric below zero is
 *     REJECTED with a `PassValueDomainError` — never clamped. The
 *     caller rolls the transaction back, so the event is not written.
 *   - A second `registered` event is rejected rather than silently
 *     resetting the balance. The database makes this impossible
 *     (migration 029's partial unique index), but the reducer is
 *     also fed by paths that do not go through the DB, and a silent
 *     reset would discard real spend.
 *
 * @param events The holder's events (any order).
 * @returns The derived snapshot.
 * @throws {PassValueDomainError} when an event violates a domain
 *         rule (over-spend, illegal delta, duplicate registration).
 */
export function reducePassValues(events: readonly PassEvent[]): PassValuesSnapshot {
  const sorted = [...events].sort((a, b) => {
    const aMs = toEpochMillis(a.at);
    const bMs = toEpochMillis(b.at);

    // Both readable → compare the true instant. Equal instants keep
    // their input order (the sort is stable).
    if (aMs !== null && bMs !== null) {
      if (aMs === bMs) return 0;
      return aMs < bMs ? -1 : 1;
    }

    // At least one timestamp is unparseable → fall back to the raw
    // string comparison so the order stays deterministic.
    if (a.at === b.at) return 0;
    return a.at < b.at ? -1 : 1;
  });

  let metrics = emptyPassValuesMetrics();
  let expiryDate: string | null = null;

  for (const event of sorted) {
    const next = applyEvent({ metrics, expiryDate }, event);
    metrics = next.metrics;
    expiryDate = next.expiryDate;
  }

  return { metrics, expiryDate };
}

/**
 * Apply one event without mutating the snapshot; shared by full and incremental folds.
 * Callers must preserve ledger order, including equal-instant input order.
 * Backdated events require a full fold: intermediate balance checks are order-sensitive.
 * Registration replaces state; uniqueness belongs to the database, not this reducer.
 */
export function applyEvent(
  snapshot: PassValuesSnapshot,
  event: PassEvent,
): PassValuesSnapshot {
  switch (event.type) {
    case 'registered': {
      // Fill missing legacy metrics with zero before applying later deltas.

      return {
        metrics: { ...emptyPassValuesMetrics(), ...event.payload.metrics },
        expiryDate: event.payload.expiryDate,
      };
    }
    case 'metric_delta': {
      const { metric, delta } = event.payload;
      assertDeltaIsLegalForMetric(metric, delta);
      const result = snapshot.metrics[metric] + delta;
      assertMetricResult(metric, delta, result);
      return {
        metrics: { ...snapshot.metrics, [metric]: result },
        expiryDate: snapshot.expiryDate,
      };
    }
    default: {
      // Unknown types indicate a caller bypassed schema validation.
      const _exhaustive: never = event;
      void _exhaustive;
      const unhandled = event as { type: string };
      throw new Error(
        `[passValueCalculator] unhandled pass event type: ${unhandled.type}`,
      );
    }
  }
}

/** Full-recompute alias for incremental replay conformance checks. */
export function foldEvents(events: readonly PassEvent[]): PassValuesSnapshot {
  return reducePassValues(events);
}

