import { useTranslation } from 'react-i18next';
import type { ScannerSubmitResult } from '../../ScannerWorkspace.types';

/** Add / remove a stamp by hand. */
export function StampActions({ canStamp, reason, stampCount, submitting, onStamp, onUnstamp }: {
  canStamp: boolean;
  reason: 'invalid_state' | 'no_capacity' | null;
  stampCount: number;
  submitting: boolean;
  onStamp: () => Promise<ScannerSubmitResult>;
  onUnstamp: () => Promise<ScannerSubmitResult>;
}) {
  const { t } = useTranslation('scanner');
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={submitting || !canStamp} onClick={() => void onStamp()}
          className="min-h-12 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40">
          {t('addStamp')}
        </button>
        <button type="button" disabled={submitting || stampCount <= 0} onClick={() => void onUnstamp()}
          className="min-h-12 rounded-md border bg-background px-3 text-sm font-medium hover:bg-muted disabled:opacity-40">
          {t('removeStamp')}
        </button>
      </div>
      {!canStamp && reason && (
        <p className="text-xs text-destructive">{reason === 'no_capacity' ? t('stampDisabled.noCapacity') : t('stampDisabled.invalidState')}</p>
      )}
    </div>
  );
}
