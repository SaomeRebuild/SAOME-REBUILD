/**
 * `pass_events` table queries — pass-templates module.
 *
 * @module modules/pass-templates/db/passEvents
 * @description Pure SQL functions for the append-only Pass runtime
 * value event ledger (migration 028).
 *
 * WHY AN EVENT LEDGER
 *
 * A holder's runtime values (points balance, spend, expiry) change over
 * time. Storing only the CURRENT value loses the "why"; storing it in
 * a mutable counter column loses the atomicity (every write is a
 * read-modify-write race). An append-only ledger avoids both: writes
 * are pure inserts, and the current state is the fold of the events.
 *
 * The fold's RESULT is cached in `pass_holders.pass_values_snapshot`
 * so the hot read path stays a single-row read. The snapshot is a CACHE
 * — this module's `listPassEvents` can always rebuild it.
 *
 * JSONB SAFETY (Rule 032 § 1)
 *
 * The `payload` column holds a `PassEvent`-shaped JSONB object. It is
 * ALWAYS written through `${sql.json(...)}` (never a manual
 * `JSON.stringify(...)::jsonb` cast — the workerd runtime corrupts
 * non-ASCII through that path, Rule 027 § workerd pitfall), and it is
 * ALWAYS validated by `passEventSchema` before it reaches SQL.
 *
 * Rule references:
 *   - Rule 000 Part B.4 — DB queries live in `db/<table>.ts`, never in
 *     a route or a service.
 *   - Rule 027 § tagged template injection + § workerd `sql.json()`.
 *   - Rule 032 § 1 — validate jsonb in the application layer.
 *
 * @see apps/backend/src/modules/pass-templates/services/passValueService.ts
 * @see packages/shared/schemas/passValues.ts
 */

import type { Sql as SqlExecutor } from '@/shared/db/client';
import type { PassEvent } from '@saome/shared/schemas/passValues';

/**
 * A row in the `pass_events` ledger.
 *
 * `payload` is stored as raw JSONB and is validated against
 * `passEventSchema` at the service layer, not here — the DB layer
 * only cares about the column shape.
 */
export interface PassEventRow {
  id: string;
  pass_holder_id: string;
  event_type: string;
  payload: unknown;
  occurred_at: Date | string;
  created_at: Date | string;
  idempotency_key: string | null;
  /**
   * When the event's effect was folded into the cached snapshot.
   *
   * `NULL` means "not folded yet" — the event is part of the delta
   * the next incremental replay has to apply. Migration 032 added
   * the column; rows written before it have `NULL` until the holder's
   * ledger is folded once.
   */
  folded_at?: Date | string | null;
}

/**
 * The result of appending an event.
 *
 * `inserted` distinguishes a first write from an idempotent replay.
 * The service uses it only for observability; the authoritative state
 * is always rebuilt by replaying the ledger.
 */
export interface AppendPassEventResult {
  row: PassEventRow;
  inserted: boolean;
}

/**
 * Append one event to the ledger.
 *
 * The caller is responsible for having validated `event` against
 * `passEventSchema` (the service layer does this) — this function
 * only persists.
 *
 * IDEMPOTENCY
 *
 * The database append function returns an existing live or archived row
 * for the same holder/key. A global identity registry preserves uniqueness
 * across monthly partitions; keys omitted by callers do not de-duplicate.
 * Event payloads remain append-only, including on the retry path.
 *
 * @param sql            - postgres.js instance.
 * @param passHolderId   - The holder whose ledger this event belongs to.
 * @param event          - The validated event (its `type` + `payload`).
 * @param idempotencyKey - Optional de-duplication key, scoped per holder.
 * @returns              - The persisted row (the existing one on a
 *                         duplicate).
 */
export async function appendPassEvent(
  sql: SqlExecutor,
  passHolderId: string,
  event: PassEvent,
  idempotencyKey?: string | null,
): Promise<AppendPassEventResult> {
  const rows = await sql<(PassEventRow & { inserted: boolean })[]>`
    SELECT * FROM public.append_pass_event(
      ${passHolderId}::uuid,
      ${event.type}::text,
      ${sql.json(event.payload as Parameters<typeof sql.json>[0])}::jsonb,
      ${event.at}::timestamptz,
      ${idempotencyKey ?? null}::text
    )
  `;

  const inserted = rows[0];
  if (inserted) return { row: inserted, inserted: inserted.inserted };

  // Conflict — fetch the row that is already there.
  if (idempotencyKey) {
    const existing = await findPassEventByIdempotencyKey(
      sql,
      passHolderId,
      idempotencyKey,
    );
    if (existing) return { row: existing, inserted: false };
  }

  throw new Error(
    `[appendPassEvent] no row returned for holder ${passHolderId}`,
  );
}

/**
 * List every event for a holder, in the order the reducer expects
 * (oldest first by occurrence time).
 *
 * The secondary sort key is `created_at` then `id` so that events
 * sharing an `occurred_at` timestamp have a STABLE, total order —
 * without it, two events inside the same second could replay in
 * different orders on different reads, and the derived snapshot would
 * not be reproducible.
 */
export async function listPassEvents(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<PassEventRow[]> {
  return await sql<PassEventRow[]>`
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key
      FROM public.pass_events
     WHERE pass_holder_id = ${passHolderId}
     ORDER BY occurred_at ASC, created_at ASC, id ASC
  `;
}

/**
 * Look up a single event by its idempotency key.
 *
 * Returns `null` when the holder has no event with that key — the
 * caller uses this to decide whether an event is a duplicate.
 */
export async function listCompletePassEvents(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<PassEventRow[]> {
  return await sql<PassEventRow[]>`
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key, folded_at
      FROM public.pass_events
     WHERE pass_holder_id = ${passHolderId}
    UNION ALL
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key, folded_at
      FROM public.pass_events_archive
     WHERE pass_holder_id = ${passHolderId}
     ORDER BY occurred_at ASC, created_at ASC, id ASC
  `;
}

export async function getLatestFoldedPassEvent(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<PassEventRow | null> {
  const rows = await sql<PassEventRow[]>`
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key, folded_at
      FROM (
        SELECT id, pass_holder_id, event_type, payload,
               occurred_at, created_at, idempotency_key, folded_at
          FROM public.pass_events
         WHERE pass_holder_id = ${passHolderId}
           AND folded_at IS NOT NULL
        UNION ALL
        SELECT id, pass_holder_id, event_type, payload,
               occurred_at, created_at, idempotency_key, folded_at
          FROM public.pass_events_archive
         WHERE pass_holder_id = ${passHolderId}
           AND folded_at IS NOT NULL
      ) AS folded_events
     ORDER BY occurred_at DESC, created_at DESC, id DESC
     LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function findPassEventByIdempotencyKey(
  sql: SqlExecutor,
  passHolderId: string,
  idempotencyKey: string,
): Promise<PassEventRow | null> {
  const rows = await sql<PassEventRow[]>`
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key
      FROM public.pass_events
     WHERE pass_holder_id = ${passHolderId}
       AND idempotency_key = ${idempotencyKey}
    UNION ALL
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key
      FROM public.pass_events_archive
     WHERE pass_holder_id = ${passHolderId}
       AND idempotency_key = ${idempotencyKey}
     LIMIT 1
  `;
  return rows[0] ?? null;
}

/**
 * Find the id of a holder's opening (`registered`) event.
 *
 * The lookup is an INDEX scan, not a ledger read: migration 029's
 * partial unique index (`pass_events_one_registered_per_holder_idx`)
 * covers exactly this predicate, so it costs the same whether the
 * holder has one event or a thousand.
 *
 * The archive is consulted too: an opening event that fell out of
 * the retention window lives in the archive, and the replay path
 * still has to name it.
 *
 * @returns The opening event's id, or `null` when the holder has
 *   none (which means the ledger and the index disagree).
 */
export async function findPassHolderOpeningEventId(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<string | null> {
  const live = await sql<{ id: string }[]>`
    SELECT id
      FROM public.pass_events
     WHERE pass_holder_id = ${passHolderId}
       AND event_type = 'registered'
     LIMIT 1
  `;
  if (live[0]) return live[0].id;

  const archived = await sql<{ id: string }[]>`
    SELECT id
      FROM public.pass_events_archive
     WHERE pass_holder_id = ${passHolderId}
       AND event_type = 'registered'
     LIMIT 1
  `;
  return archived[0]?.id ?? null;
}

/**
 * List the events of a holder that are NOT yet folded into the cached
 * snapshot.
 *
 * This is the delta the incremental replay applies on top of the
 * snapshot. The partial index `pass_events_unfolded_idx` (migration
 * 032) makes the read an index scan over that subset instead of a
 * scan of the holder's whole history.
 *
 * The ordering matches `listPassEvents` — `(occurred_at, created_at,
 * id)` — so the delta is applied in the same order the full fold
 * would have used.
 */
export async function listUnfoldedPassEvents(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<PassEventRow[]> {
  return await sql<PassEventRow[]>`
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key, folded_at
      FROM public.pass_events
     WHERE pass_holder_id = ${passHolderId}
       AND folded_at IS NULL
     ORDER BY occurred_at ASC, created_at ASC, id ASC
  `;
}

/**
 * List the ARCHIVED events of a holder, in occurrence order.
 *
 * The full re-fold path unions the live ledger with the archive — an
 * event that was moved out of the live table (retention window
 * elapsed) is still part of the holder's history, so the union of the
 * two is the complete ledger. Without this read, a re-fold after an
 * archival would silently lose the archived events' contribution.
 *
 * The archive table name is a literal because Postgres cannot
 * parameterise an identifier; it must match
 * `PASS_EVENT_ARCHIVE_TABLE` in
 * `packages/shared/constants/passEventRetention.ts`.
 */
export async function listArchivedPassEvents(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<PassEventRow[]> {
  return await sql<PassEventRow[]>`
    SELECT id, pass_holder_id, event_type, payload,
           occurred_at, created_at, idempotency_key, folded_at
      FROM public.pass_events_archive
     WHERE pass_holder_id = ${passHolderId}
     ORDER BY occurred_at ASC, created_at ASC, id ASC
  `;
}

/**
 * Mark a holder's events as folded into the cached snapshot.
 *
 * The marker is what makes the next write cheap: the events listed
 * here are skipped by the incremental path, so only the NEW events
 * have to be read and applied.
 *
 * An empty id list is a no-op (the `ANY` predicate matches nothing),
 * which lets the caller skip the call entirely rather than branch.
 *
 * @param eventIds - The ids of the events that are now part of the
 *   snapshot.
 */
export async function markPassEventsFolded(
  sql: SqlExecutor,
  passHolderId: string,
  eventIds: readonly string[],
): Promise<void> {
  if (eventIds.length === 0) return;

  // `sql.array(...)` is REQUIRED here: a bare array interpolation is
  // sent as a comma-joined string, not as a Postgres array literal,
  // and the uuid cast would then reject it.
  await sql`
    UPDATE public.pass_events
       SET folded_at = now()
     WHERE pass_holder_id = ${passHolderId}
       AND id IN (SELECT unnest(${sql.array([...eventIds])})::uuid)
       AND folded_at IS NULL
  `;
  await sql`
    UPDATE public.pass_events_archive
       SET folded_at = now()
     WHERE pass_holder_id = ${passHolderId}
       AND id IN (SELECT unnest(${sql.array([...eventIds])})::uuid)
       AND folded_at IS NULL
  `;
}

/**
 * Clear the folded marker of every event of a holder.
 *
 * This is the ordering-inversion guard's write side: when a
 * back-dated event arrives (one that predates the snapshot's
 * watermark), the incremental path cannot apply it on top of the
 * snapshot, so the ledger has to be re-folded from scratch — and the
 * fold marker of the already-folded events must be cleared, because
 * their effect is about to be recomputed from the raw ledger.
 *
 * The re-fold re-marks them in the same transaction, so the marker
 * is never observably inconsistent with the snapshot.
 */
export async function resetPassEventFoldFlags(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<void> {
  await sql`
    UPDATE public.pass_events
       SET folded_at = NULL
     WHERE pass_holder_id = ${passHolderId}
       AND folded_at IS NOT NULL
  `;
  await sql`
    UPDATE public.pass_events_archive
       SET folded_at = NULL
     WHERE pass_holder_id = ${passHolderId}
       AND folded_at IS NOT NULL
  `;
}

/**
 * Count a holder's events.
 *
 * Used by the backfill dry-run to report how many holders already have
 * a ledger (and therefore must be skipped).
 */
export async function countPassEvents(
  sql: SqlExecutor,
  passHolderId: string,
): Promise<number> {
  const rows = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count
      FROM public.pass_event_identities
     WHERE pass_holder_id = ${passHolderId}
  `;
  return Number(rows[0]?.count ?? '0');
}
