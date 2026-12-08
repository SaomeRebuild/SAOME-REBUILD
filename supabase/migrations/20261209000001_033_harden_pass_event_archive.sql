-- Migration: 033_harden_pass_event_archive
-- Preserve canonical ledger values and archive every eligible default-only month.
-- Migration 032 is already applied and must remain unchanged.

LOCK TABLE public.pass_events, archive.pass_events IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.pass_event_identities IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE public.pass_event_identities
  ADD COLUMN occurred_at TIMESTAMPTZ,
  ADD COLUMN payload JSONB;

-- Retain the canonical tuple after the live row moves out of its partition.
UPDATE public.pass_event_identities i
   SET occurred_at = e.occurred_at, payload = e.payload
  FROM (
    SELECT * FROM public.pass_events
    UNION ALL
    SELECT * FROM archive.pass_events
  ) e
 WHERE i.event_id = e.id;

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (
      SELECT * FROM public.pass_events
      UNION ALL
      SELECT * FROM archive.pass_events
    ) e
    LEFT JOIN public.pass_event_identities i ON i.event_id = e.id
    WHERE i.event_id IS NULL
       OR ROW(i.pass_holder_id, i.event_type, i.idempotency_key, i.created_at,
              i.occurred_at, i.payload)
          IS DISTINCT FROM
          ROW(e.pass_holder_id, e.event_type, e.idempotency_key, e.created_at,
              e.occurred_at, e.payload)
  ) OR EXISTS (
    SELECT id FROM (
      SELECT id FROM public.pass_events
      UNION ALL
      SELECT id FROM archive.pass_events
    ) e GROUP BY id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Pass event registry does not match the ledger; repair explicitly';
  END IF;
END
$preflight$;

-- NOT NULL also rejects orphan registry rows instead of inventing ledger values.
ALTER TABLE public.pass_event_identities
  ALTER COLUMN occurred_at SET NOT NULL,
  ALTER COLUMN payload SET NOT NULL;

CREATE OR REPLACE FUNCTION public.register_pass_event_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  INSERT INTO public.pass_event_identities (
    event_id, pass_holder_id, idempotency_key, event_type, created_at,
    occurred_at, payload
  ) VALUES (
    NEW.id, NEW.pass_holder_id, NEW.idempotency_key, NEW.event_type,
    NEW.created_at, NEW.occurred_at, NEW.payload
  );
  RETURN NEW;
END
$function$;

CREATE FUNCTION public.enforce_pass_event_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  -- folded_at is a replay marker, not part of the immutable ledger tuple.
  IF (to_jsonb(NEW) - 'folded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'folded_at') THEN
    RAISE EXCEPTION 'Pass event ledger fields are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER pass_events_immutable_trigger
  BEFORE UPDATE ON public.pass_events
  FOR EACH ROW EXECUTE FUNCTION public.enforce_pass_event_immutability();
CREATE TRIGGER pass_events_immutable_trigger
  BEFORE UPDATE ON archive.pass_events
  FOR EACH ROW EXECUTE FUNCTION public.enforce_pass_event_immutability();
CREATE TRIGGER pass_event_identities_immutable_trigger
  BEFORE UPDATE ON public.pass_event_identities
  FOR EACH ROW EXECUTE FUNCTION public.enforce_pass_event_immutability();

CREATE FUNCTION public.validate_pass_event_archive_move()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW.folded_at IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.pass_event_identities i
     WHERE i.event_id = NEW.id
       AND ROW(i.pass_holder_id, i.event_type, i.idempotency_key, i.created_at,
               i.occurred_at, i.payload)
           IS NOT DISTINCT FROM
           ROW(NEW.pass_holder_id, NEW.event_type, NEW.idempotency_key, NEW.created_at,
               NEW.occurred_at, NEW.payload)
  ) OR EXISTS (SELECT 1 FROM public.pass_events e WHERE e.id = NEW.id) THEN
    RAISE EXCEPTION 'Archive insertion must move a registered folded event out of live storage'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER pass_events_archive_move_trigger
  BEFORE INSERT ON archive.pass_events
  FOR EACH ROW EXECUTE FUNCTION public.validate_pass_event_archive_move();

CREATE OR REPLACE FUNCTION public.archive_pass_event_partitions(p_cutoff TIMESTAMPTZ)
RETURNS TABLE(partition_name TEXT, event_count BIGINT)
LANGUAGE plpgsql
SET timezone = 'UTC'
SET search_path = pg_catalog, public
AS $function$
DECLARE
  part RECORD;
  month_start TIMESTAMPTZ;
  month_end TIMESTAMPTZ;
  rows_in_partition BIGINT;
  archive_name TEXT;
BEGIN
  IF p_cutoff IS NULL OR NOT isfinite(p_cutoff) THEN
    RAISE EXCEPTION 'Archive cutoff must be finite' USING ERRCODE = '22023';
  END IF;
  -- Snapshot transactions retain their ledger locks through snapshot/fold commit.
  -- Lock both trees before checking fold state, including direct child writes.
  LOCK TABLE public.pass_events, archive.pass_events IN ACCESS EXCLUSIVE MODE;
  FOR part IN
    SELECT c.relname AS name
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'public.pass_events'::regclass
       AND c.relname ~ '^pass_events_p[0-9]{4}_[0-9]{2}$'
     ORDER BY c.relname
  LOOP
    month_start := to_date(substring(part.name FROM 'p([0-9]{4}_[0-9]{2})$'), 'YYYY_MM') AT TIME ZONE 'UTC';
    month_end := month_start + interval '1 month';
    IF month_end > p_cutoff THEN CONTINUE; END IF;
    EXECUTE format('SELECT count(*) FROM public.%I', part.name) INTO rows_in_partition;
    IF rows_in_partition = 0 THEN CONTINUE; END IF;
    IF EXISTS (SELECT 1 FROM public.pass_events e
                WHERE e.tableoid = format('public.%I', part.name)::regclass
                  AND e.folded_at IS NULL) THEN CONTINUE; END IF;

    EXECUTE format('ALTER TABLE public.pass_events DETACH PARTITION public.%I', part.name);
    EXECUTE format('ALTER TABLE public.%I SET SCHEMA archive', part.name);
    EXECUTE format('DROP TRIGGER IF EXISTS pass_events_identity_trigger ON archive.%I', part.name);
    EXECUTE format('DROP TRIGGER IF EXISTS pass_events_immutable_trigger ON archive.%I', part.name);
    EXECUTE format(
      'ALTER TABLE archive.pass_events ATTACH PARTITION archive.%I FOR VALUES FROM (%L) TO (%L)',
      part.name, month_start, month_end
    );
    INSERT INTO public.archive_pass_event_partitions(partition_name, event_count)
      VALUES (part.name, rows_in_partition)
      ON CONFLICT ON CONSTRAINT archive_pass_event_partitions_pkey DO UPDATE
        SET detached_at = now(), event_count = EXCLUDED.event_count;
    partition_name := part.name;
    event_count := rows_in_partition;
    RETURN NEXT;
  END LOOP;

  -- Enumerate actual default rows rather than only previously detached months.
  FOR month_start IN
    SELECT DISTINCT date_trunc('month', e.occurred_at)
      FROM public.pass_events_default e
     WHERE e.folded_at IS NOT NULL
       AND date_trunc('month', e.occurred_at) + interval '1 month' <= p_cutoff
     ORDER BY 1
  LOOP
    month_end := month_start + interval '1 month';
    archive_name := format('pass_events_p%s_%s', to_char(month_start, 'YYYY'), to_char(month_start, 'MM'));
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS archive.%I PARTITION OF archive.pass_events FOR VALUES FROM (%L) TO (%L)',
      archive_name, month_start, month_end
    );
    EXECUTE format('ALTER TABLE archive.%I ENABLE ROW LEVEL SECURITY', archive_name);
    -- A data-modifying CTE uses one snapshot. Issue DELETE then INSERT separately
    -- so the archive guard can observe that the live row is absent.
    CREATE TEMP TABLE IF NOT EXISTS pass_event_archive_move_033
      (LIKE archive.pass_events INCLUDING DEFAULTS) ON COMMIT DROP;
    TRUNCATE pg_temp.pass_event_archive_move_033;
    WITH moved AS (
      DELETE FROM public.pass_events_default
       WHERE occurred_at >= month_start AND occurred_at < month_end
         AND folded_at IS NOT NULL
       RETURNING *
    ) INSERT INTO pg_temp.pass_event_archive_move_033 SELECT * FROM moved;
    INSERT INTO archive.pass_events SELECT * FROM pg_temp.pass_event_archive_move_033;
    GET DIAGNOSTICS rows_in_partition = ROW_COUNT;
    INSERT INTO public.archive_pass_event_partitions AS audit(partition_name, event_count)
      VALUES (archive_name, rows_in_partition)
      ON CONFLICT ON CONSTRAINT archive_pass_event_partitions_pkey DO UPDATE
        SET event_count = audit.event_count + EXCLUDED.event_count;
    partition_name := archive_name;
    event_count := rows_in_partition;
    RETURN NEXT;
  END LOOP;
END
$function$;

REVOKE ALL ON FUNCTION public.enforce_pass_event_immutability() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validate_pass_event_archive_move() FROM PUBLIC;
