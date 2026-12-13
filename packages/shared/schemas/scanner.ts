/**
 * Scanner wire contract (lookup + operation).
 *
 * @module shared/schemas/scanner
 * @description The single source of truth for the staff scanner API
 * (Rule 019 layer 1). The backend request/response schemas mirror this
 * file and a conformance test pins the field sets together.
 * See runs/decisions/2026-12-10-pass-scanner-event-semantics.md.
 */

import { z } from 'zod';
import { cardTypeSchema } from './card/enums';
import { passValueMetricSchema, passValuesSnapshotSchema } from './passValues';

export const scannerSerialSchema = z.string().trim().min(1).max(256);
export type ScannerSerial = z.infer<typeof scannerSerialSchema>;

export const scannerLookupRequestSchema = z.object({
  serial: scannerSerialSchema,
});
export type ScannerLookupRequest = z.infer<typeof scannerLookupRequestSchema>;

export const scannerHolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  phoneCountryCode: z.string().nullable(),
  phoneNumber: z.string().nullable(),
  email: z.string().nullable(),
  birthday: z.string().nullable(),
});
export type ScannerHolder = z.infer<typeof scannerHolderSchema>;

export const scannerEarnRuleSummarySchema = z.object({
  /** Machine-readable rule kind the UI uses to label the preview. */
  kind: z.enum([
    'reward-per-spend',
    'reward-per-visit',
    'cashback-tier',
    'discount-tier',
    'membership-manual-discount',
    'gift-points-spend',
    'none',
  ]),
  /** Estimated points earned for the entered amount (null = not applicable). */
  estimatedPoints: z.number().nullable(),
  /** Resolved tier percent for cashback/discount cards (null otherwise). */
  tierPercent: z.number().nullable(),
  /** Human-readable rule text rendered verbatim (already localized server-side? no - template data). */
  label: z.string(),
});
export type ScannerEarnRuleSummary = z.infer<typeof scannerEarnRuleSummarySchema>;

export const scannerRecentEventSchema = z.object({
  id: z.string(),
  at: z.string(),
  type: z.string(),
  metric: passValueMetricSchema.nullable(),
  delta: z.number().nullable(),
});
export type ScannerRecentEvent = z.infer<typeof scannerRecentEventSchema>;

export const scannerLookupResponseSchema = z.object({
  holder: scannerHolderSchema,
  passHolderId: z.string(),
  passIdentifier: z.string().nullable(),
  cardType: cardTypeSchema.nullable(),
  templateId: z.string(),
  templateName: z.string(),
  currency: z.enum(['TWD', 'ZAR']).nullable(),
  stampGridRows: z.number().int().min(1).max(4).nullable(),
  /** Stamp icon id (null when the template has no stamp icon configured). */
  stampIconId: z.string().nullable(),
  /** Icon tint used when the scanner recomposes the strip (hex, with '#'). */
  stampIconColor: z.string().nullable(),
  /** Template background image proxy URL (null when the template uses a color). */
  stampBackgroundImageUrl: z.string().nullable(),
  /** Template background color used when no background image is set. */
  stampBackgroundColor: z.string().nullable(),
  /** Public proxy URL of the CURRENT `stamp-{fillCount}.png` (null when none uploaded). */
  stampBackgroundUrl: z.string().nullable(),
  /** How the stamp card earns stamps (null for other card types). */
  stampAccrualMode: z.enum(['per_stamp', 'per_visit', 'per_spend']).nullable(),
  /** The stamp reward configuration (null when the template has none). */
  stampReward: z.object({
    rewardType: z.enum(['amount_off', 'percent_off']),
    rewardValue: z.number().positive(),
    maxDiscountAmount: z.number().min(0).nullable(),
  }).nullable(),
  /** Stamp rewards the holder may redeem right now. */
  availableStampRewards: z.number().int().min(0),
  description: z.string().nullable(),
  backFields: z.array(z.object({ label: z.string(), value: z.string() })),
  snapshot: passValuesSnapshotSchema,
  lastVisitAt: z.string().nullable(),
  earnRule: scannerEarnRuleSummarySchema,
  recentEvents: z.array(scannerRecentEventSchema),
});
export type ScannerLookupResponse = z.infer<typeof scannerLookupResponseSchema>;

export const SCANNER_OPERATION_KINDS = [
  'checkout',
  'membership_discount_checkout',
  'visit',
  'stamp',
  'redeem_stamp_reward',
  'gift_spend',
  'manual_adjust',
  'refund',
  'stamp_checkout',
  'unstamp',
  'stamp_refund',
] as const;
export const scannerOperationKindSchema = z.enum(SCANNER_OPERATION_KINDS);
export type ScannerOperationKind = z.infer<typeof scannerOperationKindSchema>;

const positiveAmount = z.number().positive().finite();
const nonNegativeAmount = z.number().nonnegative().finite();

export const scannerOperationRequestSchema = z
  .object({
    serial: scannerSerialSchema,
    kind: scannerOperationKindSchema,
    /** Checkout/refund gross amount; gift_spend uses pointsToSpend instead. */
    amount: positiveAmount.optional(),
    /** Membership manual discount percent, 0..100 (exclusive of 0 when kind requires it). */
    discountPercent: z.number().min(0).max(100).finite().optional(),
    /** Gift-card points to spend (gift_spend) or points to reverse (refund). */
    pointsToSpend: z.number().int().positive().optional(),
    cashbackToReverse: nonNegativeAmount.optional(),
    /** Stamp count for `stamp` (default 1 at the logic layer). */
    stamps: z.number().int().positive().max(100).optional(),
    /** Manual-adjust target metric (manual_adjust only). */
    metric: passValueMetricSchema.optional(),
    /** Manual-adjust signed delta (manual_adjust only). */
    delta: z.number().finite().optional(),
    /** Required for manual_adjust and refund (audit reason). */
    reason: z.string().trim().min(1).max(240).optional(),
    /** Stamp rewards used on this transaction (stamp_checkout). */
    rewardsToUse: z.number().int().min(0).max(100).optional(),
    /** Simulated payment method chosen at the counter (not written to the ledger). */
    paymentMethod: z.enum(['cash', 'card']).optional(),
    /** stampBalance a refund should reverse (stamp_refund). */
    stampBalanceToReverse: nonNegativeAmount.optional(),
    /** Redeemed rewards a refund should reverse (stamp_refund). */
    rewardsToReverse: z.number().int().min(0).optional(),
    idempotencyKey: z.string().uuid(),
  })
  .superRefine((req, ctx) => {
    const need = (cond: boolean, path: string, msg: string) => {
      if (!cond) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message: msg });
    };
    if (req.kind === 'checkout' || req.kind === 'refund') need(req.amount !== undefined && req.amount > 0, 'amount', 'amount is required');
    if (req.kind === 'stamp_checkout') need(req.amount !== undefined && req.amount > 0, 'amount', 'amount is required');
    if (req.kind === 'stamp_refund') need(req.amount !== undefined && req.amount > 0, 'amount', 'amount is required');
    if (req.kind === 'membership_discount_checkout') {
      need(req.amount !== undefined && req.amount > 0, 'amount', 'amount is required');
      need(req.discountPercent !== undefined && req.discountPercent > 0 && req.discountPercent < 100, 'discountPercent', 'discountPercent must be between 0 and 100 exclusive');
    }
    if (req.kind === 'gift_spend') need(req.pointsToSpend !== undefined, 'pointsToSpend', 'pointsToSpend is required');
    if (req.kind === 'manual_adjust') {
      need(req.metric !== undefined, 'metric', 'metric is required');
      need(req.delta !== undefined && req.delta !== 0, 'delta', 'a non-zero delta is required');
      need(Boolean(req.reason), 'reason', 'reason is required');
    }
    if (req.kind === 'refund') need(Boolean(req.reason), 'reason', 'reason is required');
  });
export type ScannerOperationRequest = z.infer<typeof scannerOperationRequestSchema>;

export const scannerOperationResponseSchema = z.object({
  passHolderId: z.string(),
  kind: scannerOperationKindSchema,
  duplicate: z.boolean(),
  visitCounted: z.boolean(),
  appliedDeltas: z.array(z.object({ metric: passValueMetricSchema, delta: z.number() })),
  eventIds: z.array(z.string()),
  snapshot: passValuesSnapshotSchema,
});
export type ScannerOperationResponse = z.infer<typeof scannerOperationResponseSchema>;

/** Sub-key derivation for a multi-delta operation (decision Q3). */
export function scannerDeltaIdempotencyKey(operationKey: string, index: number): string {
  return `${operationKey}#${index}`;
}

/**
 * Request for `POST /api/scanner/operation/pass-background`.
 *
 * `fillCount` is the strip index (`0..STAMP_FILL_CAP`) the client just
 * composed and uploaded; the backend only re-points the pass at it.
 */
export const scannerBackgroundRequestSchema = z.object({
  serial: scannerSerialSchema,
  fillCount: z.number().int().min(0).max(15),
});
export type ScannerBackgroundRequest = z.infer<typeof scannerBackgroundRequestSchema>;

export const scannerBackgroundResponseSchema = z.object({
  passHolderId: z.string(),
  /** The per-pass strip URL now set on the Wallet pass. */
  urlToBackground: z.string(),
});
export type ScannerBackgroundResponse = z.infer<typeof scannerBackgroundResponseSchema>;
