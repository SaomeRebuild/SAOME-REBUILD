import { z } from 'zod';
import type { Sql } from '@/shared/db/client';
import type { TemplatesRow } from './templates';

export const STAMP_CAPACITY_REFRESH_KEY = '_stampCapacityRefresh';
export const stampCapacityRefreshJobSchema = z.object({
  version: z.string().uuid(), cursor: z.string().uuid().nullable(),
}).strict();
const jobSchema = stampCapacityRefreshJobSchema;
export type StampCapacityRefreshJob = z.infer<typeof jobSchema>;

export async function readStampCapacityRefresh(sql: Sql, templateId: string) {
  const [template] = await sql<TemplatesRow[]>`
    SELECT * FROM public.templates WHERE id = ${templateId}
  `;
  if (!template) return null;
  const job = jobSchema.safeParse(
    (template.settings as Record<string, unknown> | null)?.[STAMP_CAPACITY_REFRESH_KEY],
  );
  return job.success ? { template, job: job.data } : null;
}

export async function listPendingStampCapacityRefreshes(sql: Sql, limit: number): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    WITH pending AS (
      SELECT id FROM public.templates
       WHERE status = 'published' AND card_type = 'stamp_card'
         AND jsonb_typeof(settings -> ${STAMP_CAPACITY_REFRESH_KEY}) = 'object'
       ORDER BY updated_at ASC, id ASC LIMIT ${limit}
       FOR UPDATE SKIP LOCKED
    )
    UPDATE public.templates AS template
       SET updated_at = clock_timestamp()
      FROM pending WHERE template.id = pending.id
    RETURNING template.id
  `;
  return rows.map((row) => row.id);
}

export async function listStampCapacityRefreshHolders(
  sql: Sql, templateId: string, cursor: string | null, limit: number,
): Promise<{ id: string; pass_identifier: string }[]> {
  return await sql<{ id: string; pass_identifier: string }[]>`
    SELECT id, pass_identifier FROM public.pass_holders
     WHERE template_id = ${templateId} AND pass_identifier IS NOT NULL
       AND (${cursor}::uuid IS NULL OR id > ${cursor}::uuid)
     ORDER BY id ASC LIMIT ${limit}
  `;
}

/** Reset stale pushes atomically, including when the replacement job already completed. */
export async function repairStaleStampCapacityRefresh(
  sql: Sql, templateId: string, version: string, expectedCursor: string | null,
): Promise<void> {
  const repair = jobSchema.parse({ version: crypto.randomUUID(), cursor: null });
  await sql`
    UPDATE public.templates
       SET settings = jsonb_set(settings, ARRAY[${STAMP_CAPACITY_REFRESH_KEY}]::text[], ${sql.json(repair)})
     WHERE id = ${templateId}
       AND status = 'published' AND card_type = 'stamp_card'
       AND ((settings -> ${STAMP_CAPACITY_REFRESH_KEY} ->> 'version') IS DISTINCT FROM ${version}::text
         OR (settings -> ${STAMP_CAPACITY_REFRESH_KEY} ->> 'cursor') IS DISTINCT FROM ${expectedCursor}::text)
  `;
}

/** Compare-and-set prevents an old batch from deleting a newer save's job. */
export async function advanceStampCapacityRefresh(
  sql: Sql, templateId: string, version: string, cursor: string | null,
  expectedCursor: string | null,
): Promise<boolean> {
  const job = cursor === null ? null : jobSchema.parse({ version, cursor });
  const rows = await sql<{ id: string }[]>`
    UPDATE public.templates
       SET settings = jsonb_set(settings, ARRAY[${STAMP_CAPACITY_REFRESH_KEY}]::text[], ${sql.json(job)})
     WHERE id = ${templateId}
       AND settings -> ${STAMP_CAPACITY_REFRESH_KEY} ->> 'version' = ${version}
       AND (settings -> ${STAMP_CAPACITY_REFRESH_KEY} ->> 'cursor')
         IS NOT DISTINCT FROM ${expectedCursor}::text
     RETURNING id
  `;
  return rows.length > 0;
}
