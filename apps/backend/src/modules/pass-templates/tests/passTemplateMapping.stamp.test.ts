import { describe, expect, it } from 'vitest';
import type { TemplatesRow } from '@/modules/cards/db/templates';
import { mapTemplateToPasscreator } from '../services/passTemplateMapping';

const keys = ['stampsRemaining', 'totalStamps', 'availableRewards'] as const;

describe('stamp template text definitions', () => {
  it.each(keys)('declares %s as text on the face and additional properties', (key) => {
    const template = {
      id: 'stamp-template', name: 'Stamp card', card_type: 'stamp_card',
      settings: { leftField: key, stampGridRows: 2 },
    } as TemplatesRow;
    const body = mapTemplateToPasscreator({ template, language: 'en', r2PublicUrl: 'https://r2.example.com' });
    expect(body.fields.secondaryFields).toContainEqual(expect.objectContaining({ key, type: 'text' }));
    expect(body.additionalProperties).toContainEqual(expect.objectContaining({ name: key, type: 'text' }));
  });
});
