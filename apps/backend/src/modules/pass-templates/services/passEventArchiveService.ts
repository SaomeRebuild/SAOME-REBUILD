import type { Sql } from '@/shared/db/client';
import { passEventRetentionCutoff } from '../../../../../../packages/shared/constants/passEventRetention';
import { detachExpiredPassEventPartitions } from '../db/passEventArchive';

/** Detach complete expired months only when every event is already folded. */
export async function archivePassEvents(
  sql: Sql,
  now: Date = new Date(),
): Promise<{ partitions: string[]; archived: number }> {
  const rows = await detachExpiredPassEventPartitions(sql, passEventRetentionCutoff(now));
  return {
    partitions: rows.map(row => row.partition_name),
    archived: rows.reduce((count, row) => count + row.event_count, 0),
  };
}
