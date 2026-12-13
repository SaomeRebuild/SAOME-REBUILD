import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScanBarcode } from 'lucide-react';
import { isVisitCounted } from '@saome/shared/logic/scannerActions';
import { useScannerLookup, useScannerOperation } from './ScannerWorkspace.hooks';
import { CameraScanModal } from './CameraScanModal/CameraScanModal';
import { CardInfo } from './CardInfo';
import { CustomerCard } from './CustomerCard';
import { RecentActivity } from './RecentActivity';
import { OperationPanelHost } from './operationPanels';
import type { ScannerOperationDraft, ScannerSubmitResult } from './ScannerWorkspace.types';

/**
 * Staff scanner page.
 *
 * Only composes the sub-folders: customer / card info, the per-card-type
 * operation panel (dispatched by OperationPanelHost) and the camera modal.
 * No card business logic lives here.
 */
export function ScannerWorkspace() {
  const { t } = useTranslation('scanner');
  const lk = useScannerLookup();
  const op = useScannerOperation((res) => lk.applyResult(res, lk.data));
  const [cameraOpen, setCameraOpen] = useState(false);
  const [manual, setManual] = useState('');

  const visitCountedNow = lk.data ? isVisitCounted(lk.data.lastVisitAt, new Date().toISOString()) : true;

  // Scan success: fill the manual input first (visible/correctable), then lookup.
  const handleScannedSerial = (s: string) => {
    setManual(s);
    void lk.lookup(s);
  };

  const submitDraft = async (draft: ScannerOperationDraft): Promise<ScannerSubmitResult> => {
    if (!lk.data) return { ok: false, operation: null };
    const res = await op.submit(lk.serial || lk.data.passIdentifier || '', draft);
    return { ok: res !== null, operation: res };
  };

  return (
    <div className="mx-auto w-full max-w-6xl p-4 md:p-6">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><h2 className="text-2xl font-semibold text-foreground">{t('title')}</h2><p className="text-sm text-muted-foreground">{t('subtitle')}</p></div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void lk.lookup(manual); }}>
          <label className="sr-only" htmlFor="scanner-manual">{t('manualInputLabel')}</label>
          <input id="scanner-manual" value={manual} onChange={(e) => setManual(e.target.value)} placeholder={t('manualInputPlaceholder')} className="h-11 rounded-md border bg-background px-3 text-base" />
          <button type="submit" className="h-11 rounded-md bg-primary px-4 text-primary-foreground hover:opacity-90">{t('manualSubmit')}</button>
        </form>
      </header>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <button type="button" onClick={() => setCameraOpen(true)} className="flex w-full flex-col items-center gap-3 rounded-lg bg-primary p-8 text-primary-foreground shadow-[var(--shadow-lifted)] transition-transform hover:scale-[1.03] active:scale-[0.97]">
            <ScanBarcode size={56} aria-hidden />
            <span className="text-xl font-semibold">{t('scanButton')}</span>
            <span className="text-sm opacity-90">{t('scanHint')}</span>
          </button>

          {lk.loading && <div className="space-y-3" aria-busy="true"><div className="h-24 animate-pulse rounded-lg bg-muted" /><div className="h-24 animate-pulse rounded-lg bg-muted" /></div>}
          {lk.notFound && <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4"><p className="font-semibold text-destructive">{t('notFoundTitle')}</p><p className="text-sm text-destructive">{t('notFoundBody')}</p></div>}
          {lk.error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">{lk.error}</div>}

          <OperationPanelHost data={lk.data} submitting={op.submitting} visitCounted={visitCountedNow} onSubmit={submitDraft} />
        </div>
        <div className="space-y-6">
          <CustomerCard data={lk.data} />
          <CardInfo data={lk.data} />
          <RecentActivity data={lk.data} />
        </div>
      </div>

      <CameraScanModal open={cameraOpen} onClose={() => setCameraOpen(false)} onSerial={handleScannedSerial} />

      {op.toast && <div role="status" className="fixed bottom-24 left-1/2 z-[9999] -translate-x-1/2 rounded-full bg-primary px-5 py-3 text-primary-foreground shadow-lg">{t('successToast')}</div>}
      {op.banner && <div role="alert" className="fixed inset-x-4 top-20 z-[9999] rounded-lg border border-destructive/40 bg-destructive p-4 text-destructive-foreground shadow-lg">{op.banner}</div>}
    </div>
  );
}
export default ScannerWorkspace;
