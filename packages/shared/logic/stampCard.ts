/**
 * Stamp card derivations shared by the editor, the scanner and the backend.
 *
 * @module shared/logic/stampCard
 * @description Pure functions only - no platform API, so React Native
 * reuses them unchanged (Rule 024).
 */

import { STAMP_FILL_CAP } from '../constants/stampCard';

export function calculateStampCard(
  stampGridRows: number | undefined,
  stampCount = 0,
  stampRewardsRedeemed = 0,
) {
  if (
    stampGridRows === undefined || !Number.isInteger(stampGridRows) ||
    stampGridRows < 1 || stampGridRows > 4 ||
    !Number.isSafeInteger(stampCount) || stampCount < 0 ||
    !Number.isSafeInteger(stampRewardsRedeemed) || stampRewardsRedeemed < 0
  ) return null;

  const capacity = stampGridRows * 5;
  const currentCycleStamps = stampCount % capacity;
  const completedCycles = Math.floor(stampCount / capacity);
  return {
    capacity,
    currentCycleStamps,
    completedCycles,
    stampsRemaining: capacity - currentCycleStamps,
    availableRewards: Math.max(0, completedCycles - stampRewardsRedeemed),
  };
}

// ===== Accrual mode (how a stamp card earns stamps) =====

export const STAMP_ACCRUAL_MODES = ['per_stamp', 'per_visit', 'per_spend'] as const;
export type StampAccrualMode = (typeof STAMP_ACCRUAL_MODES)[number];

/** The template settings this module reads (a structural subset). */
export interface StampAccrualSettings {
  stampAccrualMode?: StampAccrualMode | null;
  stampsPerVisitCount?: number | null;
  stampsPerVisitStamps?: number | null;
  stampsPerSpendAmount?: number | null;
  stampsPerSpendStamps?: number | null;
}

/**
 * Resolve the card's accrual mode.
 *
 * An unset mode falls back to `per_stamp` (operator stamps by hand) -
 * the same meaning the editor gives "not selected": no automatic earn
 * rule. Never guesses a spending rule.
 */
export function resolveStampAccrualMode(
  settings: StampAccrualSettings | null | undefined,
): StampAccrualMode {
  const mode = settings?.stampAccrualMode;
  return mode === 'per_visit' || mode === 'per_spend' ? mode : 'per_stamp';
}

export interface StampEarnInput {
  mode: StampAccrualMode;
  settings?: StampAccrualSettings | null;
  /** Checkout amount (per_spend only). */
  amount?: number;
  /** Whether this transaction counts as a new visit (per_visit only). */
  visitCounted: boolean;
}

/**
 * How many stamps this transaction earns automatically.
 *
 * - `per_stamp` : 0 - stamps are granted by the operator, not earned.
 * - `per_visit` : every `stampsPerVisitCount` visits grant
 *                 `stampsPerVisitStamps`. A visit that does not count
 *                 (inside the 24h window) earns nothing.
 * - `per_spend` : every `stampsPerSpendAmount` spent grants
 *                 `stampsPerSpendStamps`.
 *
 * Returns 0 for an incomplete configuration instead of a guess.
 */
export function computeStampEarn(input: StampEarnInput): number {
  const s = input.settings ?? {};
  if (input.mode === 'per_spend') {
    const per = s.stampsPerSpendAmount;
    const give = s.stampsPerSpendStamps;
    const amount = input.amount ?? 0;
    if (!per || per <= 0 || !give || give <= 0 || !Number.isFinite(amount) || amount <= 0) return 0;
    return Math.floor(amount / per) * give;
  }
  if (input.mode === 'per_visit') {
    const every = s.stampsPerVisitCount;
    const give = s.stampsPerVisitStamps;
    if (!every || every <= 0 || !give || give <= 0 || !input.visitCounted) return 0;
    return give;
  }
  return 0;
}

export type StampGrantReason = 'ok' | 'no_capacity' | 'invalid_state';

export interface StampGrantVerdict {
  allowed: boolean;
  reason: StampGrantReason;
}

/**
 * Whether the operator may add a stamp right now.
 *
 * `calculateStampCard` returning null means the template capacity or
 * the holder counters are invalid - the UI disables the button with a
 * specific reason instead of failing later in the backend.
 */
export function canGrantStamp(
  calc: ReturnType<typeof calculateStampCard>,
): StampGrantVerdict {
  if (!calc) return { allowed: false, reason: 'invalid_state' };
  if (calc.capacity <= 0) return { allowed: false, reason: 'no_capacity' };
  return { allowed: true, reason: 'ok' };
}

/**
 * Strip index (`fillCount`) that represents the holder's CURRENT stamp state.
 *
 * The pre-rendered strip files are named `{fillCount}.png` for
 * `fillCount ∈ [0, STAMP_FILL_CAP]` (see `constants/stampCard`), where
 * `0.png` is the empty card and each step fills one grid cell.
 *
 * Rules:
 *   - `stampCount % capacity` drives the cycle, so a full card shows the
 *     LAST cell filled and the first stamp after completion starts over
 *     at 1 (the card resets visually once the reward is granted).
 *   - A non-zero remainder of 0 means "exactly on a boundary" -> show the
 *     full card (capacity), not the empty one.
 *   - The result is clamped to `STAMP_FILL_CAP`: a 4x5 grid has 20 cells
 *     but only 16 files exist, so 16..20 all render the cap image.
 *
 * Known limitation: with `rows = 4` (capacity 20) the last 5 cells can
 * never be shown as stamped.
 */
export function computeStampFillCount(
  stampCount: number,
  capacity: number,
  cap: number = STAMP_FILL_CAP,
): number {
  if (!Number.isFinite(stampCount) || !Number.isFinite(capacity) || capacity <= 0) return 0;
  if (!Number.isFinite(cap) || cap <= 0) return 0;
  const safeCount = Math.max(0, Math.floor(stampCount));
  const cells = Math.floor(capacity);
  const remainder = safeCount % cells;
  const filled = remainder === 0 && safeCount > 0 ? cells : remainder;
  return Math.min(filled, Math.floor(cap));
}
