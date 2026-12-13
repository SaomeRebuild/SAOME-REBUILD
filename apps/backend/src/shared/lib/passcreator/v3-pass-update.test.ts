/**
 * Conformance tests for the Passcreator V3 per-pass VALUE UPDATE client.
 *
 * @module shared/lib/passcreator/v3-pass-update.test
 *
 * The properties pinned here:
 *
 *   1. **METHOD** — the update uses PATCH, never POST. This is the
 *      single most important detail: the V3 docs state that POST on
 *      an EXISTING pass DELETES the fields you do not supply, so a
 *      POST-based "update" would wipe the holder's name, phone and
 *      barcode.
 *   2. **URL** — `/api/v3/pass/{identifier}`.
 *   3. **BODY** — only the provided fields are sent; the payload
 *      mirrors the create body's `data` wrapper.
 *   4. **DATE FORMAT** — `Y-m-d H:i`.
 *   5. **NON-ASCII** — values survive the round-trip (Rule 027 §
 *      workerd `JSON.stringify` pitfall).
 *   6. **ERRORS** — an upstream failure becomes a `BadGatewayError`.
 *   7. **READ-BACK** — the verification GET reports mismatches.
 *
 * Rule references:
 *   - Rule 000 Part C.3 — third-party errors are converted to
 *     SaomeError at the boundary.
 *   - Rule 027 § workerd JSON.stringify — non-ASCII round-trip.
 *   - Rule 019 § D.3 — third-party API contract.
 */

import { describe, it, expect } from 'vitest';
import { updatePassBackground, updatePassValues } from '../passcreator';
import { BadGatewayError } from '../saomeError';
import {
  VALID_ENV,
  fetchSpy,
  makeResponse,
} from './__fixtures__';

const IDENTIFIER = 'a0f629e6-6533-40cb-90b8-ef9093bfbb26';

function makeGetSingleBody(genericProperties: Record<string, unknown>) {
  return {
    statusCode: 200,
    success: true,
    description: 'Success',
    errors: [],
    count: 1,
    data: {
      identifier: IDENTIFIER,
      genericProperties,
    },
  };
}

describe('updatePassValues — method and URL', () => {
  it('uses PATCH (NEVER POST — POST deletes unsupplied fields)', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 100 }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 100 },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('PATCH');
    expect(init.method).not.toBe('POST');
  });

  it('targets /api/v3/pass/{identifier}', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 1 }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 1 },
    });

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      `https://app.passcreator.com/api/v3/pass/${IDENTIFIER}?async=false`,
    );
  });

  it('URL-encodes the identifier', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({}) }),
      );

    await updatePassValues(VALID_ENV, 'weird/id with space', {
      properties: { balance: 1 },
    });

    expect(fetchSpy.mock.calls[0]?.[0]).toContain(
      'weird%2Fid%20with%20space',
    );
  });
});

describe('updatePassBackground — per-pass strip override', () => {
  it('PATCHes /api/v3/pass/{identifier} with data.urlToBackground', async () => {
    fetchSpy.mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }));
    const url = 'https://cdn.example.com/api/pass-templates/t1/stamp-image/3?v=abcdef123456';

    const ok = await updatePassBackground(VALID_ENV, IDENTIFIER, url);

    expect(ok).toBe(true);
    const [target, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(target).toBe(`https://app.passcreator.com/api/v3/pass/${IDENTIFIER}?async=false`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ data: { urlToBackground: url } });
  });

  it('returns false for an empty URL without calling the API', async () => {
    expect(await updatePassBackground(VALID_ENV, IDENTIFIER, '')).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('surfaces an upstream failure as BadGatewayError', async () => {
    fetchSpy.mockResolvedValueOnce(
      makeResponse({ status: 500, body: { success: false, errors: [{ message: 'boom' }] } }),
    );
    await expect(updatePassBackground(VALID_ENV, IDENTIFIER, 'https://x/y.png')).rejects.toBeInstanceOf(BadGatewayError);
  });
});

describe('updatePassValues — body shape', () => {
  it('sends the properties inside the `data` wrapper', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 42 }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 42 },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({ data: { balance: 42 } });
  });

  it('sends ONLY the provided fields (no placeholder for absent ones)', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 1 }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 1 },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body.data)).toEqual(['balance']);
    expect(body.data).not.toHaveProperty('storedValue');
    expect(body.data).not.toHaveProperty('expirationDate');
  });

  it('NEVER sends a pass-level `storedValue` (the field was removed 2026-11-10)', async () => {
    // The pass-level `storedValue` had no reader in SAOME — there is no
    // stored-value strip in the Wallet integration. The contract no
    // longer carries it, so nothing can send it.
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 5 }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 5 },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body.data).not.toHaveProperty('storedValue');
    expect(body.data.balance).toBe(5);
  });

  it('includes expirationDate in the Passcreator Y-m-d H:i format', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({
          status: 200,
          body: makeGetSingleBody({
            memberExpiry: '2027-10-23 00:00',
            expirationDate: '2027-10-23 00:00',
          }),
        }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      expirationDate: '2027-10-23 00:00',
      properties: { memberExpiry: '2027-10-23 00:00' },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body.data.expirationDate).toBe('2027-10-23 00:00');
  });

  it('keeps numeric values as JSON numbers (not currency strings)', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 199.99 }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 199.99 },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(typeof body.data.balance).toBe('number');
    expect(body.data.balance).toBe(199.99);
  });

  it('preserves non-ASCII values (Rule 027 § workerd JSON.stringify pitfall)', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({
          status: 200,
          body: makeGetSingleBody({ memberName: '王小明' }),
        }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { memberName: '王小明' },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body.data.memberName).toBe('王小明');
    expect(result.verified).toBe(true);
  });
});

describe('updatePassValues — read-back verification', () => {
  it('reports verified when the read-back matches', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 42 }) }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 42 },
    });

    expect(result.verified).toBe(true);
    expect(result.mismatchedFields).toEqual([]);
    expect(result.identifier).toBe(IDENTIFIER);
  });

  it('reports the mismatched field when the read-back differs', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 7 }) }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 42 },
    });

    expect(result.verified).toBe(false);
    expect(result.mismatchedFields).toEqual(['balance']);
  });

  it('reports a mismatch when Passcreator DROPPED the field entirely', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({}) }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 42 },
    });

    expect(result.verified).toBe(false);
    expect(result.mismatchedFields).toEqual(['balance']);
  });

  it('a failed verification GET does NOT throw (the PATCH already landed)', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockRejectedValueOnce(new Error('network down'));

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 42 },
    });

    expect(result.verified).toBe(false);
    expect(result.mismatchedFields).toEqual(['balance']);
  });
});

describe('updatePassValues — upstream errors', () => {
  it('throws BadGatewayError when Passcreator rejects the update', async () => {
    fetchSpy.mockResolvedValueOnce(
      makeResponse({
        status: 400,
        body: {
          success: false,
          errors: [{ property: 'balance', message: 'must be a number' }],
        },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, { properties: { balance: 'x' } }),
    ).rejects.toBeInstanceOf(BadGatewayError);
  });

  it('throws BadGatewayError on a network failure', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, { properties: { balance: 1 } }),
    ).rejects.toBeInstanceOf(BadGatewayError);
  });

  it('throws BadGatewayError when the response is not JSON', async () => {
    fetchSpy.mockResolvedValueOnce(
      makeResponse({ status: 200, body: '<html>502</html>' }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, { properties: { balance: 1 } }),
    ).rejects.toBeInstanceOf(BadGatewayError);
  });
});

/**
 * The `∞` fallback (2026-10-26).
 *
 * A holder with no expiry date writes the `∞` sentinel into the
 * expiry property. Passcreator accepts that ONLY when the template
 * declares the slot as a `text` field. A template pushed BEFORE the
 * tenant switched the card to "never expires" still declares it as
 * `date`, and Passcreator then rejects the WHOLE PATCH with a 400 —
 * which would also block the other fields (balance / points).
 *
 * So the client retries ONCE without the sentinel and flags the
 * result as `degraded`.
 */
describe('updatePassValues — the "∞" sentinel fallback', () => {
  const INFINITY = '∞';

  it('sends the "∞" sentinel VERBATIM (not \\u-escaped) in the PATCH body', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ memberExpiry: INFINITY }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { memberExpiry: INFINITY },
    });

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const rawBody = init.body as string;
    expect(rawBody).toContain(INFINITY);
    expect(rawBody).not.toContain('\\u221e');
  });

  it('retries WITHOUT the sentinel when the upstream rejects it with a 400', async () => {
    fetchSpy
      // 1st PATCH → 400 (the template still declares the slot as `date`).
      .mockResolvedValueOnce(
        makeResponse({
          status: 400,
          body: {
            success: false,
            errors: [{ property: 'memberExpiry', message: 'A provided field value is invalid' }],
          },
        }),
      )
      // 2nd PATCH (no sentinel) → 200.
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      // Read-back GET.
      .mockResolvedValueOnce(
        makeResponse({
          status: 200,
          body: makeGetSingleBody({ memberExpiry: '2027-10-23 00:00', balance: 100 }),
        }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { memberExpiry: INFINITY, balance: 100 },
    });

    // The retry went out WITHOUT the sentinel, but WITH the other fields.
    const retryInit = fetchSpy.mock.calls[1]?.[1] as RequestInit;
    const retryBody = JSON.parse(retryInit.body as string);
    expect(retryBody.data).not.toHaveProperty('memberExpiry');
    expect(retryBody.data.balance).toBe(100);

    // The caller is told the update was only partially applied.
    expect(result.degraded).toBe(true);
    expect(result.verified).toBe(false);
    expect(result.mismatchedFields).toContain('memberExpiry');
  });

  it('leaves the normal-path PATCH body UNCHANGED (single PATCH, no key removal)', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 100, points: 5 }) }),
      );

    await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 100, points: 5 },
    });

    // Exactly ONE upstream call before the verification GET — the
    // fallback must not fire on the happy path.
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('PATCH');
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({ data: { balance: 100, points: 5 } });
  });

  it('does NOT retry when the payload carries no sentinel', async () => {
    fetchSpy.mockResolvedValueOnce(
      makeResponse({
        status: 400,
        body: { success: false, errors: [{ property: 'phone', message: 'must be a number' }] },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, { properties: { phone: 'x' } }),
    ).rejects.toBeInstanceOf(BadGatewayError);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  // 2026-11-08 — the balance slot now carries a currency amount WITH its
  // unit (`0元` / `NT$ 0` / `R0`), so it is a STRING. A template pushed
  // before the downgrade still declares `balance` as `number` and
  // rejects the string with a 400 — which used to take the WHOLE PATCH
  // down (every other field stopped syncing too).
  //
  // The drop-and-retry fallback must recognise `balance` as a
  // type-risky key and drop ONLY it on the retry.
  it('retries WITHOUT the balance slot when a legacy template rejects the unit string (regression — 2026-11-08)', async () => {
    fetchSpy
      // 1st PATCH → 400 (the template still declares `balance` as `number`).
      .mockResolvedValueOnce(
        makeResponse({
          status: 400,
          body: {
            success: false,
            errors: [{ property: 'balance', message: 'must be a number' }],
          },
        }),
      )
      // 2nd PATCH (no balance) → 200.
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      // Read-back GET.
      .mockResolvedValueOnce(
        makeResponse({
          status: 200,
          body: makeGetSingleBody({ phone: '0900000000' }),
        }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: '0元', phone: '0900000000' },
    });

    // The retry dropped ONLY the type-risky balance — the phone landed.
    const retryInit = fetchSpy.mock.calls[1]?.[1] as RequestInit;
    const retryBody = JSON.parse(retryInit.body as string);
    expect(retryBody.data).not.toHaveProperty('balance');
    expect(retryBody.data.phone).toBe('0900000000');

    // The caller is told the update was only partially applied.
    expect(result.degraded).toBe(true);
  });

  it('rethrows the ORIGINAL error when the retry also fails', async () => {
    fetchSpy.mockResolvedValue(
      makeResponse({
        status: 400,
        body: { success: false, errors: [{ property: 'memberExpiry', message: 'A provided field value is invalid' }] },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, {
        properties: { memberExpiry: INFINITY },
      }),
    ).rejects.toBeInstanceOf(BadGatewayError);

    // Two attempts: the original + the retry.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry on a non-400 upstream failure (500)', async () => {
    fetchSpy.mockResolvedValueOnce(
      makeResponse({
        status: 500,
        body: { success: false, errors: [{ property: 'memberExpiry', message: 'boom' }] },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, {
        properties: { memberExpiry: INFINITY },
      }),
    ).rejects.toBeInstanceOf(BadGatewayError);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('reports degraded=false for a normal (fully applied) update', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 100 }) }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { balance: 100 },
    });

    expect(result.degraded).toBe(false);
    expect(result.verified).toBe(true);
  });
});

/**
 * The discount-slot type fallback (2026-10-27).
 *
 * The discount card's `pointsToNextTierDiscount` /
 * `discountTierBracket` / `accumulatedSpendDiscount` slots carry
 * display strings (`10元` / `NT$ 10` / `2%`), because the unit
 * placement follows the template's language.
 *
 * A template pushed BEFORE the 2026-10-27 downgrade still declares
 * those slots as `number`. Passcreator validates a per-pass value
 * against the field type its TEMPLATE declared, so it rejects the
 * string with a 400 — and the rejection takes the WHOLE PATCH down:
 * the balance / points in the same payload stop syncing too.
 *
 * So the client retries ONCE without the offending slots and flags
 * the result as `degraded`. The tenant's next Step 8 re-push
 * (declaring the slots as `text`) makes the values land again.
 */
describe('updatePassValues — the discount-slot type fallback', () => {
  it('retries WITHOUT the discount slots when the upstream rejects them with a 400', async () => {
    fetchSpy
      // 1st PATCH → 400 (the template still declares the slot as `number`).
      .mockResolvedValueOnce(
        makeResponse({
          status: 400,
          body: {
            success: false,
            errors: [
              {
                property: 'pointsToNextTierDiscount',
                message: 'A provided field value is invalid',
              },
            ],
          },
        }),
      )
      // 2nd PATCH (no discount slots) → 200.
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      // Read-back GET.
      .mockResolvedValueOnce(
        makeResponse({
          status: 200,
          body: makeGetSingleBody({ balance: 100 }),
        }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: {
        pointsToNextTierDiscount: '10元',
        discountTierBracket: '1%',
        accumulatedSpendDiscount: '0元',
        balance: 100,
      },
    });

    // The retry went out WITHOUT the discount slots, but WITH the
    // other fields — the balance still synced.
    const retryInit = fetchSpy.mock.calls[1]?.[1] as RequestInit;
    const retryBody = JSON.parse(retryInit.body as string);
    expect(retryBody.data).not.toHaveProperty('pointsToNextTierDiscount');
    expect(retryBody.data).not.toHaveProperty('discountTierBracket');
    expect(retryBody.data).not.toHaveProperty('accumulatedSpendDiscount');
    expect(retryBody.data.balance).toBe(100);

    // The caller is told the update was only partially applied.
    expect(result.degraded).toBe(true);
    expect(result.verified).toBe(false);
    expect(result.mismatchedFields).toContain('pointsToNextTierDiscount');
  });

  it('sends the discount slots on the FIRST attempt (no needless retry)', async () => {
    fetchSpy
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({
          status: 200,
          body: makeGetSingleBody({ pointsToNextTierDiscount: '10元' }),
        }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { pointsToNextTierDiscount: '10元' },
    });

    // Exactly ONE upstream call before the verification GET.
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body.data.pointsToNextTierDiscount).toBe('10元');
    expect(result.degraded).toBe(false);
  });

  it('does NOT drop a NUMERIC value on a downgraded slot', async () => {
    // A number would be accepted by a `number`-typed template, so
    // dropping it would throw away a value that could have landed.
    fetchSpy.mockResolvedValueOnce(
      makeResponse({
        status: 400,
        body: {
          success: false,
          errors: [{ property: 'balance', message: 'must be a number' }],
        },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, {
        properties: { accumulatedSpendDiscount: 12 },
      }),
    ).rejects.toBeInstanceOf(BadGatewayError);

    // No retry — the payload had no droppable key.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('retries WITHOUT the visitCount slot when a legacy template rejects it with a 400', async () => {
    // 2026-10-27 — `visitCount` joined the downgraded set. A template
    // pushed BEFORE the downgrade still declares the slot as
    // `number`, so Passcreator rejects the `5 次` string with a 400
    // that would take the whole PATCH down.
    fetchSpy
      .mockResolvedValueOnce(
        makeResponse({
          status: 400,
          body: {
            success: false,
            errors: [
              { property: 'visitCount', message: 'A provided field value is invalid' },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 100 }) }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: { visitCount: '5 次', balance: 100 },
    });

    // The retry went out WITHOUT the visit counter, but WITH the
    // balance — the other fields still synced.
    const retryInit = fetchSpy.mock.calls[1]?.[1] as RequestInit;
    const retryBody = JSON.parse(retryInit.body as string);
    expect(retryBody.data).not.toHaveProperty('visitCount');
    expect(retryBody.data.balance).toBe(100);

    expect(result.degraded).toBe(true);
    expect(result.verified).toBe(false);
    expect(result.mismatchedFields).toContain('visitCount');
  });

  it('does NOT drop a NON-discount string slot (e.g. memberLevel)', async () => {
    // `memberLevel` was always a `text` slot — it can never be the
    // cause of a type mismatch, so it must not be sacrificed.
    fetchSpy.mockResolvedValueOnce(
      makeResponse({
        status: 400,
        body: {
          success: false,
          errors: [{ property: 'memberLevel', message: 'invalid' }],
        },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, {
        properties: { memberLevel: '基本' },
      }),
    ).rejects.toBeInstanceOf(BadGatewayError);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('drops the sentinel AND the discount slots in ONE retry', async () => {
    // The two fallback sets are merged, so a payload that trips both
    // conditions still costs exactly one extra round trip.
    fetchSpy
      .mockResolvedValueOnce(
        makeResponse({
          status: 400,
          body: {
            success: false,
            errors: [{ property: 'memberExpiry', message: 'invalid' }],
          },
        }),
      )
      .mockResolvedValueOnce(makeResponse({ status: 200, body: { success: true } }))
      .mockResolvedValueOnce(
        makeResponse({ status: 200, body: makeGetSingleBody({ balance: 100 }) }),
      );

    const result = await updatePassValues(VALID_ENV, IDENTIFIER, {
      properties: {
        memberExpiry: '∞',
        pointsToNextTierDiscount: '10元',
        balance: 100,
      },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(3); // PATCH + retry + read-back

    const retryInit = fetchSpy.mock.calls[1]?.[1] as RequestInit;
    const retryBody = JSON.parse(retryInit.body as string);
    expect(retryBody.data).not.toHaveProperty('memberExpiry');
    expect(retryBody.data).not.toHaveProperty('pointsToNextTierDiscount');
    expect(retryBody.data.balance).toBe(100);
    expect(result.degraded).toBe(true);
  });

  it('rethrows the ORIGINAL error when the retry also fails', async () => {
    fetchSpy.mockResolvedValue(
      makeResponse({
        status: 400,
        body: {
          success: false,
          errors: [
            { property: 'pointsToNextTierDiscount', message: 'invalid' },
          ],
        },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, {
        properties: { pointsToNextTierDiscount: '10元' },
      }),
    ).rejects.toBeInstanceOf(BadGatewayError);

    // Two attempts: the original + the retry.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry on a non-400 upstream failure (500)', async () => {
    fetchSpy.mockResolvedValueOnce(
      makeResponse({
        status: 500,
        body: {
          success: false,
          errors: [{ property: 'pointsToNextTierDiscount', message: 'boom' }],
        },
      }),
    );

    await expect(
      updatePassValues(VALID_ENV, IDENTIFIER, {
        properties: { pointsToNextTierDiscount: '10元' },
      }),
    ).rejects.toBeInstanceOf(BadGatewayError);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
