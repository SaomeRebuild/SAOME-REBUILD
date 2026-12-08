import { describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/shared/db/client';
import { archivePassEvents } from '../services/passEventArchiveService';
import {
  passEventRetentionCutoff,
  passEventArchivePartitionName,
} from '../../../../../../packages/shared/constants/passEventRetention';

vi.mock('../db/passEventArchive', () => ({
  detachExpiredPassEventPartitions: vi.fn(),
}));
import { detachExpiredPassEventPartitions } from '../db/passEventArchive';

 describe('pass event monthly archival', () => {
  it('uses complete UTC months without month-end rollover', () => {
    expect(passEventRetentionCutoff(new Date('2026-03-31T23:59:00Z'), 1).toISOString())
      .toBe('2026-02-01T00:00:00.000Z');
    expect(passEventRetentionCutoff(new Date('2026-12-08T00:00:00Z')).toISOString())
      .toBe('2024-12-01T00:00:00.000Z');
    expect(passEventArchivePartitionName(new Date('2024-02-20Z')))
      .toBe('pass_events_p2024_02');
  });

  it('rejects invalid policy inputs before touching the database', async () => {
    expect(() => passEventRetentionCutoff(new Date('invalid'))).toThrow();
    expect(() => passEventRetentionCutoff(new Date(), -1)).toThrow();
    expect(() => passEventRetentionCutoff(new Date(), 0.5)).toThrow();
    await expect(archivePassEvents({} as Sql, new Date('invalid'))).rejects.toThrow();
    expect(detachExpiredPassEventPartitions).not.toHaveBeenCalled();
  });

  it('delegates atomic detach to the DB layer with the policy cutoff', async () => {
    const sql = {} as Sql;
    const result = [{ partition_name: 'pass_events_p2024_11', event_count: 12 }];
    vi.mocked(detachExpiredPassEventPartitions).mockResolvedValueOnce(result);
    await expect(archivePassEvents(sql, new Date('2026-12-08T12:00:00Z')))
      .resolves.toEqual({ partitions: ['pass_events_p2024_11'], archived: 12 });
    expect(detachExpiredPassEventPartitions).toHaveBeenCalledWith(sql, new Date('2024-12-01Z'));
  });

  it('returns an empty result when no complete folded month is eligible', async () => {
    vi.mocked(detachExpiredPassEventPartitions).mockResolvedValueOnce([]);
    await expect(archivePassEvents({} as Sql)).resolves.toEqual({ partitions: [], archived: 0 });
  });
});
