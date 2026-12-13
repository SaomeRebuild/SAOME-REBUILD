import { useTranslation } from 'react-i18next';
import { formatCurrencyOrFallback } from '@saome/shared/logic/currency';
import { useAuth } from '@/hooks/useAuth';
import type { OperationPanelProps } from '../OperationPanelHost.types';
import type { ScannerSubmitResult } from '../../ScannerWorkspace.types';
import { useStampCardOperations } from './StampCardOperations.hooks';
import { useStampStripRefresh } from './useStampStripRefresh';
import { PaymentSection } from './PaymentSection';
import { RefundActions } from './RefundActions';
import { RewardUseField } from './RewardUseField';
import { StampActions } from './StampActions';

/**
 * Operations panel of a stamp card.
 *
 * Shows the accrual mode, lets staff enter the spend amount and how many
 * rewards to use, simulates a cash / card payment and offers stamp,
 * un-stamp and refund actions. Every number shown is derived from the
 * shared stamp logic the backend recomputes.
 */
export function StampCardOperations({ data, submitting, visitCounted, onSubmit }: OperationPanelProps) {
  const { t } = useTranslation('scanner');
  const { state: authState } = useAuth();
  const s = useStampCardOperations({ data, onSubmit });
  const strip = useStampStripRefresh({ data, accessToken: authState.accessToken ?? null });
  const currency = data.currency === 'ZAR' ? 'ZAR' : 'TWD';

  // Every committed operation refreshes the per-pass strip image. The ledger
  // already committed, so a strip failure never rolls the operation back.
  const runAndRefresh = (action: () => Promise<ScannerSubmitResult>) =>
    action().then((res) => { if (res.ok && res.operation) void strip.refresh(res.operation); return res; });

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{visitCounted ? t('visitCounted') : t('visitNotCounted')}</p>
      {strip.message && (
        <p role="status" className={`text-xs ${strip.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{strip.message}</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          {t('amount')}
          <input type="number" inputMode="decimal" min={0} value={s.amount} onChange={(e) => s.setAmount(e.target.value)}
            className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" />
        </label>
        <RewardUseField value={s.rewardsToUse} available={s.availableRewards} tooMany={s.rewardsTooMany} onChange={s.setRewardsToUse} />
      </div>

      {s.rewardConfigInvalid && <p className="text-sm text-destructive">{t('rewardConfigInvalid')}</p>}

      <PaymentSection
        currency={currency}
        payable={s.payable}
        discount={s.discount}
        excessToBalance={s.excessToBalance}
        method={s.paymentMethod}
        onMethodChange={s.setPaymentMethod}
        paymentLink={s.paymentLink}
        paid={s.paymentPaid}
        onPaid={s.markPaymentPaid}
      />

      <button type="button" disabled={submitting || s.checkoutBlockedReason !== null}
        onClick={() => runAndRefresh(s.submitCheckout)}
        className="min-h-12 w-full rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-40">
        {t('confirmCheckout', { amount: formatCurrencyOrFallback(s.payable, currency) })}
      </button>
      {s.checkoutBlockedReason && (
        <p className="text-xs text-muted-foreground">
          {t(`checkoutBlocked.${s.checkoutBlockedReason}`)}
        </p>
      )}

      <StampActions canStamp={s.canStamp} reason={s.stampDisabledReason} stampCount={data.snapshot.metrics.stampCount}
        submitting={submitting} onStamp={() => runAndRefresh(s.submitStamp)} onUnstamp={() => runAndRefresh(s.submitUnstamp)} />

      <div className="border-t pt-4">
        <p className="mb-2 text-sm text-muted-foreground">{t('refundHint')}</p>
        <RefundActions submitting={submitting} disabled={s.payable <= 0 && !(Number(s.amount) > 0)}
          onRefund={(m) => runAndRefresh(() => s.submitRefund(m))} />
      </div>
    </div>
  );
}
