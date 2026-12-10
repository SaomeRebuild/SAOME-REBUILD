import { describe, it, expect, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@/test/i18n';
import * as useAuthModule from '@/hooks/useAuth';
import * as useThemeModule from '@/hooks/useTheme';
import type { AuthState } from '@/hooks/useAuth';

vi.spyOn(useAuthModule, 'useAuth').mockReturnValue({
  state: { user: { id: 'user-2', email: 'admin@saome.org', role: 'admin' }, loading: false } as unknown as AuthState,
  isAuthenticated: true,
  logout: vi.fn(),
  checkSession: vi.fn(),
} as unknown as ReturnType<typeof useAuthModule.useAuth>);

vi.spyOn(useThemeModule, 'useTheme').mockReturnValue({
  preference: 'dark',
  resolved: 'dark',
  setPreference: vi.fn(),
});

vi.mock('@/services/scannerService', () => ({
  scannerService: {
    lookup: vi.fn(async () => ({
      holder: { id:'h1', name:'Wang', phoneCountryCode:'+886', phoneNumber:'0912', email:'a@b.c', birthday:'1990-12-01' },
      passHolderId:'h1', passIdentifier:'p1', cardType:'reward_card', templateId:'t1', templateName:'Rewards',
      currency:'TWD', stampGridRows:null, description:null, backFields:[{label:'Discount', value:'VIP 95'}],
      snapshot:{ metrics:{giftPoints:0,pointsBalance:10,carryoverBalance:0,spendAccumulated:100,visitCount:1,stampCount:0,stampRewardsRedeemed:0,stampBalance:0,rewardBalance:0,multipassBalance:0,cashbackBalance:0}, expiryDate:null },
      lastVisitAt:null, earnRule:{kind:'reward-per-spend',estimatedPoints:null,tierPercent:null,label:''}, recentEvents:[],
    })),
    operate: vi.fn(async () => ({ passHolderId:'h1', kind:'checkout', duplicate:false, visitCounted:true, appliedDeltas:[], eventIds:[], snapshot:{ metrics:{giftPoints:0,pointsBalance:15,carryoverBalance:0,spendAccumulated:200,visitCount:2,stampCount:0,stampRewardsRedeemed:0,stampBalance:0,rewardBalance:0,multipassBalance:0,cashbackBalance:0}, expiryDate:null } })),
  },
}));

import { ScannerWorkspace } from './ScannerWorkspace';
import { TOOLS } from '../TenantToolbar/TenantToolbar';
import { DashboardShell } from '@/components/layout/DashboardShell';

describe('ScannerWorkspace', () => {
  it('renders scan-first empty state with disabled operations', () => {
    render(<MemoryRouter><ScannerWorkspace /></MemoryRouter>);
    expect(screen.getByRole('button', { name: /掃描卡片|Scan pass/i })).toBeInTheDocument();
    expect(screen.getAllByText(/尚未掃描|Not scanned yet/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/先掃描才能操作|Scan first/i)).toBeInTheDocument();
  });
  it('TOOLS scanner is first with correct href', () => {
    expect(TOOLS[0]).toMatchObject({ id:'scanner', href:'/app/dashboard/scanner' });
  });
  it('FAB hidden on scanner page, visible elsewhere', () => {
    render(<MemoryRouter initialEntries={['/app/dashboard']}><DashboardShell navItems={[]}>x</DashboardShell></MemoryRouter>);
    expect(screen.getByTestId('scanner-fab')).toHaveAttribute('href', '/app/dashboard/scanner');
    cleanup();
    render(<MemoryRouter initialEntries={['/app/dashboard/scanner']}><DashboardShell navItems={[]}>x</DashboardShell></MemoryRouter>);
    expect(screen.queryByTestId('scanner-fab')).not.toBeInTheDocument();
  });
});
