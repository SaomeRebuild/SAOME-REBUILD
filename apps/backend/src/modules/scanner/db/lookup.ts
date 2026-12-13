/**
 * Scanner lookup queries (Rule 000 Part B: SQL lives in db/).
 * Tenant isolation is enforced by joining templates.tenant_id.
 */
import type { Sql } from '@/shared/db/client';
import type { TemplatesRow } from '@/modules/cards/db/templates';

export interface ScannerHolderRow {
  id: string;
  template_id: string;
  name: string;
  phone_country_code: string | null;
  phone_number: string | null;
  email: string | null;
  birthday: string | null;
  pass_identifier: string | null;
  barcode_value: string | null;
  currency: string | null;
  pass_values_snapshot: unknown;
}

export interface ScannerLookupJoin {
  holder: ScannerHolderRow;
  template: TemplatesRow;
  /** Public R2 base URL for read URLs (env.R2_PUBLIC_URL, resolved by the caller). */
  r2PublicUrl?: string;
}

/** Serial = barcode_value, else pass_identifier, else holder id (UUID). */
export async function findHolderBySerialTenantScoped(
  sql: Sql,
  serial: string,
  tenantId: string,
): Promise<ScannerLookupJoin | null> {
  const rows = await sql<(ScannerHolderRow & { tpl_id: string })[]>`
    SELECT h.id, h.template_id, h.name, h.phone_country_code, h.phone_number,
           h.email, h.birthday, h.pass_identifier, h.barcode_value, h.currency,
           h.pass_values_snapshot,
           t.id AS tpl_id
      FROM public.pass_holders h
      JOIN public.templates t ON t.id = h.template_id
     WHERE t.tenant_id = ${tenantId}
       AND (h.barcode_value = ${serial} OR h.pass_identifier = ${serial} OR h.id::text = ${serial})
     LIMIT 1`;
  const r = rows[0];
  if (!r) return null;
  const tplRows = await sql<TemplatesRow[]>`
    SELECT id, tenant_id, status, name, card_type, settings, created_at, updated_at, expires_at, passcreator_template_id
      FROM public.templates WHERE id = ${r.template_id} LIMIT 1`;
  if (!tplRows[0]) return null;
  return { holder: r, template: tplRows[0] };
}
