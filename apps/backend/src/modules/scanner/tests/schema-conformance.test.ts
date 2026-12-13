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
      ['availableStampRewards','backFields','cardType','currency','description','earnRule','holder','lastVisitAt','passHolderId','passIdentifier','recentEvents','snapshot','stampAccrualMode','stampBackgroundColor','stampBackgroundImageUrl','stampBackgroundUrl','stampGridRows','stampIconColor','stampIconId','stampReward','templateId','templateName'].sort());
  });
  it('background request/response mirror the shared contract', () => {
    expect(backend.scannerBackgroundRequestSchema).toBe(shared.scannerBackgroundRequestSchema);
    expect(backend.scannerBackgroundResponseSchema).toBe(shared.scannerBackgroundResponseSchema);
    expect(Object.keys(shared.scannerBackgroundRequestSchema.shape).sort()).toEqual(['fillCount','serial']);
    expect(shared.scannerBackgroundRequestSchema.safeParse({ serial: 'S', fillCount: 16 }).success).toBe(false);
    expect(shared.scannerBackgroundRequestSchema.safeParse({ serial: 'S', fillCount: 15 }).success).toBe(true);
  });
});
