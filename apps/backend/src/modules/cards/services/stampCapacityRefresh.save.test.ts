import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/shared/db/client';
import type { TemplatesRow } from '../db/templates';
import { findTemplateById, updateTemplate } from '../db/templates';
import { updateTemplateService } from './cardService';

vi.mock('../db/templates', () => ({
  findTemplateById: vi.fn(), updateTemplate: vi.fn(), insertTemplate: vi.fn(),
  findTemplatesByTenantId: vi.fn(), deleteTemplate: vi.fn(), touchExpiresAt: vi.fn(),
}));
vi.mock('./r2Keys', () => ({
  collectR2KeysForTemplate: vi.fn(), diffRemovedR2Keys: () => [], enqueueTemplateR2Keys: vi.fn(),
}));
vi.mock('@/modules/pass-templates/services/passValueService', () => ({
  replayPassRuntimeState: vi.fn(), syncValuesToPasscreator: vi.fn(),
}));
vi.mock('@/modules/pass-templates/services/passTemplateSync', () => ({
  syncTemplateToPasscreator: vi.fn().mockResolvedValue({ id: 'upstream', created: false }),
}));

const row = {
  id: 'template', tenant_id: 'tenant', status: 'published', card_type: 'stamp_card', name: 'Stamp',
  settings: { stampGridRows: 2 }, passcreator_template_id: 'upstream',
  created_at: new Date(), updated_at: new Date(),
} as TemplatesRow;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findTemplateById).mockResolvedValue(row);
  vi.mocked(updateTemplate).mockResolvedValue({ ...row, settings: { stampGridRows: 3 } });
});

describe('stamp capacity save integration', () => {
  it('atomically persists the refresh marker with capacity and performs no holder work', async () => {
    const sql = vi.fn() as unknown as Sql;
    await updateTemplateService(sql, row.id, row.tenant_id, {}, undefined, undefined, { stampGridRows: 3 });
    expect(updateTemplate).toHaveBeenCalledWith(sql, row.id, expect.objectContaining({
      settings: { stampGridRows: 3, _stampCapacityRefresh: { version: expect.any(String), cursor: null } },
    }));
    expect(sql).not.toHaveBeenCalled();
  });

  it('strips caller-supplied private jobs from settings', async () => {
    await updateTemplateService({} as Sql, row.id, row.tenant_id, {}, undefined, undefined, {
      stampGridRows: 2, _stampCapacityRefresh: { version: 'injected', cursor: null },
    });
    expect(updateTemplate).toHaveBeenCalledWith(expect.anything(), row.id, { settings: { stampGridRows: 2 } });
  });

  it('does not enqueue unchanged capacities', async () => {
    await updateTemplateService({} as Sql, row.id, row.tenant_id, {}, undefined, undefined, { stampGridRows: 2 });
    expect(updateTemplate).toHaveBeenCalledWith(expect.anything(), row.id, { settings: { stampGridRows: 2 } });
  });
});
