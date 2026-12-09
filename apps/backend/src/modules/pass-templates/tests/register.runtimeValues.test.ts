/** Registration runtime values: opening events, idempotency, issuance, and retry durability. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/shared/db/client';
import * as templatesDb from '../db/templates';
import * as passHoldersDb from '../db/passHolders';
import * as passEventsDb from '../db/passEvents';
import * as passcreator from '@/shared/lib/passcreator';
import { registerService } from '../services/registerService';
import { ensureRegistrationRuntimeState } from '../services/passRegistrationService';
import type { PublicTemplateRow } from '../db/templates';
import type { PassHolderRow } from '../db/passHolders';
import { emptyPassValuesMetrics } from '@saome/shared/schemas/passValues';
import * as templateSync from '../services/passTemplateSync';
import * as cardsTemplatesDb from '@/modules/cards/db/templates';

const TEMPLATE_ID = '716c4244-6c63-496d-a967-6c87cdac605d';

const TEMPLATE_ROW: PublicTemplateRow = {
  id: TEMPLATE_ID,
  name: 'Café Rewards',
  card_type: 'reward_card',
  settings: { logoText: 'Café 咖啡', issuerName: 'Café Rewards Co.' },
  passcreator_template_id: 'pc-tpl-1',
};

const GIFT_TEMPLATE_ROW: PublicTemplateRow = {
  id: TEMPLATE_ID,
  name: 'Gift Card Studio',
  card_type: 'gift_card',
  settings: {
    logoText: 'Gift',
    issuerName: 'Gift Card Studio',
    giftCardAmount: 100,
    giftCardPoints: 10,
    giftCardCheckoutMinPoints: 100,
    giftCardCheckoutMaxPoints: 10_000,
    giftCardCheckoutMinAmount: 100,
    giftCardCheckoutMaxAmount: 10_000,
  },
  // The DB layer projects the six `giftCard*` settings into this
  // object (see `GIFT_CARD_CONFIG_SQL_FRAGMENT` in db/templates.ts).
  // The fixture mirrors what `findPublicTemplateById` actually
  // returns — without it the service sees an unconfigured gift card.
  gift_card_config: {
    giftCardAmount: 100,
    giftCardPoints: 10,
    giftCardCheckoutMinPoints: 100,
    giftCardCheckoutMaxPoints: 10_000,
    giftCardCheckoutMinAmount: 100,
    giftCardCheckoutMaxAmount: 10_000,
  },
  currency: 'TWD',
  passcreator_template_id: 'pc-tpl-gift',
};

const HOLDER: PassHolderRow = {
  id: 'holder-new',
  template_id: TEMPLATE_ID,
  name: '王小明',
  phone_country_code: '+886',
  phone_number: '912345678',
  birthday: '1990-01-15',
  email: 'wang@example.com',
  payment_status: 'not_required',
  created_at: new Date('2026-10-24T08:00:00.000Z'),
  updated_at: new Date('2026-10-24T08:00:00.000Z'),
};

const validPayload = {
  name: '王小明',
  phoneCountryCode: '+886' as const,
  phoneNumber: '912345678',
  birthday: '1990-01-15',
  email: 'wang@example.com',
};

const giftPayload = {
  ...validPayload,
  purchasedPoints: 500,
  paymentProvider: 'ecpay' as const,
  paymentStatus: 'completed' as const,
};

const MOCK_ENV = {
  PASSCREATOR_API_URL: 'https://app.passcreator.com',
  PASSCREATOR_API_KEY: 'test-key',
  PASSCREATOR_PASS_TYPE_ID: 'pass.saome.org.passcreator',
} as const;

function makeMockSql() {
  const tx = {} as Sql;
  const sql = {
    begin: vi.fn(async (callback: (transaction: Sql) => Promise<unknown>) =>
      callback(tx),
    ),
  } as unknown as Sql;
  return { sql, tx };
}

beforeEach(() => {
  vi.restoreAllMocks();
  // Keep barcode recovery deterministic when an issuance fixture has no barcode.
  vi.spyOn(passcreator, 'getPassByIdentifier').mockRejectedValue(new Error('No barcode fixture'));
  vi.spyOn(passcreator, 'listPasses').mockRejectedValue(new Error('No barcode fixture'));
  vi.spyOn(passHoldersDb, 'lockPassHolderRuntimeValues').mockResolvedValue({
    pass_values_snapshot: null,
    pass_values_snapshot_updated_at: null,
  });
  vi.spyOn(passHoldersDb, 'hasPassEventOrderingInversion').mockResolvedValue(false);
  vi.spyOn(passEventsDb, 'listUnfoldedPassEvents').mockResolvedValue([]);
  vi.spyOn(passEventsDb, 'markPassEventsFolded').mockResolvedValue(undefined);
  vi.spyOn(passEventsDb, 'resetPassEventFoldFlags').mockResolvedValue(undefined);
  vi.spyOn(passEventsDb, 'findPassHolderOpeningEventId').mockImplementation(async (sql, holderId) => {
    const rows = await passEventsDb.listCompletePassEvents(sql, holderId);
    return rows.find(row => row.event_type === 'registered')?.id ?? null;
  });
  // 2026-10-27 — the registration service writes the resolved
  // discount tier via this DB function. The mock `sql` is not a
  // callable tagged template, so the real implementation cannot run
  // against it — stub it for every test in this file.
  vi.spyOn(passHoldersDb, 'updatePassHolderCurrentTier').mockResolvedValue(undefined);
});

describe('ensureRegistrationRuntimeState — DB-level one-registered-per-holder invariant', () => {
  /**
   * Migration 029 added the partial unique index
   * `pass_events_one_registered_per_holder_idx`, so a SECOND
   * `registered` row for the same holder is rejected by Postgres with
   * SQLSTATE 23505 (unique_violation) — even when the idempotency key
   * differs.
   *
   * The application layer must treat that rejection as an IDEMPOTENT
   * REPLAY, not as a server error:
   *   - the holder's existing opening event stays the opening fact,
   *   - the snapshot is derived from the ledger that already exists,
   *   - `duplicate` is true,
   *   - and the caller gets a normal result instead of a raw 500.
   */
  const EXISTING_REGISTERED_ROW = {
    id: 'event-existing',
    pass_holder_id: HOLDER.id,
    event_type: 'registered',
    payload: {
      metrics: { ...emptyPassValuesMetrics(), giftPoints: 500 },
      expiryDate: null,
    },
    occurred_at: '2026-10-24T08:00:00.000Z',
    created_at: '2026-10-24T08:00:00.000Z',
    idempotency_key: 'registered:holder-new',
  };

  /** The error shape Postgres raises for the partial unique index. */
  function uniqueViolationError(): Error {
    return Object.assign(
      new Error(
        'duplicate key value violates unique constraint "pass_events_one_registered_per_holder_idx"',
      ),
      {
        code: '23505',
        constraint: 'pass_events_one_registered_per_holder_idx',
        constraint_name: 'pass_events_one_registered_per_holder_idx',
      },
    );
  }

  it('treats the DB-level rejection as an idempotent replay (NOT a 500)', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    // The DB refuses the second `registered` row.
    const appendSpy = vi
      .spyOn(passEventsDb, 'appendPassEvent')
      .mockRejectedValue(uniqueViolationError());
    // The holder's ledger ALREADY holds an opening event.
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      EXISTING_REGISTERED_ROW,
    ]);
    const snapshotSpy = vi
      .spyOn(passHoldersDb, 'updatePassHolderPassValuesSnapshot')
      .mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
    vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-1',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    const outcome = await ensureRegistrationRuntimeState(sql, {
      passHolderId: HOLDER.id,
      cardType: TEMPLATE_ROW.card_type,
      settings: TEMPLATE_ROW.settings,
      registeredAt: '2026-10-24T08:00:00.000Z',
    });

    // Clean idempotent outcome — no throw, and the caller is told the
    // opening event already existed.
    expect(outcome.duplicate).toBe(true);
    expect(outcome.eventId).toBe(EXISTING_REGISTERED_ROW.id);
    // The snapshot comes from the EXISTING ledger — the holder keeps
    // the 500 points their opening event recorded. A rejected insert
    // must NOT reset the holder's state to a freshly computed one.
    expect(outcome.snapshot.metrics.giftPoints).toBe(500);
    expect(snapshotSpy).toHaveBeenCalledWith(
      expect.anything(),
      HOLDER.id,
      expect.objectContaining({ metrics: expect.objectContaining({ giftPoints: 500 }) }),
    );
    // The append WAS attempted (the DB is the arbiter) — it is the
    // rejection that is handled, not a skipped write.
    expect(appendSpy).toHaveBeenCalledTimes(1);
  });

  it('re-raises any other failure untouched', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    vi.spyOn(passEventsDb, 'appendPassEvent').mockRejectedValue(
      new Error('connection terminated unexpectedly'),
    );

    const { sql } = makeMockSql();
    await expect(
      ensureRegistrationRuntimeState(sql, {
        passHolderId: HOLDER.id,
        cardType: TEMPLATE_ROW.card_type,
        settings: TEMPLATE_ROW.settings,
        registeredAt: '2026-10-24T08:00:00.000Z',
      }),
    ).rejects.toThrow('connection terminated unexpectedly');
  });
});

describe('registerService — runtime value initialization', () => {
  it('creates ONE registered event + snapshot for a new holder', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    const appendSpy = vi
      .spyOn(passEventsDb, 'appendPassEvent')
      .mockResolvedValue({
        row: {
          id: 'event-1',
          pass_holder_id: HOLDER.id,
          event_type: 'registered',
          payload: {
            metrics: emptyPassValuesMetrics(),
            expiryDate: null,
          },
          occurred_at: '2026-10-24T08:00:00.000Z',
          created_at: '2026-10-24T08:00:00.000Z',
          idempotency_key: 'registered:holder-new',
        },
        inserted: true,
      });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-1',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: {
          metrics: emptyPassValuesMetrics(),
          expiryDate: null,
        },
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    const snapshotSpy = vi
      .spyOn(passHoldersDb, 'updatePassHolderPassValuesSnapshot')
      .mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
    vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-1',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(sql, MOCK_ENV as never, TEMPLATE_ID, validPayload as never);

    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(appendSpy).toHaveBeenCalledWith(
      expect.anything(),
      HOLDER.id,
      expect.objectContaining({ type: 'registered' }),
      'registered:holder-new',
    );
    expect(snapshotSpy).toHaveBeenCalledTimes(1);
    expect(snapshotSpy).toHaveBeenCalledWith(
      expect.anything(),
      HOLDER.id,
      expect.objectContaining({ metrics: emptyPassValuesMetrics() }),
    );
  });

  it('does NOT append a second event on an idempotent re-register', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: { ...HOLDER, pass_identifier: 'already-issued' },
      created: false,
    });
    const appendSpy = vi
      .spyOn(passEventsDb, 'appendPassEvent')
      .mockResolvedValue({
        row: {
          id: 'event-existing',
          pass_holder_id: HOLDER.id,
          event_type: 'registered',
          payload: {
            metrics: emptyPassValuesMetrics(),
            expiryDate: null,
          },
          occurred_at: '2026-10-24T08:00:00.000Z',
          created_at: '2026-10-24T08:00:00.000Z',
          idempotency_key: 'registered:holder-new',
        },
        inserted: false,
      });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-existing',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: {
          metrics: emptyPassValuesMetrics(),
          expiryDate: null,
        },
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    vi.spyOn(
      passHoldersDb,
      'updatePassHolderPassValuesSnapshot',
    ).mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
    const issueSpy = vi.spyOn(passcreator, 'issuePass');

    const { sql } = makeMockSql();
    await registerService(sql, MOCK_ENV as never, TEMPLATE_ID, validPayload as never);

    // The event append is idempotent: the DB conflict path returns the
    // existing row and does NOT create a second ledger entry.
    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(issueSpy).not.toHaveBeenCalled();
  });

  it('sends the initial values with the FIRST issuance', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    const snapshot = {
      metrics: { ...emptyPassValuesMetrics(), pointsBalance: 0 },
      expiryDate: null,
    };
    vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
      row: {
        id: 'event-1',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
      inserted: true,
    });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-1',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    vi.spyOn(
      passHoldersDb,
      'updatePassHolderPassValuesSnapshot',
    ).mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-1',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(sql, MOCK_ENV as never, TEMPLATE_ID, validPayload as never);

    expect(issueSpy).toHaveBeenCalledTimes(1);
    // The 4th argument carries the SAME formatter output shape the
    // PATCH client consumes — one wire contract for create + update.
    expect(issueSpy).toHaveBeenCalledWith(
      MOCK_ENV,
      'pc-tpl-1',
      expect.objectContaining({ name: validPayload.name }),
      expect.objectContaining({
        // 2026-11-08: the balance slot carries the currency amount WITH
        // its unit, so it is a formatted string (`0元`), not a bare
        // number.
        properties: expect.objectContaining({ balance: '0元' }),
      }),
    );
  });

  // =====================================================================
  // 2026-10-27 — the membership tier NAME rides on `data.memberLevel`.
  //
  // It is read from the holder's PERSISTED frozen tier snapshot
  // (which the backend derives server-side from the template), never
  // recomputed from the template at issuance time.
  // =====================================================================
  describe('registerService — memberLevel at issuance', () => {
    /** A FREE membership card whose single tier HAS a name. */
    const FREE_MEMBERSHIP_TEMPLATE: PublicTemplateRow = {
      id: TEMPLATE_ID,
      name: '免費會員卡',
      card_type: 'membership_card',
      settings: {
        logoText: '免費會員',
        issuerName: 'Café Rewards Co.',
        membershipTiers: [
          {
            name: '免費會員',
            durationType: null,
            monthlyCost: null,
            yearlyCost: null,
          },
        ],
      },
      is_paid: false,
      currency: 'TWD',
      passcreator_template_id: 'pc-tpl-1',
    };

    /** The persisted snapshot the DB would return for the row. */
    const FREE_SNAPSHOT = {
      index: 0,
      name: '免費會員',
      durationType: null,
      paidAmount: null,
      currency: 'TWD',
    };

    function stubIssue() {
      return vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
        identifier: 'pass-1',
        downloadPage: 'https://app.passcreator.com/p/1',
        iPhoneUri: 'https://app.passcreator.com/1.pkpass',
        androidUri: 'https://passwallet.page.link/?link=1',
        barcodeValue: null,
      });
    }

    it('free membership card: sends the tier name as data.memberLevel', async () => {
      vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
        FREE_MEMBERSHIP_TEMPLATE,
      );
      vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
        row: { ...HOLDER, membership_tier_snapshot: FREE_SNAPSHOT },
        created: true,
      });
      vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
        row: {
          id: 'event-1',
          pass_holder_id: HOLDER.id,
          event_type: 'registered',
          payload: {
            metrics: emptyPassValuesMetrics(),
            expiryDate: null,
          },
          occurred_at: '2026-10-24T08:00:00.000Z',
          created_at: '2026-10-24T08:00:00.000Z',
          idempotency_key: 'registered:holder-new',
        },
        inserted: true,
      });
      vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([]);
      vi.spyOn(
        passHoldersDb,
        'updatePassHolderPassValuesSnapshot',
      ).mockResolvedValue(undefined);
      vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
      const issueSpy = stubIssue();

      const { sql } = makeMockSql();
      await registerService(sql, MOCK_ENV as never, TEMPLATE_ID, validPayload as never);

      expect(issueSpy).toHaveBeenCalledTimes(1);
      // The tier name reaches the Wallet via `data.memberLevel` — the
      // same path as `data.memberName`.
      expect(issueSpy).toHaveBeenCalledWith(
        MOCK_ENV,
        'pc-tpl-1',
        expect.objectContaining({ memberLevel: '免費會員' }),
        expect.anything(),
      );
    });

    it('non-membership card: does NOT send data.memberLevel', async () => {
      vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
        TEMPLATE_ROW,
      );
      vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
        row: HOLDER,
        created: true,
      });
      vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
        row: {
          id: 'event-1',
          pass_holder_id: HOLDER.id,
          event_type: 'registered',
          payload: {
            metrics: emptyPassValuesMetrics(),
            expiryDate: null,
          },
          occurred_at: '2026-10-24T08:00:00.000Z',
          created_at: '2026-10-24T08:00:00.000Z',
          idempotency_key: 'registered:holder-new',
        },
        inserted: true,
      });
      vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([]);
      vi.spyOn(
        passHoldersDb,
        'updatePassHolderPassValuesSnapshot',
      ).mockResolvedValue(undefined);
      vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
      const issueSpy = stubIssue();

      const { sql } = makeMockSql();
      await registerService(sql, MOCK_ENV as never, TEMPLATE_ID, validPayload as never);

      expect(issueSpy).toHaveBeenCalledTimes(1);
      const holderArg = issueSpy.mock.calls[0]?.[2] as Record<string, unknown>;
      expect(holderArg).not.toHaveProperty('memberLevel');
    });
  });

  it('uses the gift card purchased points as the opening balance', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      GIFT_TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: { ...HOLDER, purchased_points: 500 },
      created: true,
    });
    const snapshot = {
      metrics: { ...emptyPassValuesMetrics(), giftPoints: 500 },
      expiryDate: null,
    };
    vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
      row: {
        id: 'event-gift',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
      inserted: true,
    });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-gift',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    const snapshotSpy = vi
      .spyOn(passHoldersDb, 'updatePassHolderPassValuesSnapshot')
      .mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-gift',
      downloadPage: 'https://app.passcreator.com/p/gift',
      iPhoneUri: 'https://app.passcreator.com/gift.pkpass',
      androidUri: 'https://passwallet.page.link/?link=gift',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(sql, MOCK_ENV as never, TEMPLATE_ID, giftPayload as never);

    expect(snapshotSpy).toHaveBeenCalledWith(
      expect.anything(),
      HOLDER.id,
      expect.objectContaining({
        metrics: expect.objectContaining({ giftPoints: 500 }),
      }),
    );
    expect(issueSpy).toHaveBeenCalledWith(
      MOCK_ENV,
      'pc-tpl-gift',
      expect.anything(),
      expect.objectContaining({
        properties: expect.objectContaining({ giftPoints: 500 }),
      }),
    );
    // A gift card's points are NOT a currency balance — the payload
    // must not carry a `balance` slot.
    const call = issueSpy.mock.calls[0];
    const values = call?.[3] as { properties: Record<string, unknown> };
    expect(values.properties).not.toHaveProperty('balance');
  });

  it('keeps the ledger + snapshot when the FIRST issuance fails', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    const snapshot = {
      metrics: emptyPassValuesMetrics(),
      expiryDate: null,
    };
    vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
      row: {
        id: 'event-1',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
      inserted: true,
    });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-1',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-24T08:00:00.000Z',
        created_at: '2026-10-24T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    const snapshotSpy = vi
      .spyOn(passHoldersDb, 'updatePassHolderPassValuesSnapshot')
      .mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
    vi.spyOn(passcreator, 'issuePass').mockRejectedValue(
      new Error('Passcreator unavailable'),
    );

    const { sql } = makeMockSql();
    const result = await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    // The registration still succeeds (200 + issuanceError), and the
    // durable ledger state is intact for a later retry.
    expect(result.ok).toBe(true);
    expect(result.issuance?.issuanceError).toBe('passHolder.errors.upstreamFailed');
    expect(snapshotSpy).toHaveBeenCalledTimes(1);
  });
});

/**
 * Discount card registration (2026-10-27).
 *
 * The discount card's four Wallet face slots were ALWAYS blank: the
 * tier-derived slots (`memberLevel` / `discountTierBracket` /
 * `pointsToNextTierDiscount`) were not in the formatter's metric map
 * at all, and `accumulatedSpendDiscount` was sent as a bare number
 * that no unit-bearing slot could display.
 *
 * This suite pins the fix end-to-end:
 *   - the tier is resolved from the template's ladder + the holder's
 *     accumulated spend (server-derived — never from the request),
 *   - it is written to the holder's row,
 *   - and the four slots reach Passcreator as "number + unit" strings.
 */
describe('registerService — discount card tier + Wallet slots', () => {
  /**
   * A discount template whose ladder has a free base tier and a
   * premium tier at 35. Mirrors the shape of the production
   * templates.
   *
   * A card has exactly TWO face slots (Step 3 left / right), so the
   * four discount slots are covered across two bindings.
   */
  const DISCOUNT_TEMPLATE_ROW: PublicTemplateRow = {
    id: TEMPLATE_ID,
    name: 'Discount Card',
    card_type: 'discount_card',
    settings: {
      logoText: 'Discount',
      issuerName: 'Discount Co.',
      currency: 'TWD',
      language: 'zh-TW',
      leftField: 'memberLevel',
      rightField: 'pointsToNextTierDiscount',
      discountTiers: [
        { name: '基本', thresholdSpend: 0, discountPercent: 1 },
        { name: '進階', thresholdSpend: 35, discountPercent: 5 },
      ],
    },
    passcreator_template_id: 'pc-tpl-discount',
  };

  /** The same card with the other two discount slots bound. */
  const DISCOUNT_AMOUNT_TEMPLATE_ROW: PublicTemplateRow = {
    ...DISCOUNT_TEMPLATE_ROW,
    settings: {
      ...DISCOUNT_TEMPLATE_ROW.settings,
      leftField: 'discountTierBracket',
      rightField: 'accumulatedSpendDiscount',
    },
  };

  /** Wire up the ledger so the registration reaches the issuance. */
  function stubLedger(spendAccumulated = 0) {
    const snapshot = {
      metrics: { ...emptyPassValuesMetrics(), spendAccumulated },
      expiryDate: null,
    };
    vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
      row: {
        id: 'event-discount',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-27T08:00:00.000Z',
        created_at: '2026-10-27T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
      inserted: true,
    });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-discount',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-27T08:00:00.000Z',
        created_at: '2026-10-27T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    vi.spyOn(
      passHoldersDb,
      'updatePassHolderPassValuesSnapshot',
    ).mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
  }

  it('resolves the tier, writes it to the row, and sends the four slots as "number + unit" strings', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      DISCOUNT_TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(0);

    const tierSpy = vi.spyOn(passHoldersDb, 'updatePassHolderCurrentTier');
    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-discount',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    // The tier is resolved from the TEMPLATE's ladder + the holder's
    // spend — never from the request payload.
    expect(tierSpy).toHaveBeenCalledWith(
      expect.anything(),
      HOLDER.id,
      expect.objectContaining({ name: '基本', percent: 1 }),
    );

    // The bound slots reach Passcreator as display strings.
    // (A card has exactly TWO face slots — `memberLevel` on the left
    // and `pointsToNextTierDiscount` on the right — so the other two
    // discount slots are covered by the test below.)
    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    expect(values.properties.memberLevel).toBe('基本');
    // A holder who has spent nothing is 35 short of the next tier.
    expect(values.properties.pointsToNextTierDiscount).toBe('35元');
    // The unbound slot is NOT sent.
    expect(values.properties).not.toHaveProperty('accumulatedSpendDiscount');
    expect(values.properties).not.toHaveProperty('discountTierBracket');
  });

  it('sends the tier bracket and the accumulated spend as display strings too', async () => {
    // A card has only two face slots, so the other two discount slots
    // are covered by a second binding.
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      DISCOUNT_AMOUNT_TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(2);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-discount',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    // The tier's discount percentage, and the holder's accumulated
    // spend — both as "number + unit" strings.
    expect(values.properties.discountTierBracket).toBe('1%');
    expect(values.properties.accumulatedSpendDiscount).toBe('2元');
  });

  it('shrinks the "amount to next tier" as the holder accumulates spend', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      DISCOUNT_TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(2);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-discount',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    // 35 - 2 = 33 left to reach the next tier.
    expect(values.properties.pointsToNextTierDiscount).toBe('33元');
  });

  it('uses the NT$ prefix for an ENGLISH discount card', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue({
      ...DISCOUNT_TEMPLATE_ROW,
      settings: {
        ...DISCOUNT_TEMPLATE_ROW.settings,
        language: 'en',
      },
    });
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(0);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-discount',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    expect(values.properties.pointsToNextTierDiscount).toBe('NT$ 35');
  });

  it('does NOT write tier slots for a NON-discount card', async () => {
    // The discount branch is gated on the card type — a stamp card
    // must be unaffected.
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(0);

    const tierSpy = vi.spyOn(passHoldersDb, 'updatePassHolderCurrentTier');
    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-1',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    // The tier columns are CLEARED (not left stale) and no discount
    // slot is sent.
    expect(tierSpy).toHaveBeenCalledWith(expect.anything(), HOLDER.id, null);
    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    expect(values.properties).not.toHaveProperty('memberLevel');
    expect(values.properties).not.toHaveProperty('discountTierBracket');
    expect(values.properties).not.toHaveProperty('pointsToNextTierDiscount');
    expect(values.properties).not.toHaveProperty('accumulatedSpendDiscount');
  });
});

/**
 * Multipass card registration (2026-11-07).
 *
 * The multipass card's three Wallet face slots were ALWAYS blank:
 * none of them was in the formatter's metric map, so a tenant who
 * bound them in Step 3 got an empty slot on the issued pass.
 *
 * The values are DERIVED from the template's tier ladder plus the
 * holder's stamp count — never from the request payload — and they
 * reach Passcreator as "number + unit" strings.
 *
 * This suite pins the end-to-end behaviour:
 *   - the ladder comes from the TEMPLATE's settings,
 *   - the gap to the next tier shrinks as stamps accumulate,
 *   - the unit follows the TEMPLATE's language.
 */
describe('registerService — multipass card Wallet slots', () => {
  /**
   * A multipass template whose ladder has a free welcome tier and a
   * VIP tier at 5 stamps.
   *
   * A card has exactly TWO face slots (Step 3 left / right), so the
   * three multipass slots are covered across two bindings.
   */
  const MULTIPASS_TEMPLATE_ROW: PublicTemplateRow = {
    id: TEMPLATE_ID,
    name: 'Multipass Card',
    card_type: 'multipass',
    settings: {
      logoText: 'Multipass',
      issuerName: 'Multipass Co.',
      currency: 'TWD',
      language: 'zh-TW',
      leftField: 'multipassCompleted',
      rightField: 'multipassPointsToNextTier',
      multipassTiers: [
        { name: '新戶禮', stampsNeeded: 0, rewardType: 'amount_off', rewardValue: 10 },
        { name: 'VIP', stampsNeeded: 5, rewardType: 'percent_off', rewardValue: 15 },
      ],
    },
    passcreator_template_id: 'pc-tpl-multipass',
  };

  /** The same card with the Reward slot bound instead. */
  const MULTIPASS_REWARD_TEMPLATE_ROW: PublicTemplateRow = {
    ...MULTIPASS_TEMPLATE_ROW,
    settings: {
      ...MULTIPASS_TEMPLATE_ROW.settings,
      leftField: 'multipassRewardContent',
      rightField: 'multipassCompleted',
    },
  };

  /** Wire up the ledger so the registration reaches the issuance. */
  function stubLedger(stampCount = 0) {
    const snapshot = {
      metrics: { ...emptyPassValuesMetrics(), stampCount },
      expiryDate: null,
    };
    vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
      row: {
        id: 'event-multipass',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-11-07T08:00:00.000Z',
        created_at: '2026-11-07T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
      inserted: true,
    });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-multipass',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-11-07T08:00:00.000Z',
        created_at: '2026-11-07T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    vi.spyOn(
      passHoldersDb,
      'updatePassHolderPassValuesSnapshot',
    ).mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
  }

  it('sends the three slots as "number + unit" strings on the FIRST issuance', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      MULTIPASS_TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(0);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-multipass',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    // A freshly issued holder has no stamps.
    expect(values.properties.multipassCompleted).toBe('0次');
    // The VIP tier needs 5 stamps — the holder is 5 short.
    expect(values.properties.multipassPointsToNextTier).toBe('5次集滿');
    // The Reward slot describes the FIRST tier.
    expect(values.properties).not.toHaveProperty('multipassRewardContent');
  });

  it('sends the first tier\'s reward as the Reward slot', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      MULTIPASS_REWARD_TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(0);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-multipass',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    expect(values.properties.multipassRewardContent).toBe('10元折扣');
    expect(values.properties.multipassCompleted).toBe('0次');
  });

  it('shrinks the "To Next Tier" gap as the holder accumulates stamps', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(
      MULTIPASS_TEMPLATE_ROW,
    );
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(2);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-multipass',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    expect(values.properties.multipassCompleted).toBe('2次');
    expect(values.properties.multipassPointsToNextTier).toBe('3次集滿');
  });

  it('uses the English units for an ENGLISH multipass card', async () => {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue({
      ...MULTIPASS_TEMPLATE_ROW,
      settings: {
        ...MULTIPASS_TEMPLATE_ROW.settings,
        language: 'en',
      },
    });
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(0);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-multipass',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    expect(values.properties.multipassCompleted).toBe('0x');
    expect(values.properties.multipassPointsToNextTier).toBe('5x to complete');
  });

  it('does NOT send the multipass slots when the template has no tier ladder', async () => {
    // A wrong number on a live Wallet card is worse than an unset
    // slot — an unresolvable ladder must leave the slots empty.
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue({
      ...MULTIPASS_TEMPLATE_ROW,
      settings: {
        ...MULTIPASS_TEMPLATE_ROW.settings,
        multipassTiers: [],
      },
    });
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(3);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-multipass',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    expect(values.properties).not.toHaveProperty('multipassCompleted');
    expect(values.properties).not.toHaveProperty('multipassPointsToNextTier');
    expect(values.properties).not.toHaveProperty('multipassRewardContent');
  });
});

/** First issuance formats counters using the template language. */
describe('registerService — visit counter unit display', () => {
  const VISIT_TEMPLATE_ROW: PublicTemplateRow = {
    id: TEMPLATE_ID,
    name: 'Stamp Card',
    card_type: 'stamp_card',
    settings: {
      logoText: 'Stamp',
      issuerName: 'Stamp Co.',
      currency: 'TWD',
      language: 'zh-TW',
      leftField: 'visitCount',
    },
    passcreator_template_id: 'pc-tpl-stamp',
  };

  function stubLedger(visitCount = 0) {
    const snapshot = {
      metrics: { ...emptyPassValuesMetrics(), visitCount },
      expiryDate: null,
    };
    vi.spyOn(passEventsDb, 'appendPassEvent').mockResolvedValue({
      row: {
        id: 'event-visit',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-27T08:00:00.000Z',
        created_at: '2026-10-27T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
      inserted: true,
    });
    vi.spyOn(passEventsDb, 'listCompletePassEvents').mockResolvedValue([
      {
        id: 'event-visit',
        pass_holder_id: HOLDER.id,
        event_type: 'registered',
        payload: snapshot,
        occurred_at: '2026-10-27T08:00:00.000Z',
        created_at: '2026-10-27T08:00:00.000Z',
        idempotency_key: 'registered:holder-new',
      },
    ]);
    vi.spyOn(
      passHoldersDb,
      'updatePassHolderPassValuesSnapshot',
    ).mockResolvedValue(undefined);
    vi.spyOn(passHoldersDb, 'updatePassHolderIssuance').mockResolvedValue(HOLDER);
  }

  async function registerAndReadValues(
    templateRow: PublicTemplateRow,
    visitCount = 0,
  ): Promise<Record<string, unknown>> {
    vi.spyOn(templatesDb, 'findPublicTemplateById').mockResolvedValue(templateRow);
    vi.spyOn(passHoldersDb, 'upsertPassHolder').mockResolvedValue({
      row: HOLDER,
      created: true,
    });
    stubLedger(visitCount);

    const issueSpy = vi.spyOn(passcreator, 'issuePass').mockResolvedValue({
      identifier: 'pass-visit',
      downloadPage: 'https://app.passcreator.com/p/1',
      iPhoneUri: 'https://app.passcreator.com/1.pkpass',
      androidUri: 'https://passwallet.page.link/?link=1',
      barcodeValue: null,
    });

    const { sql } = makeMockSql();
    await registerService(
      sql,
      MOCK_ENV as never,
      TEMPLATE_ID,
      validPayload as never,
    );

    const values = issueSpy.mock.calls[0]?.[3] as {
      properties: Record<string, unknown>;
    };
    return values.properties;
  }

  it('upgrades legacy stamp definitions before initial issuance', async () => {
    const stampTemplate = {
      ...VISIT_TEMPLATE_ROW,
      settings: { ...VISIT_TEMPLATE_ROW.settings, stampGridRows: 2, leftField: 'totalStamps', rightField: 'availableRewards' },
    };
    vi.spyOn(cardsTemplatesDb, 'findTemplateById').mockResolvedValue(stampTemplate as never);
    const compatibility = vi.spyOn(templateSync, 'ensureStampTemplateTextCompatibility').mockResolvedValue(undefined);
    const properties = await registerAndReadValues(stampTemplate);
    expect(properties).toMatchObject({ totalStamps: '0/10', availableRewards: '0個' });
    expect(compatibility).toHaveBeenCalledOnce();
    expect(compatibility.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(passcreator.issuePass).mock.invocationCallOrder[0]!);
  });

  it('sends the visit counter as a "number + unit" string (zh-TW)', async () => {
    const properties = await registerAndReadValues(VISIT_TEMPLATE_ROW, 0);
    expect(properties.visitCount).toBe('0 次');
  });

  it('sends the visit counter in the TEMPLATE language (en)', async () => {
    const properties = await registerAndReadValues(
      {
        ...VISIT_TEMPLATE_ROW,
        settings: { ...VISIT_TEMPLATE_ROW.settings, language: 'en' },
      },
      0,
    );
    expect(properties.visitCount).toBe('0 times');
  });

  it('sends a non-zero counter with the same unit', async () => {
    const properties = await registerAndReadValues(VISIT_TEMPLATE_ROW, 5);
    expect(properties.visitCount).toBe('5 次');
  });

  it('does NOT send the visit counter when the template does not bind it', async () => {
    const properties = await registerAndReadValues(
      {
        ...VISIT_TEMPLATE_ROW,
        settings: { ...VISIT_TEMPLATE_ROW.settings, leftField: 'phone' },
      },
      5,
    );
    expect(properties).not.toHaveProperty('visitCount');
  });

  it('sends the registration profile fields the template binds', async () => {
    const properties = await registerAndReadValues({
      ...VISIT_TEMPLATE_ROW,
      settings: {
        ...VISIT_TEMPLATE_ROW.settings,
        leftField: 'memberName',
        rightField: 'phone',
      },
    });
    expect(properties).toMatchObject({
      memberName: '王小明',
      phone: '+886912345678',
    });
  });

  it('sends the coupon discount from the template settings', async () => {
    const properties = await registerAndReadValues({
      ...VISIT_TEMPLATE_ROW,
      card_type: 'coupon_card',
      settings: {
        ...VISIT_TEMPLATE_ROW.settings,
        leftField: 'couponDiscount',
        couponDiscountType: 'amount_off',
        couponDiscountAmount: 50,
      },
    });
    expect(properties.couponDiscount).toBe('50元折扣');
  });
});
