import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/shared/db/client';
import { emptyPassValuesMetrics, type PassEvent } from '@saome/shared/schemas/passValues';
import { applyPassEvent, replayPassRuntimeState } from '../services/passValueService';
import * as events from '../db/passEvents';
import * as holders from '../db/passHolders';

vi.mock('../db/passEvents', () => ({
  appendPassEvent: vi.fn(), listPassEvents: vi.fn(), listCompletePassEvents: vi.fn(),
  listUnfoldedPassEvents: vi.fn(), markPassEventsFolded: vi.fn(),
  resetPassEventFoldFlags: vi.fn(), findPassHolderOpeningEventId: vi.fn(),
}));
vi.mock('../db/passHolders', () => ({
  lockPassHolderRuntimeValues: vi.fn(), hasPassEventOrderingInversion: vi.fn(),
  updatePassHolderPassValuesSnapshot: vi.fn(),
}));

const snapshot = () => ({ metrics: { ...emptyPassValuesMetrics(), giftPoints: 500 }, expiryDate: null });
const delta: PassEvent = { type: 'metric_delta', at: '2026-12-08T00:00:00.000Z', payload: { metric: 'giftPoints', delta: -100 } };
const row = (event: PassEvent, id = 'delta') => ({ id, pass_holder_id: 'holder', event_type: event.type, payload: event.payload, occurred_at: event.at, created_at: event.at, idempotency_key: id, folded_at: null });
const opening: PassEvent = { type: 'registered', at: '2026-12-01T00:00:00.000Z', payload: snapshot() };
const tx = {} as Sql;
const sql = { begin: vi.fn(async (fn: (tx: Sql) => Promise<unknown>) => fn(tx)) } as unknown as Sql;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(sql.begin).mockImplementation((async (fn: (tx: Sql) => Promise<unknown>) => fn(tx)) as never);
  vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({ pass_values_snapshot: snapshot(), pass_values_snapshot_updated_at: new Date() });
  vi.mocked(holders.hasPassEventOrderingInversion).mockResolvedValue(false);
  vi.mocked(events.appendPassEvent).mockResolvedValue({ row: row(delta), inserted: true });
  vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([row(delta)]);
  vi.mocked(events.listCompletePassEvents).mockResolvedValue([row(opening, 'opening'), row(delta)]);
  vi.mocked(events.listPassEvents).mockResolvedValue([row(opening, 'opening'), row(delta)]);
  vi.mocked(events.findPassHolderOpeningEventId).mockResolvedValue('opening');
});

describe('incremental runtime values', () => {
  it('locks the holder before append and folds only the pending delta', async () => {
    const result = await applyPassEvent({ sql, passHolderId: 'holder', event: delta });
    expect(result.snapshot.metrics.giftPoints).toBe(400);
    expect(holders.lockPassHolderRuntimeValues).toHaveBeenCalledWith(tx, 'holder');
    expect(vi.mocked(holders.lockPassHolderRuntimeValues).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(events.appendPassEvent).mock.invocationCallOrder[0]!);
    expect(events.listCompletePassEvents).not.toHaveBeenCalled();
    expect(events.listPassEvents).not.toHaveBeenCalled();
    expect(events.markPassEventsFolded).toHaveBeenCalledWith(tx, 'holder', ['delta']);
  });

  it('does not reapply a duplicate already included in the cache', async () => {
    vi.mocked(events.appendPassEvent).mockResolvedValue({ row: row(delta), inserted: false });
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([]);
    const result = await applyPassEvent({ sql, passHolderId: 'holder', event: delta });
    expect(result.duplicate).toBe(true);
    expect(result.snapshot.metrics.giftPoints).toBe(500);
    expect(events.listCompletePassEvents).not.toHaveBeenCalled();
  });

  it.each([null, { metrics: {} }])('rebuilds an invalid cache from the complete archive and live ledger: %s', async (cache) => {
    vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({ pass_values_snapshot: cache, pass_values_snapshot_updated_at: new Date() });
    const result = await applyPassEvent({ sql, passHolderId: 'holder', event: delta });
    expect(result.snapshot.metrics.giftPoints).toBe(400);
    expect(events.listCompletePassEvents).toHaveBeenCalledWith(tx, 'holder');
    expect(events.resetPassEventFoldFlags).toHaveBeenCalledWith(tx, 'holder');
    expect(events.markPassEventsFolded).toHaveBeenCalledWith(tx, 'holder', ['opening', 'delta']);
  });

  it('rebuilds a cache without a freshness marker', async () => {
    vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({ pass_values_snapshot: snapshot(), pass_values_snapshot_updated_at: null });
    await applyPassEvent({ sql, passHolderId: 'holder', event: delta });
    expect(events.listCompletePassEvents).toHaveBeenCalledOnce();
  });

  it('replays a backdated delta in ledger order instead of adding to the cache', async () => {
    vi.mocked(holders.hasPassEventOrderingInversion).mockResolvedValue(true);
    vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({
      pass_values_snapshot: { ...snapshot(), metrics: { ...snapshot().metrics, giftPoints: 25 } },
      pass_values_snapshot_updated_at: new Date(),
    });
    const result = await applyPassEvent({ sql, passHolderId: 'holder', event: delta });
    expect(result.snapshot.metrics.giftPoints).toBe(400);
    expect(events.resetPassEventFoldFlags).toHaveBeenCalledWith(tx, 'holder');
    expect(events.listCompletePassEvents).toHaveBeenCalledOnce();
  });

  it('reuses the cache and opening lookup when recovering registration', async () => {
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([]);
    const result = await replayPassRuntimeState(sql, 'holder');
    expect(result.eventId).toBe('opening');
    expect(result.snapshot.metrics.giftPoints).toBe(500);
    expect(events.appendPassEvent).not.toHaveBeenCalled();
    expect(events.listCompletePassEvents).not.toHaveBeenCalled();
    expect(events.findPassHolderOpeningEventId).toHaveBeenCalledWith(tx, 'holder');
  });

  it('rejects an overflowing snapshot before updating cache or fold markers', async () => {
    const hugeDelta: PassEvent = { ...delta, payload: { metric: 'giftPoints', delta: 1e308 } };
    vi.mocked(holders.lockPassHolderRuntimeValues).mockResolvedValue({
      pass_values_snapshot: { ...snapshot(), metrics: { ...snapshot().metrics, giftPoints: 1e308 } },
      pass_values_snapshot_updated_at: new Date(),
    });
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([row(hugeDelta)]);
    await expect(applyPassEvent({ sql, passHolderId: 'holder', event: hugeDelta })).rejects.toThrow();
    expect(holders.updatePassHolderPassValuesSnapshot).not.toHaveBeenCalled();
    expect(events.markPassEventsFolded).not.toHaveBeenCalled();
  });

  it('rejects an illegal delta before updating cache or fold markers', async () => {
    const overspend: PassEvent = { ...delta, payload: { metric: 'giftPoints', delta: -600 } };
    vi.mocked(events.listUnfoldedPassEvents).mockResolvedValue([row(overspend)]);
    await expect(applyPassEvent({ sql, passHolderId: 'holder', event: overspend })).rejects.toThrow();
    expect(holders.updatePassHolderPassValuesSnapshot).not.toHaveBeenCalled();
    expect(events.markPassEventsFolded).not.toHaveBeenCalled();
  });
});
