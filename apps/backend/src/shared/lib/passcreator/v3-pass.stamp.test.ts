import { describe, expect, it } from 'vitest';
import { issuePass, updatePassValues } from '../passcreator';
import { BadGatewayError } from '../saomeError';
import { VALID_ENV, fetchSpy, makeResponse } from './__fixtures__';

const stamps = { stampsRemaining: '7個', totalStamps: '3/10', availableRewards: '1個' };
const rejected = () => makeResponse({ status: 400, body: { success: false, errors: ['numeric definition'] } });

describe('stamp values survive legacy fallback', () => {
  it('keeps all stamp keys when issuance retries without a legacy balance', async () => {
    fetchSpy.mockResolvedValueOnce(rejected()).mockResolvedValueOnce(makeResponse({ status: 200, body: {
      data: { identifier: 'pass-id', downloadPage: 'https://example.com/pass', iPhoneUri: 'https://example.com/apple', androidUri: 'https://example.com/google' },
    } }));
    await issuePass(VALID_ENV, 'template-id', { name: 'Holder', phone: '123', email: 'holder@example.com' }, { properties: { balance: '120元', ...stamps } });
    expect(JSON.parse((fetchSpy.mock.calls[1]![1] as RequestInit).body as string).data).toMatchObject(stamps);
  });

  it('keeps stamp keys when a value update retries without a legacy balance', async () => {
    fetchSpy.mockResolvedValueOnce(rejected())
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { data: { genericProperties: stamps } } }));
    await updatePassValues(VALID_ENV, 'pass-id', { properties: { balance: '120元', ...stamps } });
    expect(JSON.parse((fetchSpy.mock.calls[1]![1] as RequestInit).body as string).data).toEqual(stamps);
  });

  it('propagates rejection of stamp-only issuance instead of silently dropping fields', async () => {
    fetchSpy.mockResolvedValueOnce(rejected());
    await expect(issuePass(VALID_ENV, 'template-id', { name: 'Holder', phone: '123' }, { properties: stamps })).rejects.toBeInstanceOf(BadGatewayError);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });
});
