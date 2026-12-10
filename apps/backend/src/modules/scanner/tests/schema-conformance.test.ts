import { describe, it, expect } from 'vitest';
import * as backend from '../schemas/request';
import * as shared from '@saome/shared/schemas/scanner';

describe('scanner schema conformance (Rule 019 layer2 vs layer1)', () => {
  it('re-exports identical schemas', () => {
    expect(backend.scannerLookupRequestSchema).toBe(shared.scannerLookupRequestSchema);
    expect(backend.scannerOperationRequestSchema).toBe(shared.scannerOperationRequestSchema);
    expect(backend.scannerLookupResponseSchema).toBe(shared.scannerLookupResponseSchema);
    expect(backend.scannerOperationResponseSchema).toBe(shared.scannerOperationResponseSchema);
  });
  it('lookup keys match', () => {
    expect(Object.keys(shared.scannerLookupResponseSchema.shape).sort()).toEqual(
      ['backFields','cardType','currency','description','earnRule','holder','lastVisitAt','passHolderId','passIdentifier','recentEvents','snapshot','stampGridRows','templateId','templateName'].sort());
  });
});
