import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/shared/db/client';
import { emptyPassValuesMetrics, type PassEvent } from '@saome/shared/schemas/passValues';
import { applyPassEvent, syncValuesToPasscreator } from '../services/passValueService';
import { ensureRegistrationRuntimeState } from '../services/passRegistrationService';
import * as events from '../db/passEvents';
import * as holders from '../db/passHolders';
import { updatePassValues } from '@/shared/lib/passcreator';
import { formatPassValues } from '@saome/shared/logic/passFieldFormatter';
import { buildAdditionalProperties } from '../services/passTemplateMapping';

vi.mock('../db/passEvents', () => ({
  appendPassEvent: vi.fn(), listPassEvents: vi.fn(), listCompletePassEvents: vi.fn(),
  listUnfoldedPassEvents: vi.fn(), markPassEventsFolded: vi.fn(),
  resetPassEventFoldFlags: vi.fn(), findPassHolderOpeningEventId: vi.fn(),
}));
vi.mock('../db/passHolders', () => ({
  lockPassHolderRuntimeValues: vi.fn(), hasPassEventOrderingInversion: vi.fn(),
  updatePassHolderPassValuesSnapshot: vi.fn(), updatePassHolderCurrentTier: vi.fn(),
  findPassHolderRuntimeTemplate: vi.fn(),
}));
vi.mock('@/shared/lib/passcreator', () => ({ updatePassValues: vi.fn() }));

const at = '2026-12-09T00:00:00.000Z';
const snapshot = (stamps = 12, redeemed = 0) => ({
  metrics: { ...emptyPassValuesMetrics(), stampCount: stamps, stampRewardsRedeemed: redeemed }, expiryDate: null,
});
const event = (delta = 1): PassEvent => ({ type: 'metric_delta', at, payload: { metric: 'stampRewardsRedeemed', delta } });
const row = (value: PassEvent) => ({ id: 'event', pass_holder_id: 'holder', event_type: value.type, payload: value.payload, occurred_at: at, created_at: at, idempotency_key: 'redeem', folded_at: null });
const tx = {} as Sql;
let committed: boolean;
const sql = { begin: vi.fn() } as unknown as Sql;
const templateRead = () => vi.mocked(holders.findPassHolderRuntimeTemplate);
const sync = { env: {} as never, passIdentifier: 'pass', cardType: 'stamp_card' as const, boundFieldKeys: ['totalStamps', 'stampsRemaining'] as const, stampGridRows: 1 };

beforeEach(() => {
  vi.resetAllMocks();
  committed = false;
  vi.mocked(sql.begin).mockImplementation((async (fn: (tx: Sql) => Promise<unknown>) => {
    const result = await fn(tx); committed = true; return result;
  }) as never);
  vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({ pass_values_snapshot: snapshot(), pass_values_snapshot_updated_at: new Date() });
  vi.mocked(holders.hasPassEventOrderingInversion).mockResolvedValue(false);
  templateRead().mockResolvedValue({ card_type: 'stamp_card', settings: { stampGridRows: 2 } } as never);
  vi.mocked(events.appendPassEvent).mockResolvedValue({ row: row(event()), inserted: true });
  vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([row(event())]);
  vi.mocked(updatePassValues).mockResolvedValue({ ok: true } as never);
});

describe('Stamp redemption transaction', () => {
  it('accepts earned rewards using the latest template inside the holder transaction', async () => {
    const result = await applyPassEvent({ sql, passHolderId: 'holder', event: event(), sync });
    expect(result.snapshot.metrics.stampRewardsRedeemed).toBe(1);
    expect(templateRead()).toHaveBeenCalledWith(tx, 'holder');
    expect(committed).toBe(true);
    expect(updatePassValues).toHaveBeenCalledWith(sync.env, 'pass', formatPassValues({ ...sync, stampGridRows: 2, snapshot: result.snapshot }));
  });

  it('rolls back an overredemption against latest capacity despite stale sync settings', async () => {
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([row(event(2))]);
    await expect(applyPassEvent({ sql, passHolderId: 'holder', event: event(2), sync })).rejects.toMatchObject({ code: 'passValue.error.invalidDelta' });
    expect(committed).toBe(false);
    expect(updatePassValues).not.toHaveBeenCalled();
  });

  it.each([null, { card_type: 'gift_card', settings: {} }, { card_type: 'stamp_card', settings: { stampGridRows: 0 } }])('rejects redemption with missing or invalid Stamp configuration: %s', async (template) => {
    templateRead().mockResolvedValue(template as never);
    await expect(applyPassEvent({ sql, passHolderId: 'holder', event: event() })).rejects.toMatchObject({ code: 'passValue.error.invalidDelta' });
    expect(committed).toBe(false);
  });

  it('skips redemption validation for a duplicate after a capacity increase', async () => {
    vi.mocked(events.appendPassEvent).mockResolvedValue({ row: row(event()), inserted: false });
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([]);
    vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({ pass_values_snapshot: snapshot(12, 2), pass_values_snapshot_updated_at: new Date() });
    const result = await applyPassEvent({ sql, passHolderId: 'holder', event: event() });
    expect(result.duplicate).toBe(true);
    expect(templateRead()).not.toHaveBeenCalled();
    expect(committed).toBe(true);
  });

  it('uses latest grid rows for ordinary event sync, independent of caller settings', async () => {
    const visit: PassEvent = { type: 'metric_delta', at, payload: { metric: 'stampCount', delta: 1 } };
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([row(visit)]);
    const result = await applyPassEvent({ sql, passHolderId: 'holder', event: visit, sync });
    expect(templateRead()).toHaveBeenCalledWith(tx, 'holder');
    expect(updatePassValues).toHaveBeenCalledWith(sync.env, 'pass', formatPassValues({ ...sync, stampGridRows: 2, snapshot: result.snapshot }));
  });

  it('allows ordinary recomputation when redeemed rewards exceed completed cycles', async () => {
    const visit: PassEvent = { type: 'metric_delta', at, payload: { metric: 'stampCount', delta: 1 } };
    vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({ pass_values_snapshot: snapshot(12, 2), pass_values_snapshot_updated_at: new Date() });
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([row(visit)]);
    expect((await applyPassEvent({ sql, passHolderId: 'holder', event: visit })).snapshot.metrics.stampCount).toBe(13);
  });
});

describe('Stamp issuance and sync formatting', () => {
  it('declares formatted Stamp properties as upstream text', () => {
    const properties = buildAdditionalProperties({
      backFields: [], links: [],
      slotKeys: { header: 'availableRewards', left: 'totalStamps', right: 'stampsRemaining' },
    });
    expect(properties.map(({ name, type }) => ({ name, type }))).toEqual([
      { name: 'availableRewards', type: 'text' },
      { name: 'totalStamps', type: 'text' },
      { name: 'stampsRemaining', type: 'text' },
    ]);
  });

  it('forwards the configured grid rows during initial issuance', async () => {
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([]);
    const result = await ensureRegistrationRuntimeState(sql, {
      passHolderId: 'holder', cardType: 'stamp_card', registeredAt: at,
      settings: { stampGridRows: 2, leftField: 'totalStamps', rightField: 'stampsRemaining' } as never,
    });
    expect(result.values).toEqual(formatPassValues({ cardType: 'stamp_card', snapshot: result.snapshot, boundFieldKeys: sync.boundFieldKeys, stampGridRows: 2 }));
    expect(result.values.properties).toHaveProperty('stampsRemaining');
  });

  it('forwards grid rows through direct snapshot sync', async () => {
    await syncValuesToPasscreator({ ...sync, stampGridRows: 2, snapshot: snapshot() });
    expect(updatePassValues).toHaveBeenCalledWith(sync.env, 'pass', formatPassValues({ ...sync, stampGridRows: 2, snapshot: snapshot() }));
  });
});
