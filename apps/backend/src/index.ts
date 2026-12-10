/**
 * saome-backend — Hono Worker entry point.
 *
 * @file src/index.ts
 * @description Composes the global middleware stack and mounts feature
 * modules. This is the ONLY file the runtime invokes (per wrangler.jsonc
 * `"main": "src/index.ts"`).
 *
 * Layer:
 *   1. cors — Access-Control-Allow-* headers + OPTIONS preflight
 *   2. requestId — attach X-Request-Id to context + response
 *   3. onError — convert SaomeError / unknown to JSON ErrorResponseDto
 *
 * Modules:
 *   - /api/auth            → authModule (register / login / refresh / me)
 *   - /api/pass            → passModule (subscription management)
 *   - /api/cards           → cardsModule (card builder templates)
 *   - /api/pass-templates  → passTemplatesModule (public, no-auth — Pass Holder flow)
 *
 * Health check:
 *   - GET /health → { ok: true } (no DB, no auth)
 *
 * Convention: this file does NOT contain business logic. To add a new
 * endpoint, edit the relevant module under src/modules/.
 */

import { Hono } from 'hono';
import type { HonoEnv } from '@/shared/types/bindings';
import { corsMiddleware } from '@/shared/middleware/cors';
import { requestIdMiddleware } from '@/shared/middleware/requestId';
import { sqlCountMiddleware } from '@/shared/middleware/sqlCount';
import { errorHandler } from '@/shared/middleware/errorHandler';
import { ensureCorsOnResponse } from '@/shared/middleware/runtimeCors';
import { authModule } from '@/modules/auth';
import { passModule } from '@/modules/pass';
import { billingCycleCronRoute } from '@/modules/pass/routes/billingCycleCron';
import { cardsModule } from '@/modules/cards';
import { passTemplatesModule } from '@/modules/pass-templates';
// 2026-10-14 — Stamp Card Image Composer (Phase 3 of the frontend stamp
// card image composition plan). Mounted at `/api/templates` to match the
// frontend URL contract built into `uploadStampCardImage.ts`:
// `${apiBaseUrl}/api/templates/${templateId}/stamp-images/${fillCount}`.
// Path is `templates` (not `cards`) because stamp images live UNDER a
// template, not as part of the cards CRUD. Migration 022 added the
// `template_stamp_card_images` table; see runs/decisions/2026-10-13-stamp-card-image-composition-frontend.md.
import { stampImagesModule } from '@/modules/stamp-images';
import { scannerModule } from '@/modules/scanner';
import { healthModule } from '@/modules/health';
import { getDb } from '@/shared/db/client';
import { sweepR2PendingDeletes } from '@/modules/cards/db/r2Sweep';
import { sweepStampCapacityRefreshes } from '@/modules/cards/services/stampCapacityRefresh';

/**
 * Composed Hono app — handles all in-Worker requests via the standard
 * middleware chain (cors → requestId → onError → route).
 *
 * Exported for unit tests that exercise the Hono surface directly
 * (`app.request(...)` in `corsMiddleware.test.ts` and friends).
 */
export const app = new Hono<HonoEnv>();

// Global middleware stack (order matters)
app.use('*', corsMiddleware);
app.use('*', requestIdMiddleware);
// sqlCountMiddleware: Phase 3 (Hyperdrive query spike observability).
// Mounted AFTER requestId so the structured `[sql-count]` log line can
// reference the request id. Reads the per-request Sql counter attached
// by `getDbForRequest(c)` and emits a structured log for Cloudflare tail
// aggregation. See runs/improvements/feedback/20260911-hyperdrive-query-spike-investigation.md
// § 9 follow-up.
app.use('*', sqlCountMiddleware);

// Error handler
app.onError(errorHandler);

// Health check (no auth, no DB)
app.get('/health', (c) => c.json({ ok: true }));

// Feature modules
app.route('/api/auth', authModule);
app.route('/api/pass', passModule);
app.route('/api/cron/billing-cycle', billingCycleCronRoute);
app.route('/api/cron', healthModule);
app.route('/api/cards', cardsModule);
// pass-templates (2026-09-29) — public, no-auth endpoints. See
// runs/decisions/2026-09-29-pass-templates-public-endpoint.md for the
// visibility-gate drop rationale.
app.route('/api/pass-templates', passTemplatesModule);
// stamp-images (2026-10-14) — PUT /:templateId/stamp-images/:fillCount.
// Mounted at /api/templates (not /api/cards) to align with the frontend
// URL convention. See apps/backend/src/modules/stamp-images/routes/uploadStampImage.ts
// for the path-param contract + tenant ownership check.
app.route('/api/templates', stampImagesModule);
app.route('/api/scanner', scannerModule);

// sweepR2PendingDeletes lives in modules/cards/db/r2Sweep.ts (extracted
// from this file so its unit test can import it without pulling in the
// full Hono app graph — see plan
// `stay_on_free_plan_—_convert_sync_r2_delete_to_tombstone_+_cron_sweep_f0bcfa50`).

/**
 * Default export — Worker entry point.
 *
 * Cloudflare runtime invokes this on every HTTP request. We wrap the Hono
 * app in a defensive `fetch` handler so that ANY response — including
 * Worker-runtime-emitted ones (e.g., when bindings fail before our code
 * runs) — carries CORS headers for known production origins. Without this
 * wrapper, a runtime-level 503 hits the browser without CORS headers and
 * is silently dropped (Bug: production CORS drop, 2026-09-06).
 *
 * The CORS injection itself lives in `shared/middleware/runtimeCors.ts`
 * (separated so it can be unit-tested without pulling in the full app
 * graph).
 *
 * The cron handler also uses direct `app.fetch(req, env, ctx)` instead of
 * `fetch(env.SAOME_BACKEND_URL/...)` so the keep-alive ping can't get
 * intercepted by Cloudflare's edge routing (Bug: cron self-fetch 404,
 * 2026-09-09 r2).
 */
const worker: ExportedHandler<HonoEnv['Bindings']> = {
  async fetch(request, env, ctx) {
    try {
      const res = await app.fetch(request, env, ctx);
      return ensureCorsOnResponse(request, res);
    } catch (err) {
      // Top-level safety net. Hono's `app.onError(errorHandler)` already
      // converts SaomeError / unknown to a JSON response with CORS
      // headers, so reaching this catch means something escaped Hono
      // entirely (e.g., a module-level throw, a binding resolution
      // failure before the route handler ran, or Cloudflare's runtime
      // emitting a 503 because of CPU/memory limits).
      console.error('[worker.fetch] uncaught error:', err);
      const fallback = new Response(
        JSON.stringify({
          error: {
            code: 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : 'Internal server error',
          },
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        },
      );
      return ensureCorsOnResponse(request, fallback);
    }
  },

  /**
   * Cloudflare Cron Trigger handler — fires per `wrangler.jsonc::triggers.crons`.
   *
   * ROOT CAUSE FIX (2026-09-09 r2): replaced fetch(backendUrl/health)
   * with direct `app.fetch(request, env, ctx)` invocation. The previous
   * network roundtrip went through Cloudflare's edge → Worker loopback,
   * and in production the edge returned 404 for the internal `/health`
   * request (durationMs=8 was the smoking gun — too fast for a real
   * roundtrip, indicating edge cache hit on a stale 404). That meant the
   * HTTP-handler isolate was NOT being kept warm, so real user requests
   * still hit cold-start 503 → Layer 3 CORS drop. Direct app.fetch runs
   * the Hono pipeline IN-PROCESS (no edge, no DNS, no cache), so the
   * cron always exercises the full middleware chain and surfaces any
   * regression in tail logs instead of producing a false-negative 404.
   *
   * Four-purpose cron (keep-alive + scheduled business work + async cleanup):
   *   1. HTTP layer keep-alive: in-process `app.fetch('/health')` exercises
   *      the full Hono pipeline (corsMiddleware → requestId → handler →
   *      CORS wrap-after-next). An idle Worker stays warm AND any Layer 1
   *      regression surfaces in cron logs (not user-facing failures).
   *   2. Hyperdrive keep-alive: `SELECT 1` pings the connection pool so
   *      Hyperdrive's >60s idle disconnect doesn't bite the next real
   *      user request.
   *   3. Billing cycle: every cron tick, advance billing cycles whose
   *      `billing_cycle_end <= now()`.
   *   4. R2 pending-deletes sweep: process the `r2_pending_deletes`
   *      tombstone table. Each row is a deferred `bucket.delete(key)`
   *      that was enqueued by a user-facing route. The cron has 30s CPU
   *      and 1000 subrequests per invocation (vs the 10ms / 50 of HTTP
   *      requests), so it can chew through hundreds of R2 deletes
   *      without bumping into the per-request limits. See
   *      `apps/backend/src/modules/cards/db/r2PendingDeletes.ts` and
   *      plan `stay_on_free_plan_—_convert_sync_r2_delete_to_tombstone_+_cron_sweep_f0bcfa50`.
   *
   * Errors are swallowed with `console.warn` so a transient blip doesn't
   * crash the cron. Production observability (`wrangler tail`) will still
   * surface the warning.
   *
   * Frequency tuning: wrangler.jsonc triggers.crons is every-5-minutes.
   * See runs/decisions/2026-09-09-cron-frequency-star-slash/5.md for rationale.
   * Workers Free CPU budget = 10s/day; the every-2-min pattern burned ~14s/day.
   * Every-5-mins sits inside the 15-min Cloudflare idle eviction window and
   * brings cron CPU to ~6s/day — safely under the Free quota.
   */
  async scheduled(event, env, ctx) {
    const cronName = event.cron;
    const startedAt = Date.now();

    // Purpose 1: HTTP layer keep-alive (warm the Hono pipeline).
    // Direct in-process invocation — NO network roundtrip, NO edge
    // routing, NO cache lookup. This is what Cloudflare's loopback fetch
    // SHOULD do but didn't reliably (see index.ts header for context).
    try {
      const req = new Request('https://saome-internal/health', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const res = await app.fetch(req, env, ctx);
      console.log(
        `[scheduled] cron=${cronName} http-warmup status=${res.status} durationMs=${Date.now() - startedAt}`,
      );
    } catch (err) {
      console.warn(
        `[scheduled] cron=${cronName} http-warmup FAILED:`,
        err instanceof Error ? err.message : String(err),
      );
    }

    // Purpose 2: Hyperdrive keep-alive (`SELECT 1` — forces a fresh pooled
    // connection if the old one was evicted, and prevents Hyperdrive's
    // >60s idle disconnect from biting the next user request).
    try {
      const sql = await getDb(env.HYPERDRIVE);
      const [{ ok }] = await sql<{ ok: number }[]>`SELECT 1 AS ok`;
      console.log(`[scheduled] cron=${cronName} hyperdrive-keepalive ok=${ok}`);
    } catch (err) {
      console.warn(
        `[scheduled] cron=${cronName} hyperdrive-keepalive FAILED:`,
        err instanceof Error ? err.message : String(err),
      );
    }

    // Purpose 3: billing cycle advancement. Previously wired as an HTTP
    // route that nobody called; now invoked in-process via app.fetch so
    // it's deterministic and observable.
    try {
      const req = new Request('https://saome-internal/api/cron/billing-cycle', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const res = await app.fetch(req, env, ctx);
      const body = await res.json().catch(() => ({}));
      console.log(
        `[scheduled] cron=${cronName} billing-cycle status=${res.status} body=${JSON.stringify(body)}`,
      );
    } catch (err) {
      console.warn(
        `[scheduled] cron=${cronName} billing-cycle FAILED:`,
        err instanceof Error ? err.message : String(err),
      );
    }

    // Refresh at most five templates and 25 holders per template each tick.
    try {
      const sql = await getDb(env.HYPERDRIVE);
      const result = await sweepStampCapacityRefreshes({ sql, env, templateLimit: 5, holderLimit: 25 });
      console.log(`[scheduled] cron=${cronName} stamp-capacity processed=${result.processed} failed=${result.failed}`);
    } catch (err) {
      console.warn(`[scheduled] cron=${cronName} stamp-capacity FAILED:`, err);
    }

    // Purpose 4: R2 pending-deletes sweep (plan `stay_on_free_plan_—_convert_sync_r2_delete_to_tombstone_+_cron_sweep_f0bcfa50`,
    // 2026-10-03). Picks up rows in `r2_pending_deletes` and performs
    // `bucket.delete()` for each. This is the cron half of the
    // "tombstone + cron sweep" pattern that moves R2 deletes off the
    // user-facing request path (10ms CPU / 50 subrequests) onto the
    // cron path (30s CPU / 1000 subrequests).
    //
    // Deadline budget: 20 seconds. After purposes 1-3 (each ~1-2s),
    // we have ~20-25s of the 30s cron CPU limit left. The sweep helper
    // also has its own 5s internal safety buffer.
    try {
      const sweepStart = Date.now();
      const result = await sweepR2PendingDeletes(env, {
        limit: 200,
        deadline: sweepStart + 20_000,
      });
      console.log(
        `[scheduled] cron=${cronName} r2-sweep processed=${result.processed} succeeded=${result.succeeded} failed=${result.failed} skipped=${result.skipped} durationMs=${Date.now() - sweepStart}`,
      );
    } catch (err) {
      console.warn(
        `[scheduled] cron=${cronName} r2-sweep FAILED:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  },
};

// 2026-10-17 — removed module-init Date probe (`/__debug/module-init-date`)
//   and related schema debug imports. Root cause confirmed and fixed in
//   pass-templates/schemas/request.ts (refine now computes the boundary
//   at request time, not module init). Debug endpoints will be re-added
//   in a follow-up if needed for further investigation.

export default worker;
