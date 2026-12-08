import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TemplatesRow } from '@/modules/cards/db/templates';
import type { Sql } from '@/shared/db/client';
import { ensureStampTemplateTextCompatibility } from '../services/passTemplateSync';
import { updatePassTemplate } from '@/shared/lib/passcreator';

vi.mock('@/shared/lib/passcreator', () => ({ createPassTemplate: vi.fn(), updatePassTemplate: vi.fn() }));
vi.mock('@/modules/stamp-images/db/stampImages', () => ({ findUploadedStampImage: vi.fn().mockResolvedValue(null) }));

const template = {
  id: 'stamp-template', name: 'Stamp card', card_type: 'stamp_card', passcreator_template_id: 'upstream-id',
  settings: { leftField: 'totalStamps', rightField: 'availableRewards', stampGridRows: 2 },
} as TemplatesRow;
const args = { env: {}, sql: {} as Sql, template, language: 'en' as const, r2PublicUrl: 'https://r2.example.com' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updatePassTemplate).mockResolvedValue({ id: 'upstream-id' });
});

describe('stamp legacy template compatibility', () => {
  it('awaits replacement text definitions before resolving for a value push', async () => {
    let finish!: () => void;
    vi.mocked(updatePassTemplate).mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ id: 'upstream-id' });
    }));
    let resolved = false;
    const pending = ensureStampTemplateTextCompatibility(args).then(() => { resolved = true; });
    await vi.waitFor(() => expect(updatePassTemplate).toHaveBeenCalledOnce());
    expect(resolved).toBe(false);
    const body = vi.mocked(updatePassTemplate).mock.calls[0]![2];
    expect(body.fields.secondaryFields).toEqual([
      expect.objectContaining({ key: 'totalStamps', type: 'text' }),
      expect.objectContaining({ key: 'availableRewards', type: 'text' }),
    ]);
    expect(body.additionalProperties).toContainEqual(expect.objectContaining({ name: 'totalStamps', type: 'text' }));
    finish();
    await pending;
    expect(resolved).toBe(true);
  });

  it('propagates upgrade failures so callers cannot push incompatible values', async () => {
    vi.mocked(updatePassTemplate).mockRejectedValueOnce(new Error('upgrade rejected'));
    await expect(ensureStampTemplateTextCompatibility(args)).rejects.toThrow('upgrade rejected');
  });

  it('skips other card types, unbound stamp fields, and unpublished templates', async () => {
    await ensureStampTemplateTextCompatibility({ ...args, template: { ...template, card_type: 'reward_card' } });
    await ensureStampTemplateTextCompatibility({ ...args, template: { ...template, settings: {} } });
    await ensureStampTemplateTextCompatibility({ ...args, template: { ...template, passcreator_template_id: null } });
    expect(updatePassTemplate).not.toHaveBeenCalled();
  });
});
