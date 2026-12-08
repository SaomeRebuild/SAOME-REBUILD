import type { Sql } from '@/shared/db/client';
import type { HonoEnv } from '@/shared/types/bindings';
import { ensureStampTemplateTextCompatibility } from '@/modules/pass-templates/services/passTemplateSync';
import { BadGatewayError } from '@/shared/lib/saomeError';
import type { TemplatesRow, TemplateSettings } from '../db/templates';
import {
  readStampCapacityRefresh, listStampCapacityRefreshHolders,
  advanceStampCapacityRefresh, listPendingStampCapacityRefreshes, repairStaleStampCapacityRefresh,
  type StampCapacityRefreshJob,
} from '../db/stampCapacityRefresh';
/** Persist this marker in the same UPDATE as the capacity change. */
export function createStampCapacityRefresh(
  existing: TemplatesRow, settings: Partial<TemplateSettings> | undefined,
  cardType: string | undefined, status: string | undefined,
): StampCapacityRefreshJob | null {
  if (existing.status !== 'published' || existing.card_type !== 'stamp_card'
    || (status ?? existing.status) !== 'published'
    || (cardType ?? existing.card_type) !== 'stamp_card'
    || settings?.stampGridRows === undefined
    || settings.stampGridRows === existing.settings?.stampGridRows) return null;
  return { version: crypto.randomUUID(), cursor: null };
}

function boundedLimit(value: number | undefined, maximum: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(maximum, Math.floor(value!))) : maximum;
}

/** One bounded page; callers retry failures by invoking the same template again. */
export async function refreshStampCapacityBatch(input: {
  sql: Sql; env: HonoEnv['Bindings']; templateId: string; limit?: number;
}): Promise<void> {
  const { sql, env, templateId } = input;
  const current = await readStampCapacityRefresh(sql, templateId);
  if (!current || current.template.status !== 'published'
    || current.template.card_type !== 'stamp_card') return;
  const { template, job } = current;
  const holders = await listStampCapacityRefreshHolders(sql, templateId, job.cursor, boundedLimit(input.limit, 25));
  if (holders.length === 0) {
    await advanceStampCapacityRefresh(sql, templateId, job.version, null, job.cursor);
    return;
  }
  await ensureStampTemplateTextCompatibility({
    sql, env, template,
    language: template.settings.language === 'en' ? 'en' : 'zh-TW',
    r2PublicUrl: env.R2_PUBLIC_URL ?? 'https://saome-backend.josh1989213.workers.dev',
  });
  let cursor = job.cursor;
  // Save requests only create markers and never load the runtime replay dependency.
  const { replayPassRuntimeState, syncValuesToPasscreator } = await import(
    '@/modules/pass-templates/services/passValueService'
  );
  for (const holder of holders) {
    // Read each time so an intervening capacity save invalidates this generation.
    const latest = await readStampCapacityRefresh(sql, templateId);
    if (!latest || latest.job.version !== job.version || latest.job.cursor !== cursor
      || latest.template.status !== 'published' || latest.template.card_type !== 'stamp_card') return;
    const settings = latest.template.settings;
    const { snapshot } = await replayPassRuntimeState(sql, holder.id);
    let checkpointed = false;
    try {
      const result = await syncValuesToPasscreator({
        env, passIdentifier: holder.pass_identifier, snapshot, cardType: 'stamp_card',
        boundFieldKeys: [settings.leftField, settings.rightField],
        currency: settings.currency, language: settings.language === 'en' ? 'en' : 'zh-TW',
        stampGridRows: settings.stampGridRows,
      });
      if (!result.verified || result.degraded) {
        throw new BadGatewayError({ upstream: 'passcreator', upstreamStatus: 502, upstreamBody: 'Stamp capacity update was not fully verified' });
      }
      checkpointed = await advanceStampCapacityRefresh(sql, template.id, job.version, holder.id, cursor);
      if (!checkpointed) return;
    } finally {
      // A thrown or unverified PATCH may still have applied remotely. Reset stale work
      // with a fresh generation so concurrent workers cannot clear the repair marker.
      if (!checkpointed) await repairStaleStampCapacityRefresh(sql, template.id, job.version, cursor);
    }
    cursor = holder.id;
  }
}

/** Hook into the scheduled handler; failed templates stay durable for its next tick. */
export async function sweepStampCapacityRefreshes(input: {
  sql: Sql; env: HonoEnv['Bindings']; templateLimit?: number; holderLimit?: number;
}): Promise<{ processed: number; failed: number }> {
  const ids = await listPendingStampCapacityRefreshes(input.sql, boundedLimit(input.templateLimit, 5));
  let failed = 0;
  for (const templateId of ids) {
    try {
      await refreshStampCapacityBatch({ ...input, templateId, limit: input.holderLimit });
    } catch (error) {
      failed++;
      console.warn('[stampCapacityRefresh] batch failed; retained for retry', { templateId }, error);
    }
  }
  return { processed: ids.length - failed, failed };
}
