-- Migration: 032_pass_events_folded_at_and_archive
-- Purpose: partition the pass event ledger and move old folded months to archive.
-- The identity registry remains authoritative after a live partition is detached.

ALTER TABLE public.pass_holders
  ADD COLUMN IF NOT EXISTS pass_values_snapshot_updated_at TIMESTAMPTZ;

ALTER TABLE public.pass_events
  ADD COLUMN IF NOT EXISTS folded_at TIMESTAMPTZ;

-- Avoid name collisions when the legacy table is replaced.
DROP INDEX IF EXISTS public.pass_events_holder_occurred_idx;
DROP INDEX IF EXISTS public.pass_events_event_type_idx;
DROP INDEX IF EXISTS public.pass_events_unfolded_idx;
DROP INDEX IF EXISTS public.pass_events_one_registered_per_holder_idx;

-- Keep the old table available while the partitioned replacement is built.
ALTER TABLE public.pass_events RENAME TO pass_events_unpartitioned_032;
ALTER TABLE public.pass_events_unpartitioned_032
  RENAME CONSTRAINT pass_events_pkey TO pass_events_unpartitioned_032_pkey;

CREATE TABLE public.pass_events (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  pass_holder_id UUID NOT NULL REFERENCES public.pass_holders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('registered', 'metric_delta')),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  idempotency_key TEXT,
  folded_at TIMESTAMPTZ,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE TABLE public.pass_events_default PARTITION OF public.pass_events DEFAULT;
ALTER TABLE public.pass_events_default ENABLE ROW LEVEL SECURITY;

CREATE SCHEMA IF NOT EXISTS archive;

CREATE TABLE archive.pass_events (
  id UUID NOT NULL,
  pass_holder_id UUID NOT NULL REFERENCES public.pass_holders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('registered', 'metric_delta')),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  idempotency_key TEXT,
  folded_at TIMESTAMPTZ,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

-- Create historical and future monthly live partitions before copying legacy rows.
DO $migration$
DECLARE
  month_start TIMESTAMPTZ;
  month_end TIMESTAMPTZ;
  first_month TIMESTAMPTZ;
  last_month TIMESTAMPTZ;
  partition_name TEXT;
BEGIN
  PERFORM set_config('TimeZone', 'UTC', true);
  SELECT date_trunc('month', COALESCE(min(occurred_at), now()))
    INTO first_month
    FROM public.pass_events_unpartitioned_032;
  first_month := LEAST(first_month, date_trunc('month', now()) - interval '36 months');
  last_month := date_trunc('month', now()) + interval '37 months';
  month_start := first_month;

  WHILE month_start < last_month LOOP
    month_end := month_start + interval '1 month';
    partition_name := format('pass_events_p%s_%s', to_char(month_start, 'YYYY'), to_char(month_start, 'MM'));
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.pass_events FOR VALUES FROM (%L) TO (%L)',
      partition_name, month_start, month_end
    );
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', partition_name);
    month_start := month_end;
  END LOOP;
END
$migration$;

INSERT INTO public.pass_events (
  id, pass_holder_id, event_type, payload, occurred_at, created_at,
  idempotency_key, folded_at
)
SELECT id, pass_holder_id, event_type, payload, occurred_at, created_at,
       idempotency_key, folded_at
  FROM public.pass_events_unpartitioned_032;

DROP TABLE public.pass_events_unpartitioned_032;

CREATE INDEX pass_events_holder_occurred_idx
  ON public.pass_events (pass_holder_id, occurred_at, created_at);
CREATE INDEX pass_events_event_type_idx
  ON public.pass_events (event_type);
CREATE INDEX pass_events_unfolded_idx
  ON public.pass_events (pass_holder_id, occurred_at, created_at)
  WHERE folded_at IS NULL;

CREATE TABLE public.pass_event_identities (
  event_id UUID PRIMARY KEY,
  pass_holder_id UUID NOT NULL REFERENCES public.pass_holders(id) ON DELETE CASCADE,
  idempotency_key TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('registered', 'metric_delta')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX pass_event_identities_holder_key_idx
  ON public.pass_event_identities (pass_holder_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX pass_events_one_registered_per_holder_idx
  ON public.pass_event_identities (pass_holder_id)
  WHERE event_type = 'registered';

INSERT INTO public.pass_event_identities (event_id, pass_holder_id, idempotency_key, event_type, created_at)
SELECT id, pass_holder_id, idempotency_key, event_type, created_at
  FROM public.pass_events
ON CONFLICT (event_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.register_pass_event_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO public.pass_event_identities (
    event_id, pass_holder_id, idempotency_key, event_type, created_at
  ) VALUES (
    NEW.id, NEW.pass_holder_id, NEW.idempotency_key, NEW.event_type, NEW.created_at
  );
  RETURN NEW;
END
$function$;

CREATE TRIGGER pass_events_identity_trigger
  BEFORE INSERT ON public.pass_events
  FOR EACH ROW EXECUTE FUNCTION public.register_pass_event_identity();

DROP TYPE IF EXISTS public.pass_event_append_result CASCADE;
CREATE TYPE public.pass_event_append_result AS (
  id UUID,
  pass_holder_id UUID,
  event_type TEXT,
  payload JSONB,
  occurred_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  idempotency_key TEXT,
  folded_at TIMESTAMPTZ,
  inserted BOOLEAN
);

CREATE OR REPLACE FUNCTION public.append_pass_event(
  p_pass_holder_id UUID,
  p_event_type TEXT,
  p_payload JSONB,
  p_occurred_at TIMESTAMPTZ DEFAULT now(),
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.pass_event_append_result
LANGUAGE plpgsql
AS $function$
DECLARE
  result public.pass_event_append_result;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT pe.id, pe.pass_holder_id, pe.event_type, pe.payload, pe.occurred_at,
           pe.created_at, pe.idempotency_key, pe.folded_at, false
      INTO result
      FROM public.pass_events_archive AS pe
     WHERE pe.pass_holder_id = p_pass_holder_id
       AND pe.idempotency_key = p_idempotency_key
     LIMIT 1;
    IF result.id IS NULL THEN
      SELECT pe.id, pe.pass_holder_id, pe.event_type, pe.payload, pe.occurred_at,
             pe.created_at, pe.idempotency_key, pe.folded_at, false
        INTO result
        FROM public.pass_events AS pe
       WHERE pe.pass_holder_id = p_pass_holder_id
         AND pe.idempotency_key = p_idempotency_key
       LIMIT 1;
    END IF;
    IF result.id IS NOT NULL THEN RETURN result; END IF;
  END IF;

  INSERT INTO public.pass_events (
    pass_holder_id, event_type, payload, occurred_at, idempotency_key
  ) VALUES (
    p_pass_holder_id, p_event_type, p_payload, p_occurred_at, p_idempotency_key
  ) RETURNING id, pass_holder_id, event_type, payload, occurred_at,
              created_at, idempotency_key, folded_at, true
       INTO result;
  RETURN result;
EXCEPTION WHEN unique_violation THEN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT pe.id, pe.pass_holder_id, pe.event_type, pe.payload, pe.occurred_at,
           pe.created_at, pe.idempotency_key, pe.folded_at, false
      INTO result
      FROM public.pass_events_archive AS pe
     WHERE pe.pass_holder_id = p_pass_holder_id
       AND pe.idempotency_key = p_idempotency_key
     LIMIT 1;
    IF result.id IS NULL THEN
      SELECT pe.id, pe.pass_holder_id, pe.event_type, pe.payload, pe.occurred_at,
             pe.created_at, pe.idempotency_key, pe.folded_at, false
        INTO result
        FROM public.pass_events AS pe
       WHERE pe.pass_holder_id = p_pass_holder_id
         AND pe.idempotency_key = p_idempotency_key
       LIMIT 1;
    END IF;
    IF result.id IS NOT NULL THEN RETURN result; END IF;
  END IF;
  RAISE;
END
$function$;

-- A prior archive prototype may have created an empty table at this name.
-- Never replace a populated archive: preserve it for an explicit data migration.
DO $compatibility$
DECLARE
  relation_kind "char";
  has_rows BOOLEAN;
BEGIN
  SELECT relkind INTO relation_kind FROM pg_class
   WHERE oid = to_regclass('public.pass_events_archive');
  IF relation_kind IN ('r', 'p') THEN
    SELECT EXISTS (SELECT 1 FROM public.pass_events_archive) INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'Existing public.pass_events_archive contains data; migrate it explicitly';
    END IF;
    DROP TABLE public.pass_events_archive;
  END IF;
END
$compatibility$;

CREATE OR REPLACE VIEW public.pass_events_archive AS
SELECT id, pass_holder_id, event_type, payload, occurred_at, created_at,
       idempotency_key, folded_at
  FROM archive.pass_events;

CREATE TABLE public.archive_pass_event_partitions (
  partition_name TEXT PRIMARY KEY,
  detached_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_count BIGINT NOT NULL
);

CREATE OR REPLACE FUNCTION public.archive_pass_event_partitions(p_cutoff TIMESTAMPTZ)
RETURNS TABLE(partition_name TEXT, event_count BIGINT)
LANGUAGE plpgsql
SET timezone = 'UTC'
AS $function$
DECLARE
  part RECORD;
  month_start TIMESTAMPTZ;
  month_end TIMESTAMPTZ;
  rows_in_partition BIGINT;
BEGIN
  LOCK TABLE public.pass_events IN ACCESS EXCLUSIVE MODE;
  FOR part IN
    SELECT c.relname AS name
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_namespace pn ON pn.oid = p.relnamespace
     WHERE pn.nspname = 'public'
       AND p.relname = 'pass_events'
       AND c.relname LIKE 'pass_events_p%'
     ORDER BY c.relname
  LOOP
    month_start := to_date(substring(part.name FROM 'p([0-9]{4}_[0-9]{2})$'), 'YYYY_MM') AT TIME ZONE 'UTC';
    month_end := month_start + interval '1 month';
    IF month_end > p_cutoff THEN CONTINUE; END IF;

    EXECUTE format('LOCK TABLE public.%I IN SHARE MODE', part.name);
    EXECUTE format('SELECT count(*) FROM public.%I', part.name) INTO rows_in_partition;
    IF rows_in_partition = 0 THEN CONTINUE; END IF;
    EXECUTE format('SELECT count(*) FROM public.%I WHERE folded_at IS NULL', part.name)
      INTO rows_in_partition;
    IF rows_in_partition <> 0 THEN CONTINUE; END IF;
    EXECUTE format('SELECT count(*) FROM public.%I', part.name) INTO rows_in_partition;

    EXECUTE format('ALTER TABLE public.pass_events DETACH PARTITION public.%I', part.name);
    EXECUTE format('ALTER TABLE public.%I SET SCHEMA archive', part.name);
    EXECUTE format('DROP TRIGGER IF EXISTS pass_events_identity_trigger ON archive.%I', part.name);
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

  -- Late events stay live until folded, then join their already archived month.
  -- The identity was registered on live insertion; moving it must not register it again.
  FOR part IN
    SELECT a.partition_name AS name FROM public.archive_pass_event_partitions a
  LOOP
    month_start := to_date(substring(part.name FROM 'p([0-9]{4}_[0-9]{2})$'), 'YYYY_MM') AT TIME ZONE 'UTC';
    month_end := month_start + interval '1 month';
    IF month_end > p_cutoff THEN CONTINUE; END IF;
    WITH moved AS (
      DELETE FROM public.pass_events_default
       WHERE occurred_at >= month_start AND occurred_at < month_end
         AND folded_at IS NOT NULL
       RETURNING *
    )
    INSERT INTO archive.pass_events
      SELECT * FROM moved;
    GET DIAGNOSTICS rows_in_partition = ROW_COUNT;
    IF rows_in_partition = 0 THEN CONTINUE; END IF;
    UPDATE public.archive_pass_event_partitions a
       SET event_count = a.event_count + rows_in_partition
     WHERE a.partition_name = part.name;
    partition_name := part.name;
    event_count := rows_in_partition;
    RETURN NEXT;
  END LOOP;
END
$function$;

ALTER TABLE public.pass_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pass_event_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE archive.pass_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON SCHEMA archive FROM PUBLIC;
REVOKE ALL ON archive.pass_events FROM PUBLIC;
REVOKE ALL ON public.pass_events_archive FROM PUBLIC;
REVOKE ALL ON FUNCTION public.append_pass_event(UUID, TEXT, JSONB, TIMESTAMPTZ, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.archive_pass_event_partitions(TIMESTAMPTZ) FROM PUBLIC;
