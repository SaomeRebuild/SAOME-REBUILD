import { useTranslation } from 'react-i18next';
import { formatCurrencyOrFallback } from '@saome/shared/logic/currency';
import { useQrCode } from '@/hooks/useQrCode';
import type { PaymentMethod } from './StampCardOperations.hooks';

/** The QR code shown to the customer for a simulated card payment. */
function PaymentQr({ link }: { link: string }) {
  const { t } = useTranslation('scanner');
  const [image, status] = useQrCode(link, '#000000', '#ffffff', 'M');
  if (status === 'failed') return <p className="text-sm text-destructive">{t('paymentQrFailed')}</p>;
  if (status !== 'loaded' || !image) return <div className="h-40 w-40 animate-pulse rounded-md bg-muted" aria-busy="true" />;
  return <img src={image.src} alt={t('paymentQrAlt')} className="h-40 w-40 rounded-md bg-white p-2" />;
}

export interface PaymentSectionProps {
  currency: 'TWD' | 'ZAR';
  payable: number;
  discount: number;
  excessToBalance: number;
  method: PaymentMethod;
  onMethodChange: (m: PaymentMethod) => void;
  paymentLink: string | null;
  paid: boolean;
  onPaid: () => void;
}

/** Cash / card toggle, the simulated payment QR and its success message. */
export function PaymentSection(props: PaymentSectionProps) {
  const { t } = useTranslation('scanner');
  const { currency, payable, discount, excessToBalance, method, onMethodChange, paymentLink, paid, onPaid } = props;
  return (
    <div className="space-y-3 rounded-md border border-border p-4">
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">{t('discountApplied')}</span>
        <span className="font-medium">-{formatCurrencyOrFallback(discount, currency)}</span>
      </div>
      {excessToBalance > 0 && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">{t('excessToBalance')}</span>
          <span className="font-medium text-primary">+{formatCurrencyOrFallback(excessToBalance, currency)}</span>
        </div>
      )}
      <div className="flex items-center justify-between text-base">
        <span className="font-semibold">{t('payable')}</span>
        <span className="font-semibold">{formatCurrencyOrFallback(payable, currency)}</span>
      </div>

      <div className="grid grid-cols-2 gap-2" role="group" aria-label={t('paymentMethod')}>
        {(['cash', 'card'] as const).map((m) => (
          <button key={m} type="button" onClick={() => onMethodChange(m)} aria-pressed={method === m}
            className={`min-h-12 rounded-md border px-3 text-sm font-medium ${method === m ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'}`}>
            {m === 'cash' ? t('cash') : t('card')}
          </button>
        ))}
      </div>

      {method === 'card' && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">{t('cardPaymentHint', { provider: currency === 'ZAR' ? 'Payfast' : 'SAOME' })}</p>
          {paymentLink && <div className="flex justify-center"><PaymentQr link={paymentLink} /></div>}
          {paid ? (
            <p role="status" className="rounded-md bg-primary/10 p-3 text-sm font-medium text-primary">{t('paymentSuccess')}</p>
          ) : (
            <button type="button" disabled={!paymentLink} onClick={onPaid}
              className="h-12 w-full rounded-md border bg-background text-sm font-medium hover:bg-muted disabled:opacity-40">
              {t('simulatePaymentSuccess')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
