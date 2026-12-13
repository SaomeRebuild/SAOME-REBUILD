import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import '@/test/i18n';
import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';

vi.mock('@/hooks/useQrCode', () => ({
  useQrCode: () => [Object.assign(document.createElement('img'), { src: 'data:image/png;base64,qr' }), 'loaded'],
}));

// The strip refresh reads the access token; the panel tests do not exercise it.
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ state: { accessToken: null } }),
}));

import { StampCardOperations } from './StampCardOperations';
import { StampModeBadge } from './StampModeBadge';

const baseData: ScannerLookupResponse = {
  holder: { id: 'h1', name: 'Wang', phoneCountryCode: null, phoneNumber: null, email: null, birthday: null },
  passHolderId: 'h1',
  passIdentifier: 'p1',
  cardType: 'stamp_card',
  templateId: 't1',
  templateName: 'Stamp',
  currency: 'ZAR',
  stampGridRows: 2,
  stampIconId: null,
  stampIconColor: null,
  stampBackgroundImageUrl: null,
  stampBackgroundColor: null,
  stampBackgroundUrl: null,
  stampAccrualMode: 'per_spend',
  stampReward: { rewardType: 'percent_off', rewardValue: 50, maxDiscountAmount: 20 },
  availableStampRewards: 1,
  description: null,
  backFields: [],
  snapshot: {
    metrics: { giftPoints: 0, pointsBalance: 0, carryoverBalance: 0, spendAccumulated: 0, visitCount: 0, stampCount: 10, stampRewardsRedeemed: 0, stampBalance: 0, rewardBalance: 0, multipassBalance: 0, cashbackBalance: 0 },
    expiryDate: null,
  },
  lastVisitAt: null,
  earnRule: { kind: 'none', estimatedPoints: null, tierPercent: null, label: '' },
  recentEvents: [],
};

function renderPanel(over: Partial<ScannerLookupResponse> = {}, onSubmit = vi.fn(async () => ({ ok: true, operation: null }))) {
  const utils = render(
    <StampCardOperations data={{ ...baseData, ...over }} submitting={false} visitCounted onSubmit={onSubmit} />,
  );
  return { ...utils, onSubmit };
}

describe('StampCardOperations', () => {
  afterEach(cleanup);

  it('shows the accrual mode of the card', () => {
    render(<StampModeBadge mode="per_spend" />);
    expect(screen.getByText(/依消費|Per spend/i)).toBeInTheDocument();
  });

  it('warns in red when the reward count exceeds the available rewards', () => {
    renderPanel();
    const input = screen.getByRole('spinbutton', { name: /使用獎勵|Rewards to use/i });
    fireEvent.change(input, { target: { value: '3' } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.className).toContain('border-destructive');
  });

  it('auto-fills the discount and the payable amount when rewards are used', () => {
    renderPanel();
    fireEvent.change(screen.getByRole('spinbutton', { name: /結帳金額|Checkout amount/i }), { target: { value: '100' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: /使用獎勵|Rewards to use/i }), { target: { value: '1' } });
    // 50% of 100 = 50, capped at 20 -> discount 20, payable 80, excess 30 into balance.
    expect(screen.getByText('-R20')).toBeInTheDocument();
    expect(screen.getByText('R80')).toBeInTheDocument();
    expect(screen.getByText('+R30')).toBeInTheDocument();
  });

  it('submits a stamp_checkout with the entered amount and reward count', () => {
    const { onSubmit } = renderPanel();
    fireEvent.change(screen.getByRole('spinbutton', { name: /結帳金額|Checkout amount/i }), { target: { value: '100' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: /使用獎勵|Rewards to use/i }), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: /確認結帳|Confirm checkout/i }));
    expect(onSubmit).toHaveBeenCalledWith({ kind: 'stamp_checkout', amount: 100, rewardsToUse: 1, paymentMethod: 'cash' });
  });

  it('card payment requires the simulated success before checkout', () => {
    const { onSubmit } = renderPanel();
    fireEvent.change(screen.getByRole('spinbutton', { name: /結帳金額|Checkout amount/i }), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: /^刷卡$|^Card$/i }));
    const confirm = screen.getByRole('button', { name: /確認結帳|Confirm checkout/i });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /模擬付款成功|Simulate payment success/i }));
    expect(screen.getByText(/收款成功|Payment received/i)).toBeInTheDocument();
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: 'card' }));
  });

  it('renders the payment QR for card payment', () => {
    renderPanel();
    fireEvent.change(screen.getByRole('spinbutton', { name: /結帳金額|Checkout amount/i }), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: /^刷卡$|^Card$/i }));
    expect(screen.getByAltText(/付款|Payment/i)).toBeInTheDocument();
  });

  it('stamps and un-stamps by hand', () => {
    const { onSubmit } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /^蓋章$|^Add stamp$/i }));
    expect(onSubmit).toHaveBeenCalledWith({ kind: 'stamp', stamps: 1 });
    fireEvent.click(screen.getByRole('button', { name: /扣章|Remove stamp/i }));
    expect(onSubmit).toHaveBeenCalledWith({ kind: 'unstamp', stamps: 1 });
  });

  it('disables un-stamp when the holder has no stamps', () => {
    renderPanel({
      snapshot: { ...baseData.snapshot, metrics: { ...baseData.snapshot.metrics, stampCount: 0 } },
    });
    expect(screen.getByRole('button', { name: /扣章|Remove stamp/i })).toBeDisabled();
  });

  it('refunds with the chosen method', () => {
    const { onSubmit } = renderPanel();
    fireEvent.change(screen.getByRole('spinbutton', { name: /結帳金額|Checkout amount/i }), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: /現金退款|Cash refund/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'stamp_refund', amount: 100, paymentMethod: 'cash' }));
    fireEvent.click(screen.getByRole('button', { name: /刷卡退款|Card refund/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'stamp_refund', paymentMethod: 'card' }));
  });

  it('explains WHY checkout is disabled instead of silently doing nothing', () => {
    renderPanel();
    // No amount yet.
    expect(screen.getByText(/請先輸入結帳金額|Enter a checkout amount/i)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('spinbutton', { name: /結帳金額|Checkout amount/i }), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: /^刷卡$|^Card$/i }));
    expect(screen.getByText(/請先完成模擬刷卡付款|Complete the simulated card payment/i)).toBeInTheDocument();
  });

  it('refreshes the per-pass strip after a committed operation', async () => {
    const operation = {
      passHolderId: 'h1', kind: 'stamp', duplicate: false, visitCounted: true,
      appliedDeltas: [{ metric: 'stampCount', delta: 1 }], eventIds: ['e1'],
      snapshot: { ...baseData.snapshot, metrics: { ...baseData.snapshot.metrics, stampCount: 3 } },
    };
    const { onSubmit } = renderPanel({}, vi.fn(async () => ({ ok: true, operation } as never)));
    fireEvent.click(screen.getByRole('button', { name: /^蓋章$|^Add stamp$/i }));
    expect(onSubmit).toHaveBeenCalledWith({ kind: 'stamp', stamps: 1 });
    // No access token in the test env -> the strip refresh is a no-op, not a crash.
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/卡片圖樣更新失敗|pass image could not be updated/i)).not.toBeInTheDocument();
  });
});
