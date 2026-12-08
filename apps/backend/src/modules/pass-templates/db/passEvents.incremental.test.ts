import { describe, expect, it, vi } from 'vitest';
import type { Sql as SqlExecutor } from '@/shared/db/client';
import { appendPassEvent, countPassEvents, findPassEventByIdempotencyKey, getLatestFoldedPassEvent, listCompletePassEvents, markPassEventsFolded, resetPassEventFoldFlags } from './passEvents';

function executor(rows: unknown[]) {
  const query = vi.fn(async () => rows);
  return { sql: query as unknown as SqlExecutor, query };
}

describe('partitioned ledger writes', () => {
  it('uses the append function to preserve global idempotency across partitions', async () => {
    const { sql, query } = executor([{ id: 'event', inserted: false }]);
    sql.json = vi.fn(value => value) as never;
    const result = await appendPassEvent(sql, 'holder', {
      type: 'metric_delta', at: '2026-12-08T00:00:00Z', payload: { metric: 'giftPoints', delta: 1 },
    }, 'key');
    expect(result.inserted).toBe(false);
    const text = (query.mock.calls[0] as unknown as [TemplateStringsArray])[0].join('?');
    expect(text).toContain('public.append_pass_event(');
    expect(text).not.toContain('ON CONFLICT');
  });

  it('resets and restores fold markers in both live and archived history', async () => {
    const { sql, query } = executor([]);
    sql.array = vi.fn(value => value) as never;
    await resetPassEventFoldFlags(sql, 'holder');
    await markPassEventsFolded(sql, 'holder', ['event']);
    const statements = query.mock.calls.map(call => (call as unknown as [TemplateStringsArray])[0].join('?'));
    expect(statements.filter(text => text.includes('UPDATE public.pass_events_archive'))).toHaveLength(2);
    expect(statements.filter(text => text.includes('UPDATE public.pass_events\n'))).toHaveLength(2);
  });
});

describe('incremental ledger reads', () => {
  it('finds archived idempotency keys and counts identities after detach', async () => {
    const { sql, query } = executor([{ id: 'archived', count: '3' }]);
    expect((await findPassEventByIdempotencyKey(sql, 'holder', 'key'))?.id).toBe('archived');
    expect(await countPassEvents(sql, 'holder')).toBe(3);
    const statements = query.mock.calls.map(call => (call as unknown as [TemplateStringsArray])[0].join('?'));
    expect(statements[0]).toContain('public.pass_events_archive');
    expect(statements[1]).toContain('public.pass_event_identities');
  });

  it('looks up the last folded event across active and archived history', async () => {
    const row = { id: 'latest' };
    const { sql, query } = executor([row]);
    expect(await getLatestFoldedPassEvent(sql, 'holder')).toEqual(row);
    const text = (query.mock.calls[0] as unknown as [TemplateStringsArray])[0].join('?');
    expect(text).toContain('pass_events_archive');
    expect(text).toContain('folded_at IS NOT NULL');
    expect(text).toContain('occurred_at DESC, created_at DESC, id DESC');
  });

  it('returns no watermark before the first fold', async () => {
    expect(await getLatestFoldedPassEvent(executor([]).sql, 'holder')).toBeNull();
  });

  it('replays the complete history in stable database order', async () => {
    const { sql, query } = executor([]);
    expect(await listCompletePassEvents(sql, 'holder')).toEqual([]);
    const text = (query.mock.calls[0] as unknown as [TemplateStringsArray])[0].join('?');
    expect(text).toContain('UNION ALL');
    expect(text).toContain('pass_events_archive');
    expect(text).toContain('ORDER BY occurred_at ASC, created_at ASC, id ASC');
  });
});
