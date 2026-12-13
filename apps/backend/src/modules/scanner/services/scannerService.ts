/**
 * Scanner service: lookup + operation.
 * Recomputes deltas server-side via shared computeScannerDeltas (never trusts client).
 * Writes via existing applyPassEvent ledger (metric_delta, sub-keys ${opKey}#${i}).
 */
import type { Sql } from '@/shared/db/client';
import type { HonoEnv } from '@/shared/types/bindings';
import { NotFoundError, ValidationError, BadGatewayError } from '@/shared/lib/saomeError';
import { passValuesSnapshotSchema, type PassValuesSnapshot } from '@saome/shared/schemas/passValues';
import { computeScannerDeltas, summarizeEarnKind, type ScannerTemplateSettings } from '@saome/shared/logic/scannerActions';
import { calculateStampCard, computeStampFillCount, resolveStampAccrualMode } from '@saome/shared/logic/stampCard';
import { scannerDeltaIdempotencyKey, type ScannerBackgroundRequest, type ScannerBackgroundResponse, type ScannerLookupResponse, type ScannerOperationRequest, type ScannerOperationResponse } from '@saome/shared/schemas/scanner';
import { findHolderBySerialTenantScoped, type ScannerLookupJoin } from '../db/lookup';
import { findUploadedStampImage } from '@/modules/stamp-images/db/stampImages';
import { listCompletePassEvents } from '@/modules/pass-templates/db/passEvents';
import { applyPassEvent } from '@/modules/pass-templates/services/passValueService';
import { updatePassBackground } from '@/shared/lib/passcreator';
import type { TemplateSettings } from '@/modules/cards/db/templates';

const ZERO_METRICS = { giftPoints:0, pointsBalance:0, carryoverBalance:0, spendAccumulated:0, visitCount:0, stampCount:0, stampRewardsRedeemed:0, stampBalance:0, rewardBalance:0, multipassBalance:0, cashbackBalance:0 };

/**
 * Monotonic suffix for the per-pass strip cache-bust token. A Worker
 * isolate handles many requests, and two sets inside the same millisecond
 * must still produce different URLs (see `applyPassBackground`).
 */
let stampVersionSeq = 0;

function snapshotOf(raw: unknown): PassValuesSnapshot {
  const p = passValuesSnapshotSchema.safeParse(raw);
  if (p.success) return p.data;
  return { metrics: { ...ZERO_METRICS }, expiryDate: null };
}
function iso(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
/** Settings store colours without '#', the composer expects a CSS hex. */
function normalizeHex(v: string | undefined): string | null {
  if (!v) return null;
  return v.startsWith('#') ? v : `#${v}`;
}

export function lastVisitAtFromEvents(events: Array<{event_type:string; payload:unknown; occurred_at:unknown}>): string | null {
  let last: string | null = null;
  for (const e of events) {
    const p = e.payload as {metric?:string; delta?:number} | null;
    if (e.event_type==='metric_delta' && p?.metric==='visitCount' && (p.delta??0)>0) {
      const at = iso(e.occurred_at); if (at) last = at;
    }
  }
  return last;
}

function earnRule(join: ScannerLookupJoin, snapshot: PassValuesSnapshot): ScannerLookupResponse['earnRule'] {
  const s = (join.template.settings ?? {}) as unknown as ScannerTemplateSettings;
  const kind = summarizeEarnKind(join.template.card_type ?? null, s) as ScannerLookupResponse['earnRule']['kind'];
  const label = kind==='none' ? '' : kind;
  return { kind, estimatedPoints: null, tierPercent: null, label };
}

export async function lookupBySerial(sql: Sql, serial: string, tenantId: string, r2PublicUrl?: string): Promise<ScannerLookupResponse> {
  const found = await findHolderBySerialTenantScoped(sql, serial, tenantId);
  if (!found) throw new NotFoundError('scanner.error.notFound', 'Pass not found for this tenant');
  const join: ScannerLookupJoin = { ...found, r2PublicUrl };
  const snapshot = snapshotOf(join.holder.pass_values_snapshot);
  const events = await listCompletePassEvents(sql, join.holder.id);
  const recent = [...events].slice(-3).reverse().map((e) => {
    const p = e.payload as {metric?:string; delta?:number} | null;
    return { id: e.id, at: iso(e.occurred_at) ?? '', type: e.event_type,
      metric: (p?.metric as never) ?? null, delta: typeof p?.delta==='number'?p.delta:null };
  });
  const settings = (join.template.settings ?? {}) as {
    description?: string; backFields?: Array<{ label: string; value: string }>;
    currency?: string; stampGridRows?: number; stampAccrualMode?: 'per_stamp' | 'per_visit' | 'per_spend' | null;
    rewardType?: 'amount_off' | 'percent_off' | null; rewardValue?: number | null; maxDiscountAmount?: number | null;
    stampIconId?: string; textColor?: string; backgroundColor?: string; backgroundImage?: string;
  };
  const stamp = calculateStampCard(settings.stampGridRows, snapshot.metrics.stampCount, snapshot.metrics.stampRewardsRedeemed);
  const fillCount = computeStampFillCount(snapshot.metrics.stampCount, stamp?.capacity ?? 0);
  const uploaded = join.template.card_type === 'stamp_card'
    ? await findUploadedStampImage(sql, join.template.id, fillCount)
    : null;
  const r2Public = join.r2PublicUrl ?? 'https://saome-backend.josh1989213.workers.dev';
  return {
    holder: { id: join.holder.id, name: join.holder.name ?? '', phoneCountryCode: join.holder.phone_country_code, phoneNumber: join.holder.phone_number, email: join.holder.email, birthday: join.holder.birthday },
    passHolderId: join.holder.id,
    passIdentifier: join.holder.pass_identifier,
    cardType: (join.template.card_type ?? null) as ScannerLookupResponse['cardType'],
    templateId: join.template.id,
    templateName: join.template.name,
    currency: (settings.currency ?? join.holder.currency ?? null) as 'TWD'|'ZAR'|null,
    stampGridRows: settings.stampGridRows ?? null,
    stampIconId: settings.stampIconId ?? null,
    stampIconColor: normalizeHex(settings.textColor),
    stampBackgroundImageUrl: settings.backgroundImage
      ? `${r2Public}/api/pass-templates/${join.template.id}/background`
      : null,
    stampBackgroundColor: settings.backgroundColor ?? null,
    stampBackgroundUrl: uploaded
      ? `${r2Public}/api/pass-templates/${join.template.id}/stamp-image/${fillCount}?v=${uploaded.byteHash.slice(0, 12)}`
      : null,
    stampAccrualMode: join.template.card_type === 'stamp_card' ? resolveStampAccrualMode(settings) : null,
    stampReward: settings.rewardType && typeof settings.rewardValue === 'number' && settings.rewardValue > 0
      ? { rewardType: settings.rewardType, rewardValue: settings.rewardValue, maxDiscountAmount: settings.maxDiscountAmount ?? null }
      : null,
    availableStampRewards: stamp?.availableRewards ?? 0,
    description: settings.description ?? null,
    backFields: settings.backFields ?? [],
    snapshot,
    lastVisitAt: lastVisitAtFromEvents(events),
    earnRule: earnRule(join, snapshot),
    recentEvents: recent,
  };
}

export async function applyOperation(sql: Sql, env: HonoEnv['Bindings'], req: ScannerOperationRequest, tenantId: string): Promise<ScannerOperationResponse> {
  const join = await findHolderBySerialTenantScoped(sql, req.serial, tenantId);
  if (!join) throw new NotFoundError('scanner.error.notFound', 'Pass not found for this tenant');
  const snapshot = snapshotOf(join.holder.pass_values_snapshot);
  const events = await listCompletePassEvents(sql, join.holder.id);
  const now = new Date().toISOString();
  const stored = (join.template.settings ?? {}) as TemplateSettings;
  const settings = stored as unknown as ScannerTemplateSettings;
  // Push every committed delta to the holder's Wallet pass. Without this the
  // ledger and the snapshot move but the physical pass stays stale.
  const sync = join.holder.pass_identifier
    ? {
        env,
        passIdentifier: join.holder.pass_identifier,
        cardType: join.template.card_type as never,
        boundFieldKeys: [stored.leftField, stored.rightField],
        currency: (stored.currency ?? join.holder.currency) as never,
        language: (stored.language === 'en' ? 'en' : 'zh-TW') as never,
        stampGridRows: stored.stampGridRows,
        rewardName: stored.rewardName,
      }
    : undefined;
  const result = computeScannerDeltas({
    cardType: (join.template.card_type ?? null) as never, settings, snapshot, kind: req.kind,
    amount: req.amount, discountPercent: req.discountPercent, pointsToSpend: req.pointsToSpend,
    cashbackToReverse: req.cashbackToReverse, stamps: req.stamps, metric: req.metric, delta: req.delta,
    rewardsToUse: req.rewardsToUse, stampBalanceToReverse: req.stampBalanceToReverse, rewardsToReverse: req.rewardsToReverse,
    lastVisitAt: lastVisitAtFromEvents(events), now,
  });
  if (!result.ok) {
    const code = result.code==='insufficient_balance' ? 'scanner.error.insufficientBalance'
      : result.code==='no_reward_available' ? 'scanner.error.noRewardAvailable'
      : result.code==='no_earn_rule' ? 'scanner.error.noEarnRule' : 'scanner.error.invalidInput';
    throw new ValidationError(code, { message: result.message });
  }
  const appliedDeltas = result.deltas;
  const eventIds: string[] = [];
  let duplicate = false;
  let latest = snapshot;
  for (let i=0;i<appliedDeltas.length;i++) {
    const d = appliedDeltas[i];
    const r = await applyPassEvent({ sql, passHolderId: join.holder.id,
      event: { type:'metric_delta', at: now, payload:{ metric: d.metric, delta: d.delta } },
      idempotencyKey: scannerDeltaIdempotencyKey(req.idempotencyKey, i), sync });
    eventIds.push(r.eventId); duplicate = duplicate || r.duplicate; latest = r.snapshot;
  }
  if (appliedDeltas.length===0) {
    // e.g. visit inside 24h window: nothing to write, report not counted.
    return { passHolderId: join.holder.id, kind: req.kind, duplicate:false, visitCounted:false, appliedDeltas, eventIds, snapshot: latest };
  }
  return { passHolderId: join.holder.id, kind: req.kind, duplicate, visitCounted: result.visitCounted, appliedDeltas, eventIds, snapshot: latest };
}

/**
 * Point one holder's Wallet pass at a freshly uploaded strip image.
 *
 * The client composes `stamp-{fillCount}.png`, uploads it through the
 * existing `PUT /api/templates/:id/stamp-images/:fillCount` route, and then
 * calls this to override the per-pass `urlToBackground`. The template-level
 * background is shared by every holder, so only a per-pass override shows
 * THIS holder's stamp state.
 *
 * Ordering matters: the image must exist in R2 first, otherwise the pass
 * would point at a 204 and render an empty strip.
 */
export async function applyPassBackground(
  sql: Sql,
  env: HonoEnv['Bindings'],
  req: ScannerBackgroundRequest,
  tenantId: string,
): Promise<ScannerBackgroundResponse> {
  const join = await findHolderBySerialTenantScoped(sql, req.serial, tenantId);
  if (!join) throw new NotFoundError('scanner.error.notFound', 'Pass not found for this tenant');
  if (!join.holder.pass_identifier) {
    throw new NotFoundError('scanner.error.notFound', 'Pass has not been issued to Passcreator');
  }
  const image = await findUploadedStampImage(sql, join.template.id, req.fillCount);
  if (!image) {
    throw new ValidationError('scanner.error.stampImageMissing', { fillCount: req.fillCount });
  }
  const r2Public = env.R2_PUBLIC_URL ?? 'https://saome-backend.josh1989213.workers.dev';
  // Cache-bust: the same URL changes bytes when the image is regenerated
  // (see the 2026-10-15 stamp image lessons).
  //
  // The token must change on EVERY set, not only when the PNG bytes change.
  // Passcreator caches by URL, so a URL that once served wrong bytes stays
  // wrong forever when the token is content-derived (byteHash alone). The
  // 2026-12-14 regression: fill 1/2 were fetched before the proxy fix and
  // kept rendering stamp-0 after unstamping. Keep the hash prefix for
  // eyeballing against the DB row, append a timestamp for uniqueness.
  //
  // The counter covers same-millisecond calls: Date.now() alone can repeat,
  // which would recreate the exact bug this fixes.
  const stampVersion = `${image.byteHash.slice(0, 12)}-${Date.now()}-${stampVersionSeq++}`;
  const urlToBackground =
    `${r2Public}/api/pass-templates/${join.template.id}/stamp-image/${req.fillCount}?v=${stampVersion}`;
  try {
    await updatePassBackground(env, join.holder.pass_identifier, urlToBackground);
  } catch (err) {
    throw new BadGatewayError({
      upstream: 'passcreator',
      upstreamBody: String(err),
      kind: 'network',
      i18nKey: 'scanner.error.passUpdateFailed',
      message: 'Failed to update the pass strip image',
    });
  }
  return { passHolderId: join.holder.id, urlToBackground };
}
