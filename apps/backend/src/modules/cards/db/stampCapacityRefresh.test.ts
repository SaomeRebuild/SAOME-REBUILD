import { describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/shared/db/client';
import {
  advanceStampCapacityRefresh, listPendingStampCapacityRefreshes,
  listStampCapacityRefreshHolders, readStampCapacityRefresh, repairStaleStampCapacityRefresh,
} from './stampCapacityRefresh';

const version = '10000000-0000-4000-8000-000000000001';
const cursor = '20000000-0000-4000-8000-000000000001';

function mockSql(rows: unknown[]) {
  const calls: { query: string; params: unknown[] }[] = [];
  const tag = vi.fn((strings: TemplateStringsArray, ...params: unknown[]) => {
    calls.push({ query: strings.join('?'), params });
    return Promise.resolve(rows);
  });
  const json = vi.fn((value: unknown) => value);
  return { sql: Object.assign(tag, { json }) as unknown as Sql, calls, json };
}

describe('stamp refresh persistence', () => {
  it('pages only issued holders with a stable keyset and a bounded limit', async () => {
    const db = mockSql([]);
    await listStampCapacityRefreshHolders(db.sql, 'template', cursor, 25);
    expect(db.calls[0].query).toContain('pass_identifier IS NOT NULL');
    expect(db.calls[0].query).toContain('ORDER BY id ASC LIMIT');
    expect(db.calls[0].query).toContain('id > ?::uuid');
    expect(db.calls[0].params).toEqual(['template', cursor, cursor, 25]);
  });

  it('uses sql.json and generation comparison when advancing or clearing a job', async () => {
    const db = mockSql([{ id: 'template' }]);
    expect(await advanceStampCapacityRefresh(db.sql, 'template', version, cursor, null)).toBe(true);
    expect(db.json).toHaveBeenCalledWith({ version, cursor });
    expect(db.calls[0].query).toContain("->> 'version' = ?");
    expect(db.calls[0].query).toContain('IS NOT DISTINCT FROM ?::text');
    expect(db.calls[0].params.at(-1)).toBeNull();
    await advanceStampCapacityRefresh(db.sql, 'template', version, null, cursor);
    expect(db.json).toHaveBeenLastCalledWith(null);
  });

  it('atomically resets stale work even after completion without overwriting capacity', async () => {
    const db = mockSql([{ id: 'template' }]);
    await repairStaleStampCapacityRefresh(db.sql, 'template', version, cursor);
    const { query, params } = db.calls[0];
    expect(query).toContain('jsonb_set(settings,');
    expect(query).toContain("status = 'published' AND card_type = 'stamp_card'");
    expect(query).toContain("->> 'version') IS DISTINCT FROM");
    expect(query).toContain("->> 'cursor') IS DISTINCT FROM");
    expect(query).toContain(' OR ');
    expect(query).not.toContain('stampGridRows');
    expect(params).toContain(version);
    expect(params).toContain(cursor);
    expect(db.json).toHaveBeenCalledWith({ version: expect.any(String), cursor: null });
    expect(db.json.mock.calls[0][0].version).not.toBe(version);
  });

  it('ignores malformed persisted markers and accepts valid checkpoints', async () => {
    const invalid = mockSql([{ settings: { _stampCapacityRefresh: { version: 'invalid', cursor: null } } }]);
    expect(await readStampCapacityRefresh(invalid.sql, 'template')).toBeNull();
    const valid = mockSql([{ settings: { _stampCapacityRefresh: { version, cursor } } }]);
    expect(await readStampCapacityRefresh(valid.sql, 'template')).toEqual(expect.objectContaining({ job: { version, cursor } }));
  });

  it('fetches published stamp jobs only and excludes completed JSON null markers', async () => {
    const db = mockSql([{ id: 'template' }]);
    expect(await listPendingStampCapacityRefreshes(db.sql, 5)).toEqual(['template']);
    expect(db.calls[0].query).toContain("status = 'published' AND card_type = 'stamp_card'");
    expect(db.calls[0].query).toContain("= 'object'");
    expect(db.calls[0].params).toEqual(['_stampCapacityRefresh', 5]);
    expect(db.calls[0].query).toContain('FOR UPDATE SKIP LOCKED');
    expect(db.calls[0].query).toContain('UPDATE public.templates');
    expect(db.calls[0].query).toContain('updated_at = clock_timestamp()');
  });
});
