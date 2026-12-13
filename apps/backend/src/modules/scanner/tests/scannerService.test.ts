import { describe, it, expect, vi } from 'vitest';

vi.mock('../db/lookup', () => ({ findHolderBySerialTenantScoped: vi.fn() }));
vi.mock('@/modules/pass-templates/db/passEvents', () => ({ listCompletePassEvents: vi.fn(async () => []) }));
vi.mock('@/modules/pass-templates/services/passValueService', () => ({ applyPassEvent: vi.fn() }));
vi.mock('@/modules/stamp-images/db/stampImages', () => ({ findUploadedStampImage: vi.fn() }));
vi.mock('@/shared/lib/passcreator', () => ({ updatePassBackground: vi.fn() }));

import { applyOperation, applyPassBackground, lastVisitAtFromEvents, lookupBySerial } from '../services/scannerService';
import { computeScannerDeltas } from '@saome/shared/logic/scannerActions';
import { findHolderBySerialTenantScoped } from '../db/lookup';
import { findUploadedStampImage } from '@/modules/stamp-images/db/stampImages';
import { updatePassBackground } from '@/shared/lib/passcreator';
import { NotFoundError, ValidationError } from '@/shared/lib/saomeError';
import { applyPassEvent } from '@/modules/pass-templates/services/passValueService';

const metrics = {giftPoints:0,pointsBalance:10,carryoverBalance:0,spendAccumulated:100,visitCount:1,stampCount:10,stampRewardsRedeemed:0,stampBalance:0,rewardBalance:0,multipassBalance:0,cashbackBalance:0};
const snap = { metrics, expiryDate:null };

const stampJoin = {
  holder: {
    id: 'h1', template_id: 't1', name: 'Wang', phone_country_code: null, phone_number: null,
    email: null, birthday: null, pass_identifier: 'p1', barcode_value: 'S1', currency: 'ZAR',
    pass_values_snapshot: snap,
  },
  template: {
    id: 't1', tenant_id: 'tenant-1', status: 'published', name: 'Stamp', card_type: 'stamp_card',
    settings: { stampGridRows: 2, stampAccrualMode: 'per_spend', stampsPerSpendAmount: 100, stampsPerSpendStamps: 1,
      rewardType: 'percent_off', rewardValue: 50, maxDiscountAmount: 20, currency: 'ZAR' },
    created_at: '', updated_at: '', expires_at: null, passcreator_template_id: null,
  },
} as never;

describe('scanner backend semantics', () => {
  it('lastVisitAt picks latest visitCount delta', () => {
    const at = lastVisitAtFromEvents([
      {event_type:'registered', payload:{}, occurred_at:'2026-12-01T00:00:00Z'},
      {event_type:'metric_delta', payload:{metric:'visitCount',delta:1}, occurred_at:'2026-12-10T00:00:00Z'},
      {event_type:'metric_delta', payload:{metric:'spendAccumulated',delta:100}, occurred_at:'2026-12-10T01:00:00Z'},
    ] as never);
    expect(at).toBe('2026-12-10T00:00:00.000Z');
  });
  it('23h59m visit not counted, 24h counted (via shared logic used by service)', () => {
    const base = {cardType:'reward_card' as const, settings:{earningMode:'based_on_visits' as const, rewardTiers:[{name:'t',threshold:0,pointsPerVisit:5}]}, snapshot:snap, kind:'visit' as const};
    expect(computeScannerDeltas({...base,lastVisitAt:'2026-12-10T00:00:00Z',now:'2026-12-10T23:59:00Z'})).toMatchObject({ok:true,visitCounted:false,deltas:[]});
    expect(computeScannerDeltas({...base,lastVisitAt:'2026-12-10T00:00:00Z',now:'2026-12-11T00:00:00Z'})).toMatchObject({ok:true,visitCounted:true});
  });

  it('lookupBySerial returns the stamp mode, reward config and available rewards', async () => {
    vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce(stampJoin);
    const res = await lookupBySerial({} as never, 'S1', 'tenant-1');
    expect(res.stampAccrualMode).toBe('per_spend');
    expect(res.stampReward).toEqual({ rewardType: 'percent_off', rewardValue: 50, maxDiscountAmount: 20 });
    expect(res.availableStampRewards).toBe(1);
    expect(res.currency).toBe('ZAR');
  });

  it('lookupBySerial keeps other card types free of stamp fields', async () => {
    vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce({
      ...(stampJoin as object),
      template: { ...(stampJoin as { template: object }).template, card_type: 'reward_card' },
    } as never);
    const res = await lookupBySerial({} as never, 'S1', 'tenant-1');
    expect(res.stampAccrualMode).toBeNull();
  });

  it('lookupBySerial exposes the stamp icon and the cache-busted strip URL', async () => {
    vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce({
      ...(stampJoin as object),
      template: {
        ...(stampJoin as { template: object }).template,
        settings: {
          ...(stampJoin as { template: { settings: object } }).template.settings,
          stampIconId: 'fire', textColor: '112233', backgroundColor: '#ffffff',
        },
      },
    } as never);
    vi.mocked(findUploadedStampImage).mockResolvedValueOnce({
      byteHash: 'abcdef1234567890',
    } as never);
    const res = await lookupBySerial({} as never, 'S1', 'tenant-1', 'https://cdn.test');
    expect(res.stampIconId).toBe('fire');
    expect(res.stampIconColor).toBe('#112233');
    expect(res.stampBackgroundImageUrl).toBeNull();
    expect(res.stampBackgroundColor).toBe('#ffffff');
    // stampCount=10 on a 2x5 grid -> full card -> fillCount 10, clamped to the cap.
    expect(res.stampBackgroundUrl).toBe(
      'https://cdn.test/api/pass-templates/t1/stamp-image/10?v=abcdef123456',
    );
  });

  it('lookupBySerial returns a null strip URL when no image was uploaded yet', async () => {
    vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce(stampJoin);
    vi.mocked(findUploadedStampImage).mockResolvedValueOnce(null);
    const res = await lookupBySerial({} as never, 'S1', 'tenant-1');
    expect(res.stampBackgroundUrl).toBeNull();
  });

  it('applyOperation recomputes reward deltas server-side and writes each delta', async () => {
    vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce(stampJoin);
    let n = 0;
    vi.mocked(applyPassEvent).mockImplementation(async () => {
      n += 1;
      return { eventId: `e${n}`, duplicate: false, snapshot: snap } as never;
    });
    const res = await applyOperation({} as never, {} as never, {
      serial: 'S1', kind: 'stamp_checkout', amount: 100, rewardsToUse: 1,
      idempotencyKey: '00000000-0000-4000-8000-000000000000',
    } as never, 'tenant-1');
    expect(res.appliedDeltas).toEqual(expect.arrayContaining([
      { metric: 'spendAccumulated', delta: 100 },
      { metric: 'stampRewardsRedeemed', delta: 1 },
      { metric: 'stampBalance', delta: 30 },
    ]));
    expect(applyPassEvent).toHaveBeenCalledTimes(res.appliedDeltas.length);
  });

  it('applyOperation syncs the Wallet pass after each delta (per-pass update)', async () => {
    vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce(stampJoin);
    vi.mocked(applyPassEvent).mockClear();
    vi.mocked(applyPassEvent).mockImplementation(async () => (
      { eventId: 'e1', duplicate: false, snapshot: snap } as never
    ));
    const env = { PASS_CREATOR_API_KEY: 'k' } as never;
    await applyOperation({} as never, env, {
      serial: 'S1', kind: 'stamp', stamps: 1,
      idempotencyKey: '00000000-0000-4000-8000-000000000001',
    } as never, 'tenant-1');
    const arg = vi.mocked(applyPassEvent).mock.calls[0][0] as unknown as {
      sync?: { env: unknown; passIdentifier: string; cardType: string; stampGridRows?: number };
    };
    expect(arg.sync).toMatchObject({
      env,
      passIdentifier: 'p1',
      cardType: 'stamp_card',
      stampGridRows: 2,
    });
  });

  it('applyOperation omits the sync target when the holder has no Passcreator identifier', async () => {
    vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce({
      ...(stampJoin as object),
      holder: { ...(stampJoin as { holder: object }).holder, pass_identifier: null },
    } as never);
    vi.mocked(applyPassEvent).mockClear();
    vi.mocked(applyPassEvent).mockImplementation(async () => (
      { eventId: 'e1', duplicate: false, snapshot: snap } as never
    ));
    await applyOperation({} as never, {} as never, {
      serial: 'S1', kind: 'stamp', stamps: 1,
      idempotencyKey: '00000000-0000-4000-8000-000000000002',
    } as never, 'tenant-1');
    const arg = vi.mocked(applyPassEvent).mock.calls[0][0] as unknown as { sync?: unknown };
    expect(arg.sync).toBeUndefined();
  });

  describe('applyPassBackground', () => {
    const env = { R2_PUBLIC_URL: 'https://cdn.test' } as never;
    const req = { serial: 'S1', fillCount: 3 } as never;

    it('sets the per-pass background to the uploaded image URL', async () => {
      vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce(stampJoin);
      vi.mocked(findUploadedStampImage).mockResolvedValueOnce({ byteHash: 'abcdef1234567890' } as never);
      vi.mocked(updatePassBackground).mockResolvedValueOnce(true);

      const res = await applyPassBackground({} as never, env, req, 'tenant-1');

      expect(res).toEqual({
        passHolderId: 'h1',
        urlToBackground: expect.stringMatching(
          /^https:\/\/cdn\.test\/api\/pass-templates\/t1\/stamp-image\/3\?v=abcdef123456-\d+-\d+$/,
        ),
      });
      expect(updatePassBackground).toHaveBeenCalledWith(env, 'p1', res.urlToBackground);
    });

    it('produces a different URL on every set even when the bytes are unchanged (regression 2026-12-14)', async () => {
      // Root cause of the unstamp regression: the cache-bust token used to be
      // the byteHash alone, so re-setting the same image produced the same URL
      // and Passcreator kept serving the wrong bytes it had cached under it.
      vi.mocked(findHolderBySerialTenantScoped).mockResolvedValue(stampJoin);
      vi.mocked(findUploadedStampImage).mockResolvedValue({ byteHash: 'abcdef1234567890' } as never);
      vi.mocked(updatePassBackground).mockResolvedValue(true);

      const first = await applyPassBackground({} as never, env, req, 'tenant-1');
      const second = await applyPassBackground({} as never, env, req, 'tenant-1');

      expect(first.urlToBackground).toContain('/stamp-image/3?v=abcdef123456-');
      expect(second.urlToBackground).not.toBe(first.urlToBackground);
    });

    it('rejects when the strip image was never uploaded (no empty URL on the pass)', async () => {
      vi.mocked(updatePassBackground).mockClear();
      vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce(stampJoin);
      vi.mocked(findUploadedStampImage).mockResolvedValueOnce(null);
      await expect(applyPassBackground({} as never, env, req, 'tenant-1'))
        .rejects.toBeInstanceOf(ValidationError);
      expect(updatePassBackground).not.toHaveBeenCalled();
    });

    it('rejects when the holder has no Passcreator identifier', async () => {
      vi.mocked(findHolderBySerialTenantScoped).mockResolvedValueOnce({
        ...(stampJoin as object),
        holder: { ...(stampJoin as { holder: object }).holder, pass_identifier: null },
      } as never);
      await expect(applyPassBackground({} as never, env, req, 'tenant-1'))
        .rejects.toBeInstanceOf(NotFoundError);
    });
  });
});
