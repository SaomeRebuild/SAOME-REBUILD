import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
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
      currency:'TWD', stampGridRows:null, stampAccrualMode:null, stampReward:null, availableStampRewards:0, description:null, backFields:[{label:'Discount', value:'VIP 95'}],
      snapshot:{ metrics:{giftPoints:0,pointsBalance:10,carryoverBalance:0,spendAccumulated:100,visitCount:1,stampCount:0,stampRewardsRedeemed:0,stampBalance:0,rewardBalance:0,multipassBalance:0,cashbackBalance:0}, expiryDate:null },
      lastVisitAt:null, earnRule:{kind:'reward-per-spend',estimatedPoints:null,tierPercent:null,label:''}, recentEvents:[],
    })),
    operate: vi.fn(async () => ({ passHolderId:'h1', kind:'checkout', duplicate:false, visitCounted:true, appliedDeltas:[], eventIds:[], snapshot:{ metrics:{giftPoints:0,pointsBalance:15,carryoverBalance:0,spendAccumulated:200,visitCount:2,stampCount:0,stampRewardsRedeemed:0,stampBalance:0,rewardBalance:0,multipassBalance:0,cashbackBalance:0}, expiryDate:null } })),
  },
}));

vi.mock('./CameraScanModal/CameraScanModal', () => ({
  CameraScanModal: ({ open, onSerial }: { open: boolean; onSerial: (s: string) => void }) =>
    open ? (
      <button type="button" data-testid="mock-scan-success" onClick={() => onSerial('PASS-SERIAL-123')}>
        mock scan success
      </button>
    ) : null,
}));

import { ScannerWorkspace } from './ScannerWorkspace';
import { TOOLS } from '../TenantToolbar/TenantToolbar';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { scannerService } from '@/services/scannerService';

afterEach(() => {
  cleanup();
  vi.mocked(scannerService.lookup).mockClear();
});

describe('ScannerWorkspace', () => {
  it('renders scan-first empty state with disabled operations', () => {
    render(<MemoryRouter><ScannerWorkspace /></MemoryRouter>);
    expect(screen.getByRole('button', { name: /掃描卡片|Scan pass/i })).toBeInTheDocument();
    expect(screen.getAllByText(/尚未掃描|Not scanned yet/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/先掃描才能操作|Scan first/i)).toBeInTheDocument();
  });
  it('scan success fills #scanner-manual and auto-looks-up the pass', async () => {
    render(<MemoryRouter><ScannerWorkspace /></MemoryRouter>);
    const input = document.querySelector<HTMLInputElement>('#scanner-manual');
    expect(input).not.toBeNull();
    expect(input?.value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: /掃描卡片|Scan pass/i }));
    fireEvent.click(screen.getByTestId('mock-scan-success'));

    await waitFor(() => expect(input?.value).toBe('PASS-SERIAL-123'));
    expect(scannerService.lookup).toHaveBeenCalledWith('PASS-SERIAL-123');
    await waitFor(() => expect(screen.getByText('Wang')).toBeInTheDocument());
  });

  it('keeps scanned value in #scanner-manual when lookup is not found', async () => {
    vi.mocked(scannerService.lookup).mockRejectedValueOnce(new Error('scanner.error.notFound'));
    render(<MemoryRouter><ScannerWorkspace /></MemoryRouter>);
    const input = document.querySelector<HTMLInputElement>('#scanner-manual');

    fireEvent.click(screen.getByRole('button', { name: /掃描卡片|Scan pass/i }));
    fireEvent.click(screen.getByTestId('mock-scan-success'));

    await waitFor(() => expect(input?.value).toBe('PASS-SERIAL-123'));
    await waitFor(() => expect(screen.getAllByText(/找不到|Not found/i).length).toBeGreaterThan(0));
    expect(input?.value).toBe('PASS-SERIAL-123');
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
