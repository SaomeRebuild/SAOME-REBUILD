/**
 * Backend scanner request/response schemas.
 * Rule 019 layer 2: re-export shared contract (single source of truth).
 */
export {
  scannerSerialSchema,
  scannerLookupRequestSchema,
  scannerHolderSchema,
  scannerEarnRuleSummarySchema,
  scannerRecentEventSchema,
  scannerLookupResponseSchema,
  scannerOperationKindSchema,
  scannerOperationRequestSchema,
  scannerOperationResponseSchema,
  scannerDeltaIdempotencyKey,
  SCANNER_OPERATION_KINDS,
} from '@saome/shared/schemas/scanner';
export type {
  ScannerSerial,
  ScannerLookupRequest,
  ScannerHolder,
  ScannerEarnRuleSummary,
  ScannerRecentEvent,
  ScannerLookupResponse,
  ScannerOperationKind,
  ScannerOperationRequest,
  ScannerOperationResponse,
} from '@saome/shared/schemas/scanner';
