/**
 * Pass expiry rules — one place that decides a card's expiry date.
 *
 * @module shared/logic/passExpiry
 * @description Resolves the four expiry shapes SAOME supports into a
 * single ISO `YYYY-MM-DD` date (or `null` for "never expires"):
 * `never`, `duration_days`, `duration_months`, `specific_date`.
 *
 * TIMEZONE CONTRACT — the expiry is a BUSINESS DATE, not an instant, so it
 * must not shift with the server's or the browser's timezone. All date
 * arithmetic therefore runs on `YYYY-MM-DD` strings, "today" is a
 * caller-supplied calendar date (the module is pure), and the return value
 * is a `YYYY-MM-DD` string — never a `Date`.
 *
 * @see runs/decisions/2026-10-24-pass-runtime-value-model.md § 決定六
 * @see runs/decisions/2026-12-07-pass-expiry-comment-slimming.md
 */

/** The expiry shapes SAOME supports. */
export type PassExpiryMode =
  /** The card never expires. */
  | 'never'
  /** The card expires N days after issuance. */
  | 'duration_days'
  /** The card expires N months after issuance (calendar-correct). */
  | 'duration_months'
  /** The card expires on a fixed calendar date. */
  | 'specific_date';

/**
 * A resolved expiry rule.
 *
 * The mode names match the persisted template setting names
 * (`membershipExpiryMode` uses `custom_days` / `specific_date`; this
 * module renames `custom_days` → `duration_days` for a consistent
 * vocabulary across all card types).
 */
export interface PassExpiryRule {
  mode: PassExpiryMode;
  /** Days after issuance. Only meaningful for `duration_days`. Positive integer. */
  durationDays?: number | null;
  /**
   * Months after issuance. Only meaningful for `duration_months`. Positive
   * integer. A month is NOT 30 days (see `addMonths`).
   */
  durationMonths?: number | null;
  /** The fixed expiry date, ISO `YYYY-MM-DD`. Only meaningful for `specific_date`. */
  specificDate?: string | null;
}

/** A `YYYY-MM-DD` calendar date. */
export type IsoDate = string;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True when the string is a syntactically valid ISO calendar date.
 *
 * Checks the shape AND that the date actually exists (`2026-02-30` is
 * rejected — it would silently roll over to March 2).
 */
export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map((n) => Number.parseInt(n, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  // Day-of-month check via a UTC Date — UTC getters + Date.UTC, no drift.
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Parse a `YYYY-MM-DD` string into its numeric parts.
 *
 * @throws when the string is not a valid calendar date.
 */
function parts(isoDate: IsoDate): { year: number; month: number; day: number } {
  const [year, month, day] = isoDate.split('-').map((n) => Number.parseInt(n, 10));
  return { year: year!, month: month!, day: day! };
}

/** Format numeric date parts back to `YYYY-MM-DD`. */
function format(year: number, month: number, day: number): IsoDate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Add `days` to a calendar date.
 *
 * Pure calendar arithmetic: `Date.UTC` is used purely as a day-number
 * calculator and the result is read back with the UTC getters, so no
 * timezone can shift the outcome.
 */
export function addDays(isoDate: IsoDate, days: number): IsoDate {
  const { year, month, day } = parts(isoDate);
  const base = Date.UTC(year, month - 1, day);
  const shifted = new Date(base + days * 24 * 60 * 60 * 1000);
  return format(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  );
}

/**
 * Add `months` to a calendar date.
 *
 * Calendar-correct: the result keeps the same DAY-OF-MONTH, clamped to the
 * last day of a shorter target month. NOT `addDays(date, months * 30)` —
 * a monthly subscription must expire on the same day-of-month it started.
 *
 * @example
 *   addMonths('2026-01-31', 1)   // '2026-02-28'  (clamped)
 */
export function addMonths(isoDate: IsoDate, months: number): IsoDate {
  const { year, month, day } = parts(isoDate);

  // Shift the month, carrying the year over.
  const zeroBased = month - 1 + months;
  const targetYear = year + Math.floor(zeroBased / 12);
  const targetMonth = zeroBased - Math.floor(zeroBased / 12) * 12; // 0-based

  // Clamp the day to the last day of the target month. `Date.UTC` rolls
  // over automatically, so probe with day 0 of the NEXT month.
  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();

  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  return format(targetYear, targetMonth + 1, clampedDay);
}

/**
 * Resolve an expiry rule into a concrete calendar date.
 *
 * @param rule     The expiry shape + parameters.
 * @param issuedOn The issuance date (ISO `YYYY-MM-DD`) — the anchor
 *                  for `duration_days` / `duration_months`.
 * @returns The expiry date (ISO `YYYY-MM-DD`), or `null` when the card
 *          never expires.
 *
 * Deliberately forgiving on invalid input: every invalid shape (missing /
 * non-positive / non-integer counts, malformed date) degrades to `null`,
 * meaning "no expiry". Throwing would turn a template typo into a failed
 * registration for every holder of that template.
 */
export function resolveExpiryDate(
  rule: PassExpiryRule,
  issuedOn: IsoDate,
): IsoDate | null {
  if (rule.mode === 'never') return null;
  if (rule.mode === 'duration_days') {
    const days = rule.durationDays;
    if (
      typeof days !== 'number' ||
      !Number.isFinite(days) ||
      !Number.isInteger(days) ||
      days <= 0
    ) {
      return null;
    }
    if (!isIsoDate(issuedOn)) return null;
    return addDays(issuedOn, days);
  }

  if (rule.mode === 'duration_months') {
    const months = rule.durationMonths;
    if (
      typeof months !== 'number' ||
      !Number.isFinite(months) ||
      !Number.isInteger(months) ||
      months <= 0
    ) {
      return null;
    }
    if (!isIsoDate(issuedOn)) return null;
    return addMonths(issuedOn, months);
  }

  // mode === 'specific_date'
  const specific = rule.specificDate;
  if (!isIsoDate(specific)) return null;
  return specific;
}

/**
 * The expiry rule for a membership card.
 *
 * `hasExpiry` off → never expires. On → the expiry comes from ONE of two
 * places: FREE → the card-level trio (`expiryMode` + days / date);
 * PAID → the PER-TIER duration the holder bought (`monthly` → +1 month,
 * `yearly` → +1 year). The paid duration comes from the HOLDER's frozen
 * tier snapshot, not the template. When the free rule is set it takes
 * PRECEDENCE over the tier duration.
 */
export function membershipExpiryRule(args: {
  hasExpiry?: boolean | null;
  expiryMode?: 'custom_days' | 'specific_date' | null;
  customExpiryDays?: number | null;
  specificExpiryDate?: string | null;
  durationType?: 'monthly' | 'yearly' | null;
}): PassExpiryRule {
  if (args.hasExpiry !== true) {
    return { mode: 'never' };
  }
  if (args.expiryMode === 'custom_days') {
    return { mode: 'duration_days', durationDays: args.customExpiryDays ?? null };
  }
  if (args.expiryMode === 'specific_date') {
    return { mode: 'specific_date', specificDate: args.specificExpiryDate ?? null };
  }
  // PAID membership: the tier duration decides. 1 monthly tier → +1
  // month; 1 yearly tier → +12 months.
  if (args.durationType === 'monthly') {
    return { mode: 'duration_months', durationMonths: 1 };
  }
  if (args.durationType === 'yearly') {
    return { mode: 'duration_months', durationMonths: 12 };
  }
  // hasExpiry=true but no mode AND no tier — the template is mid-edit
  // (or the holder never completed their purchase).
  return { mode: 'never' };
}

/**
 * Read the paid-membership duration from a holder's frozen tier snapshot.
 *
 * The snapshot (`pass_holders.membership_tier_snapshot`, JSONB) is the
 * authoritative record of what the holder bought, read DEFENSIVELY — a
 * malformed value degrades to "no duration" (→ never expires).
 */
export function membershipDurationTypeFromSnapshot(
  snapshot: unknown,
): 'monthly' | 'yearly' | null {
  if (typeof snapshot !== 'object' || snapshot === null) return null;
  const durationType = (snapshot as { durationType?: unknown }).durationType;
  if (durationType === 'monthly' || durationType === 'yearly') {
    return durationType;
  }
  return null;
}

/**
 * The expiry rule for a coupon card.
 *
 * Step 2 fields: `passValidDays` (duration) or `expiryDate` (specific).
 * When both are set the duration wins — matching the editor preview's
 * branch order (`passCardPreviewSlot.ts::computeCouponExpiryValue`).
 */
export function couponExpiryRule(args: {
  passValidDays?: number | null;
  expiryDate?: string | null;
}): PassExpiryRule {
  if (args.passValidDays !== null && args.passValidDays !== undefined) {
    return { mode: 'duration_days', durationDays: args.passValidDays };
  }
  if (isIsoDate(args.expiryDate)) {
    return { mode: 'specific_date', specificDate: args.expiryDate };
  }
  return { mode: 'never' };
}

/**
 * The expiry rule for a discount card.
 *
 * Step 6 fields: `discountCustomExpiryDays` (duration) or
 * `discountSpecificExpiryDate` (specific). Mutually exclusive in the
 * editor; when both are set the duration wins.
 */
export function discountExpiryRule(args: {
  customExpiryDays?: number | null;
  specificExpiryDate?: string | null;
}): PassExpiryRule {
  if (args.customExpiryDays !== null && args.customExpiryDays !== undefined) {
    return { mode: 'duration_days', durationDays: args.customExpiryDays };
  }
  if (isIsoDate(args.specificExpiryDate)) {
    return { mode: 'specific_date', specificDate: args.specificExpiryDate };
  }
  return { mode: 'never' };
}

/**
 * The subset of template settings the expiry rules read.
 *
 * Kept structural (not a zod-inferred type) so this module stays a pure
 * function the backend and React Native can both call with a plain object,
 * and so a future settings rename is caught by the compiler at the CALL
 * SITE rather than silently ignored here.
 */
export interface PassTemplateExpirySettings {
  hasExpiry?: boolean | null;
  membershipExpiryMode?: 'custom_days' | 'specific_date' | null;
  membershipCustomExpiryDays?: number | null;
  membershipSpecificExpiryDate?: string | null;
  passValidDays?: number | null;
  expiryDate?: string | null;
  discountCustomExpiryDays?: number | null;
  discountSpecificExpiryDate?: string | null;
}

/**
 * The holder-specific context the expiry rules may need.
 *
 * Only ONE field today — the paid-membership tier duration — but the
 * parameter is an object so a second holder-dependent rule can be added
 * without changing every call site's signature again.
 */
export interface PassHolderExpiryContext {
  /**
   * The PAID membership tier duration the holder bought (`monthly` /
   * `yearly`). `null` / omitted means "the holder has no paid tier".
   */
  durationType?: 'monthly' | 'yearly' | null;
}

/**
 * Resolve the expiry rule for a template, from its card type + settings.
 *
 * This is the ONE place that knows which settings feed which card type's
 * expiry. The backend calls it during issuance; the editor preview reads
 * the SAME settings, so the two cannot disagree about WHICH date a card
 * expires on.
 *
 * Card-type coverage:
 *   - `membership_card` → the free-membership expiry trio (`hasExpiry` +
 *     `membershipExpiryMode` + days / date), OR the PAID holder's tier
 *     duration (`context.durationType`).
 *   - `coupon_card`     → `passValidDays` / `expiryDate`.
 *   - `discount_card`   → `discountCustomExpiryDays` /
 *     `discountSpecificExpiryDate`.
 *   - everything else   → never expires.
 */
export function resolveExpiryRuleForCardType(
  cardType: string | null | undefined,
  settings: PassTemplateExpirySettings | null | undefined,
  context?: PassHolderExpiryContext | null,
): PassExpiryRule {
  if (!cardType || !settings) return { mode: 'never' };

  switch (cardType) {
    case 'membership_card':
      return membershipExpiryRule({
        hasExpiry: settings.hasExpiry,
        expiryMode: settings.membershipExpiryMode,
        customExpiryDays: settings.membershipCustomExpiryDays,
        specificExpiryDate: settings.membershipSpecificExpiryDate,
        durationType: context?.durationType ?? null,
      });
    case 'coupon_card':
      return couponExpiryRule({
        passValidDays: settings.passValidDays,
        expiryDate: settings.expiryDate,
      });
    case 'discount_card':
      return discountExpiryRule({
        customExpiryDays: settings.discountCustomExpiryDays,
        specificExpiryDate: settings.discountSpecificExpiryDate,
      });
    default:
      return { mode: 'never' };
  }
}

/**
 * A fixed probe date used when checking whether an expiry slot is
 * guaranteed to carry a date.
 *
 * A CONSTANT (not `Date.now()`) so the function stays pure: the probe date
 * never changes the verdict — only the RULE's validity does.
 */
const PROBE_ISO_DATE: IsoDate = '2026-01-01';

/**
 * Does this template GUARANTEE that every holder of it has an expiry date?
 *
 * The template push writes the Passcreator field type for the header expiry
 * slot. Passcreator's `date` field type REJECTS a non-date string, but a
 * card that never expires has no date to send — the runtime writes the `∞`
 * sentinel instead. So the slot must be `text` when SOME holder could have
 * no expiry date, and `date` when EVERY holder is guaranteed one.
 *
 * "Guaranteed" is a property of the TEMPLATE, so the check must hold for
 * EVERY possible holder context. For `membership_card` the paid-tier
 * duration lives on the HOLDER's frozen tier snapshot, so all three
 * contexts (free / monthly / yearly) must be checked; every other card type
 * needs only one (card-wide settings). A malformed setting degrades to
 * "not guaranteed" — the SAFE direction.
 *
 * @param cardType - The template's card type.
 * @param settings - The template's settings (the expiry-relevant subset).
 * @returns `true` when every possible holder has an expiry date.
 */
export function resolveExpirySlotGuaranteesDate(
  cardType: string | null | undefined,
  settings: PassTemplateExpirySettings | null | undefined,
): boolean {
  // The paid-membership tier duration is holder-level, so a membership
  // template must hold for a free holder AND for both paid durations.
  const contexts: PassHolderExpiryContext[] =
    cardType === 'membership_card'
      ? [{ durationType: null }, { durationType: 'monthly' }, { durationType: 'yearly' }]
      : [{}];

  return contexts.every((context) => {
    const rule = resolveExpiryRuleForCardType(cardType, settings, context);
    return resolveExpiryDate(rule, PROBE_ISO_DATE) !== null;
  });
}
