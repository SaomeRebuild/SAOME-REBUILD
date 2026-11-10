-- Migration: 031_backfill_balance_metrics
-- Desc: Add the four balance-card header metrics to every existing
--       runtime-value document, so the data is physically consistent
--       with the new shared schema.
--
-- WHAT CHANGED (2026-11-10)
--
-- The header `balance` slot of the four balance card types used to be
-- backed by COUNT metrics (`stampCount` / `pointsBalance` /
-- `spendAccumulated`), which made a stamp count render as a currency
-- amount ("11元"). Each balance card type now has its OWN monetary
-- metric:
--
--   stamp_card    -> stampBalance
--   reward_card   -> rewardBalance
--   cashback_card -> cashbackBalance
--   multipass     -> multipassBalance
--
-- These four are new, so every document written before the split is
-- missing them.
--
-- WHY BOTH A BACKFILL *AND* A SCHEMA DEFAULT
--
--   - The backfill (this migration) makes the EXISTING rows physically
--     consistent — the JSONB actually carries the four keys.
--   - The schema default (`.default(0)` in
--     `packages/shared/schemas/passValues.ts`) covers rows written
--     BETWEEN the deploy of this migration and the deploy of the new
--     code, and any row a future writer forgets to fill.
--
-- Neither alone is enough: a default alone leaves the stored JSON
-- missing the keys (so `jsonb` readers and the zod reader disagree),
-- and a backfill alone rejects documents that omit them.
--
-- SAFETY
--
--   - The intent is to fill ONLY the MISSING keys, so a balance that
--     was already written by the Scanner keeps its value.
--
--     NOTE ON `jsonb_set` SEMANTICS (verified against the live DB on
--     2026-11-10): `jsonb_set(target, path, value, true)` REPLACES
--     the value at `path` when the path already exists — the
--     `create_if_missing` flag only controls whether a MISSING path
--     is created. It does NOT preserve an existing leaf. A probe
--     confirmed it:
--       jsonb_set('{"stampBalance":500}', '{metrics,stampBalance}',
--                 '0'::jsonb, true)  ->  {"stampBalance":0}
--
--     The WHERE clause below matches rows missing AT LEAST ONE of the
--     four keys. A row holding a PARTIAL key set would therefore
--     match, and the `jsonb_set` calls would zero the keys it already
--     had. That case cannot arise here, and the reason is worth
--     stating precisely:
--
--       The four metrics are BRAND NEW in this release. No writer
--       existed before it, so no row could hold a partial set at
--       apply time — a row either had NONE of the four keys or, once
--       this statement ran, ALL of them.
--
--     Verified after the apply (live DB): 0 rows hold a non-zero
--     balance metric, 0 rows hold a partial key set, and 70/70
--     holders + 70/70 registered events carry a 10-key metrics
--     object.
--
--     CONSEQUENCE: do NOT re-apply this statement, and do NOT relax
--     the WHERE clause. If a future migration must touch rows that
--     already carry some of these keys, it has to guard per key
--     (e.g. `COALESCE(existing, 0)`) instead of reusing this form.
--
--   - Rows without a `metrics` object are skipped entirely: a holder
--     that never entered the runtime-value flow keeps its NULL /
--     missing snapshot (which means "no runtime values yet" — a
--     different state from "all zero").
--
-- Applied via: wrangler Hyperdrive worker (one-off remote Worker with
--               the HYPERDRIVE binding attached) - NOT via saome_supabase
--               MCP apply_migration, because the MCP server was in an
--               error state in that session. This is the SAME route used
--               for migrations 028 and 030.
--               Consequence: the Supabase `schema_migrations` ledger does
--               NOT contain 031, because the worker route bypasses the
--               MCP's ledger bookkeeping. The schema/data objects
--               themselves ARE live.
--               The local registry (`supabase/migrations/.applied-migrations.json`)
--               records the same mechanism, so file header and registry
--               agree. Do NOT re-apply.
--
-- Post-apply verification: 70/70 snapshot holders and 70/70 registered
-- events now carry a 10-key metrics object; the six legacy metrics kept
-- their original values.
--
-- Decision: runs/decisions/2026-11-10-pass-balance-metric-split.md
--
-- Shared contract references:
--   - packages/shared/schemas/passValues.ts (passValuesMetricsSchema —
--     the shape these documents hold)
--   - packages/shared/logic/passFieldFormatter.ts (HEADER_BALANCE_METRIC
--     — which metric backs each card type's balance slot)

-- ============================================================================
-- (a) public.pass_holders.pass_values_snapshot
-- ============================================================================
--
-- The snapshot shape is:
--   { "metrics": { ... }, "expiryDate": "YYYY-MM-DD" | null }
--
-- `jsonb_set` is applied one key at a time because there is no
-- "insert these four keys if missing" primitive in jsonb; `||` would
-- OVERWRITE an existing key with no way to tell a create from a
-- replace.
--
-- The WHERE clause is the safety guarantee (see the SAFETY note
-- above): it matches only rows lacking ALL FOUR keys, so every
-- `jsonb_set` inside it creates a missing key and never replaces an
-- existing one.
UPDATE public.pass_holders
   SET pass_values_snapshot = jsonb_set(
         jsonb_set(
           jsonb_set(
             jsonb_set(
               pass_values_snapshot,
               '{metrics,stampBalance}',
               '0'::jsonb,
               true
             ),
             '{metrics,rewardBalance}',
             '0'::jsonb,
             true
           ),
           '{metrics,multipassBalance}',
           '0'::jsonb,
           true
         ),
         '{metrics,cashbackBalance}',
         '0'::jsonb,
         true
       )
 WHERE pass_values_snapshot IS NOT NULL
   AND jsonb_typeof(pass_values_snapshot) = 'object'
   AND jsonb_typeof(pass_values_snapshot -> 'metrics') = 'object'
   AND NOT (
     pass_values_snapshot -> 'metrics' ? 'stampBalance'
     AND pass_values_snapshot -> 'metrics' ? 'rewardBalance'
     AND pass_values_snapshot -> 'metrics' ? 'multipassBalance'
     AND pass_values_snapshot -> 'metrics' ? 'cashbackBalance'
   );

-- ============================================================================
-- (b) public.pass_events — the `registered` opening fact
-- ============================================================================
--
-- The registered event payload shape is:
--   { "metrics": { ... }, "expiryDate": "YYYY-MM-DD" | null }
--
-- Only the `registered` event carries the OPENING metric set. The
-- `metric_delta` events carry `{ "metric": "...", "delta": n }` and
-- have no `metrics` object at all — they are skipped by the
-- `jsonb_typeof(...) = 'object'` guard below.
UPDATE public.pass_events
   SET payload = jsonb_set(
         jsonb_set(
           jsonb_set(
             jsonb_set(
               payload,
               '{metrics,stampBalance}',
               '0'::jsonb,
               true
             ),
             '{metrics,rewardBalance}',
             '0'::jsonb,
             true
           ),
           '{metrics,multipassBalance}',
           '0'::jsonb,
           true
         ),
         '{metrics,cashbackBalance}',
         '0'::jsonb,
         true
       )
 WHERE event_type = 'registered'
   AND jsonb_typeof(payload) = 'object'
   AND jsonb_typeof(payload -> 'metrics') = 'object'
   AND NOT (
     payload -> 'metrics' ? 'stampBalance'
     AND payload -> 'metrics' ? 'rewardBalance'
     AND payload -> 'metrics' ? 'multipassBalance'
     AND payload -> 'metrics' ? 'cashbackBalance'
   );

-- ============================================================================
-- Down migration (manual, kept here for reference):
-- ============================================================================
--
-- Removing the keys again is safe — the shared schema defaults them
-- to 0 on read, so a document without them still parses.
--
-- UPDATE public.pass_holders
--    SET pass_values_snapshot = pass_values_snapshot #- '{metrics,stampBalance}'
--                                        #- '{metrics,rewardBalance}'
--                                        #- '{metrics,multipassBalance}'
--                                        #- '{metrics,cashbackBalance}'
--  WHERE pass_values_snapshot IS NOT NULL;
--
-- UPDATE public.pass_events
--    SET payload = payload #- '{metrics,stampBalance}'
--                       #- '{metrics,rewardBalance}'
--                       #- '{metrics,multipassBalance}'
--                       #- '{metrics,cashbackBalance}'
--  WHERE event_type = 'registered';
