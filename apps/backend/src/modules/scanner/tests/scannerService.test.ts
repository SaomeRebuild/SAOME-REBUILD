import { describe, it, expect, vi } from 'vitest';

vi.mock('../db/lookup', () => ({ findHolderBySerialTenantScoped: vi.fn() }));
vi.mock('@/modules/pass-templates/db/passEvents', () => ({ listCompletePassEvents: vi.fn(async () => []) }));
vi.mock('@/modules/pass-templates/services/passValueService', () => ({ applyPassEvent: vi.fn() }));

import { lastVisitAtFromEvents } from '../services/scannerService';
import { computeScannerDeltas } from '@saome/shared/logic/scannerActions';

const snap = { metrics:{giftPoints:0,pointsBalance:10,carryoverBalance:0,spendAccumulated:100,visitCount:1,stampCount:2,stampRewardsRedeemed:0,stampBalance:0,rewardBalance:0,multipassBalance:0,cashbackBalance:0}, expiryDate:null };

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
});
