import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/shared/db/client';
import type { TemplatesRow } from '../db/templates';
import * as db from '../db/stampCapacityRefresh';
import * as values from '@/modules/pass-templates/services/passValueService';
import { createStampCapacityRefresh, refreshStampCapacityBatch, sweepStampCapacityRefreshes } from './stampCapacityRefresh';
import { ensureStampTemplateTextCompatibility } from '@/modules/pass-templates/services/passTemplateSync';
vi.mock('@/modules/pass-templates/services/passTemplateSync', () => ({ ensureStampTemplateTextCompatibility: vi.fn() }));

vi.mock('../db/stampCapacityRefresh', () => ({
  readStampCapacityRefresh: vi.fn(),
  listStampCapacityRefreshHolders: vi.fn(),
  advanceStampCapacityRefresh: vi.fn(),
  repairStaleStampCapacityRefresh: vi.fn(),
  listPendingStampCapacityRefreshes: vi.fn(),
}));
vi.mock('@/modules/pass-templates/services/passValueService', () => ({
  replayPassRuntimeState: vi.fn(),
  syncValuesToPasscreator: vi.fn(),
}));

const sql = {} as Sql;
const template = {
  id: 'template', tenant_id: 'tenant', card_type: 'stamp_card', status: 'published',
  settings: { stampGridRows: 2, language: 'en', leftField: 'stampCount' },
} as unknown as TemplatesRow;
const job = { version: 'version', cursor: null as string | null };
const snapshot = { metrics: { stampCount: 29 } };

beforeEach(() => {
  vi.resetAllMocks();
  let persistedCursor: string | null = null;
  vi.mocked(db.readStampCapacityRefresh).mockImplementation(async () => ({ template, job: { ...job, cursor: persistedCursor } }));
  vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([]);
  vi.mocked(db.advanceStampCapacityRefresh).mockImplementation(async (_sql, _templateId, _version, cursor) => {
    persistedCursor = cursor;
    return true;
  });
  vi.mocked(values.replayPassRuntimeState).mockResolvedValue({ snapshot } as never);
  vi.mocked(values.syncValuesToPasscreator).mockResolvedValue({ verified: true, degraded: false } as never);
});

describe('stamp capacity refresh', () => {
  it('marks only a capacity change on an already published stamp card', () => {
    expect(createStampCapacityRefresh(template, { stampGridRows: 3 }, undefined, undefined)).toEqual({
      version: expect.any(String), cursor: null,
    });
    expect(createStampCapacityRefresh(template, { stampGridRows: 2 }, undefined, undefined)).toBeNull();
    expect(createStampCapacityRefresh({ ...template, status: 'draft' }, { stampGridRows: 3 }, undefined, 'published')).toBeNull();
    expect(createStampCapacityRefresh({ ...template, card_type: 'multipass' }, { stampGridRows: 3 }, undefined, undefined)).toBeNull();
    expect(createStampCapacityRefresh(template, { stampGridRows: 3 }, undefined, 'abandoned')).toBeNull();
    expect(createStampCapacityRefresh(template, { stampGridRows: 3 }, 'gift_card', undefined)).toBeNull();
  });

  it('treats a missing stored row count as unconfigured capacity', () => {
    const legacy = { ...template, settings: {} };
    expect(createStampCapacityRefresh(legacy, { stampGridRows: 3 }, undefined, undefined)).not.toBeNull();
    expect(createStampCapacityRefresh(legacy, { stampGridRows: 4 }, undefined, undefined)).not.toBeNull();
  });

  it('refreshes one bounded page using current runtime state and latest capacity', async () => {
    vi.mocked(db.readStampCapacityRefresh)
      .mockResolvedValueOnce({ template, job })
      .mockResolvedValueOnce({ template, job })
      .mockResolvedValueOnce({ template, job: { ...job, cursor: 'a' } });
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([
      { id: 'a', pass_identifier: 'pass-a' }, { id: 'b', pass_identifier: 'pass-b' },
    ]);
    await refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id, limit: 2 });
    expect(db.listStampCapacityRefreshHolders).toHaveBeenCalledWith(sql, template.id, null, 2);
    expect(values.replayPassRuntimeState).toHaveBeenCalledWith(sql, 'a');
    expect(values.syncValuesToPasscreator).toHaveBeenCalledWith(expect.objectContaining({
      passIdentifier: 'pass-a', snapshot, stampGridRows: 2, cardType: 'stamp_card', language: 'en',
      boundFieldKeys: ['stampCount', undefined],
    }));
    expect(db.advanceStampCapacityRefresh).toHaveBeenLastCalledWith(sql, template.id, 'version', 'b', 'a');
  });

  it('upgrades definitions before pushing and retains unverified updates for retry', async () => {
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([{ id: 'a', pass_identifier: 'pass-a' }]);
    vi.mocked(values.syncValuesToPasscreator).mockResolvedValueOnce({ verified: false, degraded: false } as never);
    await expect(refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id })).rejects.toThrow();
    expect(ensureStampTemplateTextCompatibility).toHaveBeenCalled();
    expect(db.advanceStampCapacityRefresh).not.toHaveBeenCalled();
  });

  it('passes missing capacity through without inventing three rows', async () => {
    vi.mocked(db.readStampCapacityRefresh).mockResolvedValue({ template: { ...template, settings: {} }, job });
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([{ id: 'a', pass_identifier: 'pass-a' }]);
    await refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id });
    expect(values.syncValuesToPasscreator).toHaveBeenCalledWith(expect.objectContaining({ stampGridRows: undefined }));
  });

  it('retains the failed holder for retry and checkpoints only successful holders', async () => {
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([
      { id: 'a', pass_identifier: 'pass-a' }, { id: 'b', pass_identifier: 'pass-b' },
      { id: 'c', pass_identifier: 'pass-c' },
    ]);
    vi.mocked(db.readStampCapacityRefresh)
      .mockResolvedValueOnce({ template, job })
      .mockResolvedValueOnce({ template, job })
      .mockResolvedValueOnce({ template, job: { ...job, cursor: 'a' } });
    vi.mocked(values.syncValuesToPasscreator).mockResolvedValueOnce({ verified: true, degraded: false } as never).mockRejectedValueOnce(new Error('upstream'));
    await expect(refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id }))
      .rejects.toThrow('upstream');
    expect(db.advanceStampCapacityRefresh).toHaveBeenCalledTimes(1);
    expect(db.advanceStampCapacityRefresh).toHaveBeenCalledWith(sql, template.id, 'version', 'a', null);
    expect(values.replayPassRuntimeState).toHaveBeenCalledTimes(2);
  });

  it('stops an obsolete batch when another save replaces its generation', async () => {
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([
      { id: 'a', pass_identifier: 'pass-a' }, { id: 'b', pass_identifier: 'pass-b' },
    ]);
    vi.mocked(db.advanceStampCapacityRefresh).mockResolvedValue(false);
    await refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id });
    expect(values.syncValuesToPasscreator).toHaveBeenCalledTimes(1);
  });

  it('rejects a degraded upstream success instead of checkpointing it', async () => {
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([{ id: 'a', pass_identifier: 'pass-a' }]);
    vi.mocked(values.syncValuesToPasscreator).mockResolvedValueOnce({ verified: true, degraded: true } as never);
    await expect(refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id })).rejects.toThrow();
    expect(db.advanceStampCapacityRefresh).not.toHaveBeenCalled();
  });

  it.each([
    ['verified', 'completed'], ['unverified', 'completed'], ['thrown', 'completed'],
    ['verified', 'pending'], ['unverified', 'pending'], ['thrown', 'pending'],
    ['verified', 'cursor'], ['unverified', 'cursor'], ['thrown', 'cursor'],
  ] as const)(
    'repairs a %s stale push after concurrent %s work', async (outcome, concurrent) => {
      let pending: { version: string; cursor: string | null } | null = { ...job };
      const newerTemplate = { ...template, settings: { ...template.settings, stampGridRows: 4 } };
      vi.mocked(db.readStampCapacityRefresh).mockImplementation(async () => pending
        ? { template: newerTemplate, job: pending } : null);
      vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([{ id: 'a', pass_identifier: 'pass-a' }]);
      vi.mocked(values.syncValuesToPasscreator).mockImplementationOnce(async () => {
        // Concurrent work can finish or move its checkpoint while the old PATCH is in flight.
        pending = concurrent === 'completed' ? null
          : { version: concurrent === 'cursor' ? job.version : 'newer', cursor: 'advanced' };
        if (outcome === 'thrown') throw new Error('response lost after remote apply');
        return { verified: outcome === 'verified', degraded: false } as never;
      });
      vi.mocked(db.advanceStampCapacityRefresh).mockResolvedValue(false);
      vi.mocked(db.repairStaleStampCapacityRefresh).mockImplementation(async () => {
        pending = { version: 'repair', cursor: null };
      });
      const run = refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id });
      if (outcome === 'verified') await run;
      else await expect(run).rejects.toThrow();
      expect(db.repairStaleStampCapacityRefresh).toHaveBeenCalledWith(sql, template.id, job.version, null);
      expect(pending).toEqual({ version: 'repair', cursor: null });
      expect(newerTemplate.settings.stampGridRows).toBe(4);
    },
  );

  it('requests atomic repair on a cursor-only CAS loss after pushing', async () => {
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([{ id: 'a', pass_identifier: 'pass-a' }]);
    vi.mocked(db.advanceStampCapacityRefresh).mockResolvedValue(false);
    await refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id });
    expect(db.repairStaleStampCapacityRefresh).toHaveBeenCalledWith(sql, template.id, job.version, null);
  });

  it('does not reset work when replay fails before any push', async () => {
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([{ id: 'a', pass_identifier: 'pass-a' }]);
    vi.mocked(values.replayPassRuntimeState).mockRejectedValueOnce(new Error('replay failed'));
    await expect(refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id })).rejects.toThrow('replay failed');
    expect(db.repairStaleStampCapacityRefresh).not.toHaveBeenCalled();
  });

  it('keeps sweep work bounded and continues after one template fails', async () => {
    vi.mocked(db.listPendingStampCapacityRefreshes).mockResolvedValue(['broken', 'healthy']);
    vi.mocked(db.readStampCapacityRefresh).mockRejectedValueOnce(new Error('db unavailable'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await sweepStampCapacityRefreshes({ sql, env: {} as never, templateLimit: 999 }))
        .toEqual({ processed: 1, failed: 1 });
      expect(db.listPendingStampCapacityRefreshes).toHaveBeenCalledWith(sql, 5);
      expect(db.readStampCapacityRefresh).toHaveBeenCalledWith(sql, 'healthy');
    } finally {
      warning.mockRestore();
    }
  });

  it('stops before pushing when another worker advances the cursor', async () => {
    vi.mocked(db.listStampCapacityRefreshHolders).mockResolvedValue([{ id: 'a', pass_identifier: 'pass-a' }]);
    vi.mocked(db.readStampCapacityRefresh)
      .mockResolvedValueOnce({ template, job })
      .mockResolvedValueOnce({ template, job: { ...job, cursor: 'other-holder' } });
    await refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id });
    expect(values.syncValuesToPasscreator).not.toHaveBeenCalled();
    expect(db.advanceStampCapacityRefresh).not.toHaveBeenCalled();
  });

  it('clears a finished job and ignores unpublished or non-stamp templates', async () => {
    await refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id });
    expect(db.advanceStampCapacityRefresh).toHaveBeenCalledWith(sql, template.id, 'version', null, null);
    vi.clearAllMocks();
    vi.mocked(db.readStampCapacityRefresh).mockResolvedValue({ template: { ...template, status: 'draft' }, job });
    await refreshStampCapacityBatch({ sql, env: {} as never, templateId: template.id });
    expect(values.syncValuesToPasscreator).not.toHaveBeenCalled();
  });
});
