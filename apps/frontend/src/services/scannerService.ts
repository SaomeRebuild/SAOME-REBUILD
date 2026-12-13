import { httpClient } from './httpClient';
import type {
  ScannerBackgroundRequest,
  ScannerBackgroundResponse,
  ScannerLookupResponse,
  ScannerOperationRequest,
  ScannerOperationResponse,
} from '@saome/shared/schemas/scanner';

export const scannerService = {
  async lookup(serial: string): Promise<ScannerLookupResponse> {
    return httpClient.post<ScannerLookupResponse>('/api/scanner/lookup', { serial });
  },
  async operate(payload: ScannerOperationRequest): Promise<ScannerOperationResponse> {
    return httpClient.post<ScannerOperationResponse>('/api/scanner/operation', payload);
  },
  /**
   * Re-point the holder's Wallet pass at an already-uploaded strip image.
   * The PNG must be uploaded first (PUT /api/templates/:id/stamp-images/:fillCount).
   */
  async setPassBackground(payload: ScannerBackgroundRequest): Promise<ScannerBackgroundResponse> {
    return httpClient.post<ScannerBackgroundResponse>('/api/scanner/operation/pass-background', payload);
  },
};
