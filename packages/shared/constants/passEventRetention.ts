/** Retention policy for folded monthly ledger partitions; archival preserves all events. */

/** Complete UTC months retained in the live ledger. */
export const PASS_EVENT_LIVE_RETENTION_MONTHS = 24;

/** Shared monthly partition prefix. */
export const PASS_EVENT_ARCHIVE_PARTITION_PREFIX = 'pass_events_p';

/** Must match the archive relation used by backend SQL. */
export const PASS_EVENT_ARCHIVE_TABLE = 'archive.pass_events';

/** Name the partition containing the supplied UTC month. */
export function passEventArchivePartitionName(month: Date): string {
  const year = month.getUTCFullYear();
  const monthIndex = month.getUTCMonth() + 1;
  const suffix = `${monthIndex}`.padStart(2, '0');
  return `${PASS_EVENT_ARCHIVE_PARTITION_PREFIX}${year}_${suffix}`;
}

/** Whole partitions strictly before this UTC boundary are eligible. */
export function passEventRetentionCutoff(
  now: Date,
  months: number = PASS_EVENT_LIVE_RETENTION_MONTHS,
): Date {
  if (!Number.isInteger(months) || months < 0) {
    throw new RangeError('months must be a non-negative integer');
  }
  if (Number.isNaN(now.getTime())) {
    throw new RangeError('now must be a valid Date');
  }

  const monthStart = passEventMonthStart(now);
  return new Date(
    Date.UTC(
      monthStart.getUTCFullYear(),
      monthStart.getUTCMonth() - months,
      1,
      0,
      0,
      0,
      0,
    ),
  );
}

/** First instant of the supplied month in UTC. */
export function passEventMonthStart(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0, 0),
  );
}
