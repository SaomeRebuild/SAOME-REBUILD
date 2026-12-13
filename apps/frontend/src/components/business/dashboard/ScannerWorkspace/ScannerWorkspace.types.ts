import type { ScannerLookupResponse, ScannerOperationKind, ScannerOperationResponse } from '@saome/shared/schemas/scanner';
export type { ScannerLookupResponse, ScannerOperationKind };
export interface ScannerOperationDraft {
  kind: ScannerOperationKind;
  amount?: number;
  discountPercent?: number;
  pointsToSpend?: number;
  stamps?: number;
  metric?: string;
  delta?: number;
  reason?: string;
  /** Stamp rewards used on this transaction (stamp_checkout). */
  rewardsToUse?: number;
  /** Simulated payment method (not written to the ledger). */
  paymentMethod?: 'cash' | 'card';
  /** stampBalance a refund reverses (stamp_refund). */
  stampBalanceToReverse?: number;
  /** Redeemed rewards a refund reverses (stamp_refund). */
  rewardsToReverse?: number;
}

/**
 * Result of an operation panel submit.
 *
 * `operation` is the committed backend response (null on failure) so the
 * panel can refresh the per-pass strip from the NEW snapshot without a
 * second lookup.
 */
export interface ScannerSubmitResult {
  ok: boolean;
  operation: ScannerOperationResponse | null;
}
