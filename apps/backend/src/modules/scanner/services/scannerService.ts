/**
 * Scanner service: lookup + operation.
 * Recomputes deltas server-side via shared computeScannerDeltas (never trusts client).
 * Writes via existing applyPassEvent ledger (metric_delta, sub-keys ${opKey}#${i}).
 */
import type { Sql } from '@/shared/db/client';
import type { HonoEnv } from '@/shared/types/bindings';
import { NotFoundError, ValidationError } from '@/shared/lib/saomeError';
import { passValuesSnapshotSchema, type PassValuesSnapshot } from '@saome/shared/schemas/passValues';
import { computeScannerDeltas, summarizeEarnKind, type ScannerTemplateSettings } from '@saome/shared/logic/scannerActions';
import { scannerDeltaIdempotencyKey, type ScannerLookupResponse, type ScannerOperationRequest, type ScannerOperationResponse } from '@saome/shared/schemas/scanner';
import { findHolderBySerialTenantScoped, type ScannerLookupJoin } from '../db/lookup';
import { listCompletePassEvents } from '@/modules/pass-templates/db/passEvents';
import { applyPassEvent } from '@/modules/pass-templates/services/passValueService';

const ZERO_METRICS = { giftPoints:0, pointsBalance:0, carryoverBalance:0, spendAccumulated:0, visitCount:0, stampCount:0, stampRewardsRedeemed:0, stampBalance:0, rewardBalance:0, multipassBalance:0, cashbackBalance:0 };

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

export async function lookupBySerial(sql: Sql, serial: string, tenantId: string): Promise<ScannerLookupResponse> {
  const join = await findHolderBySerialTenantScoped(sql, serial, tenantId);
  if (!join) throw new NotFoundError('scanner.error.notFound', 'Pass not found for this tenant');
  const snapshot = snapshotOf(join.holder.pass_values_snapshot);
  const events = await listCompletePassEvents(sql, join.holder.id);
  const recent = [...events].slice(-3).reverse().map((e) => {
    const p = e.payload as {metric?:string; delta?:number} | null;
    return { id: e.id, at: iso(e.occurred_at) ?? '', type: e.event_type,
      metric: (p?.metric as never) ?? null, delta: typeof p?.delta==='number'?p.delta:null };
  });
  const settings = (join.template.settings ?? {}) as {description?:string; backFields?:Array<{label:string;value:string}>; currency?:string; stampGridRows?:number};
  return {
    holder: { id: join.holder.id, name: join.holder.name ?? '', phoneCountryCode: join.holder.phone_country_code, phoneNumber: join.holder.phone_number, email: join.holder.email, birthday: join.holder.birthday },
    passHolderId: join.holder.id,
    passIdentifier: join.holder.pass_identifier,
    cardType: (join.template.card_type ?? null) as ScannerLookupResponse['cardType'],
    templateId: join.template.id,
    templateName: join.template.name,
    currency: (settings.currency ?? join.holder.currency ?? null) as 'TWD'|'ZAR'|null,
    stampGridRows: settings.stampGridRows ?? null,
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
  const settings = (join.template.settings ?? {}) as unknown as ScannerTemplateSettings;
  const result = computeScannerDeltas({
    cardType: (join.template.card_type ?? null) as never, settings, snapshot, kind: req.kind,
    amount: req.amount, discountPercent: req.discountPercent, pointsToSpend: req.pointsToSpend,
    cashbackToReverse: req.cashbackToReverse, stamps: req.stamps, metric: req.metric, delta: req.delta,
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
      idempotencyKey: scannerDeltaIdempotencyKey(req.idempotencyKey, i) });
    eventIds.push(r.eventId); duplicate = duplicate || r.duplicate; latest = r.snapshot;
  }
  if (appliedDeltas.length===0) {
    // e.g. visit inside 24h window: nothing to write, report not counted.
    return { passHolderId: join.holder.id, kind: req.kind, duplicate:false, visitCounted:false, appliedDeltas, eventIds, snapshot: latest };
  }
  return { passHolderId: join.holder.id, kind: req.kind, duplicate, visitCounted: result.visitCounted, appliedDeltas, eventIds, snapshot: latest };
}
