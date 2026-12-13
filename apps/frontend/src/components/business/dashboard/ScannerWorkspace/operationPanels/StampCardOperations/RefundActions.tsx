import { useTranslation } from 'react-i18next';
import type { ScannerSubmitResult } from '../../ScannerWorkspace.types';
import type { PaymentMethod } from './StampCardOperations.hooks';

/** Cash / card refund buttons for the amount entered above. */
export function RefundActions({ submitting, disabled, onRefund }: {
  submitting: boolean;
  disabled: boolean;
  onRefund: (method: PaymentMethod) => Promise<ScannerSubmitResult>;
}) {
  const { t } = useTranslation('scanner');
  return (
    <div className="grid grid-cols-2 gap-2">
      <button type="button" disabled={submitting || disabled} onClick={() => void onRefund('cash')}
        className="min-h-12 rounded-md border bg-background px-3 text-sm font-medium hover:bg-muted disabled:opacity-40">
        {t('cashRefund')}
      </button>
      <button type="button" disabled={submitting || disabled} onClick={() => void onRefund('card')}
        className="min-h-12 rounded-md border bg-background px-3 text-sm font-medium hover:bg-muted disabled:opacity-40">
        {t('cardRefund')}
      </button>
    </div>
  );
}
