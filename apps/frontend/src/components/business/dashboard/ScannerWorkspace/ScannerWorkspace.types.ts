import type { ScannerLookupResponse, ScannerOperationKind } from '@saome/shared/schemas/scanner';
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
}
