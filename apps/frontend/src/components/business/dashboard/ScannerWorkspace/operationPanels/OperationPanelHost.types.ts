import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';
import type { ScannerOperationDraft, ScannerSubmitResult } from '../ScannerWorkspace.types';

/** Props every card-type operation panel receives from the host. */
export interface OperationPanelProps {
  data: ScannerLookupResponse;
  submitting: boolean;
  /** Hand a draft to the parent, which calls the scanner API. */
  onSubmit: (draft: ScannerOperationDraft) => Promise<ScannerSubmitResult>;
  /** Whether the visit of this transaction counts (24h rule). */
  visitCounted: boolean;
}
