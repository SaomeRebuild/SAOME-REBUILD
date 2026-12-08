import type { Sql } from '@/shared/db/client';

export interface ArchivedPassEventPartition {
  partition_name: string;
  event_count: number;
}

/** The DB function locks and checks whole partitions before detaching them. */
export async function detachExpiredPassEventPartitions(
  sql: Sql,
  cutoff: Date,
): Promise<ArchivedPassEventPartition[]> {
  const rows = await sql<ArchivedPassEventPartition[]>`
    SELECT partition_name, event_count
      FROM public.archive_pass_event_partitions(${cutoff.toISOString()}::timestamptz)
  `;
  return rows.map(row => ({ ...row, event_count: Number(row.event_count) }));
}
