import { httpClient } from './httpClient';
import type { ScannerLookupResponse, ScannerOperationRequest, ScannerOperationResponse } from '@saome/shared/schemas/scanner';

export const scannerService = {
  async lookup(serial: string): Promise<ScannerLookupResponse> {
    return httpClient.post<ScannerLookupResponse>('/api/scanner/lookup', { serial });
  },
  async operate(payload: ScannerOperationRequest): Promise<ScannerOperationResponse> {
    return httpClient.post<ScannerOperationResponse>('/api/scanner/operation', payload);
  },
};
