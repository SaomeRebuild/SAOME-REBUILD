import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScanBarcode } from 'lucide-react';
import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';
import { computeScannerDeltas, isVisitCounted } from '@saome/shared/logic/scannerActions';
import { useScannerLookup, useScannerOperation } from './ScannerWorkspace.hooks';
import { CameraScanModal } from './CameraScanModal/CameraScanModal';
import type { ScannerOperationDraft } from './ScannerWorkspace.types';

function birthdayThisMonth(b: string | null): boolean {
  if (!b) return false;
  const d = new Date(b);
  return !Number.isNaN(d.getTime()) && d.getMonth() === new Date().getMonth();
}

function CustomerCard({ data }: { data: ScannerLookupResponse | null }) {
  const { t } = useTranslation('scanner');
  return (
    <section className="rounded-lg border border-border bg-card p-6 shadow-[var(--shadow-lifted)]" aria-label={t('customerTitle')}>
      <h3 className="mb-4 text-lg font-semibold text-card-foreground">{t('customerTitle')}</h3>
      {!data ? <p className="text-sm text-muted-foreground">{t('emptyCustomer')}</p> : (
        <dl className="space-y-3 text-sm">
          <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">{t('name')}</dt><dd className="font-medium">{data.holder.name || t('notProvided')}</dd></div>
          <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">{t('phone')}</dt><dd>{[data.holder.phoneCountryCode, data.holder.phoneNumber].filter(Boolean).join(' ') || t('notProvided')}</dd></div>
          <div className="flex items-start justify-between gap-4"><dt className="text-muted-foreground">{t('email')}</dt><dd className="break-all text-right">{data.holder.email || t('notProvided')}</dd></div>
          <div className="flex items-center justify-between gap-4"><dt className="text-muted-foreground">{t('birthday')}</dt><dd className="flex items-center gap-2">{data.holder.birthday || t('notProvided')}{birthdayThisMonth(data.holder.birthday) && <span className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">{t('birthdayThisMonth')}</span>}</dd></div>
        </dl>
      )}
    </section>
  );
}

function CardInfo({ data }: { data: ScannerLookupResponse | null }) {
  const { t } = useTranslation('scanner');
  if (!data) return (
    <section className="rounded-lg border border-border bg-card p-6 shadow-[var(--shadow-lifted)]" aria-label={t('cardTitle')}>
      <h3 className="mb-4 text-lg font-semibold">{t('cardTitle')}</h3><p className="text-sm text-muted-foreground">{t('emptyCard')}</p>
    </section>
  );
  const m = data.snapshot.metrics;
  const expired = data.snapshot.expiryDate ? new Date(data.snapshot.expiryDate) < new Date(new Date().toDateString()) : false;
  const capacity = data.stampGridRows ? data.stampGridRows * 5 : null;
  const rows: Array<[string, string]> = [
    [t('templateName'), data.templateName], [t('cardType'), data.cardType ?? '—'],
    [t('pointsBalance'), String(m.pointsBalance)], [t('giftPoints'), String(m.giftPoints)],
    [t('spendAccumulated'), String(m.spendAccumulated)], [t('cashbackBalance'), String(m.cashbackBalance)],
    [t('visitCount'), String(m.visitCount)], [t('stampCount'), capacity ? t('stampCapacity', { count: m.stampCount, capacity }) : String(m.stampCount)],
  ];
  return (
    <section className="rounded-lg border border-border bg-card p-6 shadow-[var(--shadow-lifted)]" aria-label={t('cardTitle')}>
      <h3 className="mb-4 text-lg font-semibold">{t('cardTitle')}</h3>
      {capacity && (
        <div className="mb-4" aria-hidden>
          <div className="flex gap-1">{Array.from({ length: capacity }).map((_, i) => (
            <span key={i} className={`h-4 flex-1 rounded-sm ${i < (m.stampCount % (capacity || 1) || (m.stampCount ? capacity : 0)) ? 'bg-primary' : 'bg-muted'}`} />
          ))}</div>
          {m.stampCount >= capacity && <p className="mt-2 text-sm text-primary">{t('redeemable', { count: Math.floor(m.stampCount / capacity) - m.stampRewardsRedeemed })}</p>}
        </div>
      )}
      <dl className="space-y-3 text-sm">{rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium text-right">{v}</dd></div>
      ))}
      {data.snapshot.expiryDate && <div className="flex justify-between text-sm"><span className="text-muted-foreground">{t('expiryDate')}</span><span className={expired ? 'font-medium text-destructive' : ''}>{data.snapshot.expiryDate}{expired ? ` (${t('expired')})` : ''}</span></div>}
      </dl>
      {data.backFields.length > 0 && (
        <div className="mt-4 border-t pt-4"><h4 className="mb-2 text-sm font-semibold">{t('backFieldsTitle')}</h4>
          {data.backFields.map((f, i) => <p key={i} className="text-sm"><span className="text-muted-foreground">{f.label}：</span>{f.value}</p>)}
        </div>
      )}
    </section>
  );
}

function Recent({ data }: { data: ScannerLookupResponse | null }) {
  const { t } = useTranslation('scanner');
  if (!data || data.recentEvents.length === 0) return null;
  return (
    <section className="rounded-lg border border-border bg-card p-6 shadow-[var(--shadow-lifted)]" aria-label={t('recentTitle')}>
      <h3 className="mb-3 text-lg font-semibold">{t('recentTitle')}</h3>
      <ul className="space-y-2 text-sm">{data.recentEvents.map((e) => (
        <li key={e.id} className="flex justify-between gap-4"><span className="text-muted-foreground">{e.at.slice(0, 16).replace('T', ' ')}</span><span>{e.metric ?? e.type} {e.delta != null ? ` ${e.delta > 0 ? '+' : ''}${e.delta}` : ''}</span></li>
      ))}</ul>
    </section>
  );
}

const OPS: Array<{ kind: ScannerOperationDraft['kind']; needsAmount?: boolean }> = [
  { kind: 'checkout', needsAmount: true }, { kind: 'membership_discount_checkout', needsAmount: true },
  { kind: 'visit' }, { kind: 'stamp' }, { kind: 'redeem_stamp_reward' }, { kind: 'gift_spend' }, { kind: 'manual_adjust', needsAmount: true }, { kind: 'refund', needsAmount: true },
];

function visibleKinds(data: ScannerLookupResponse | null): typeof OPS {
  if (!data) return OPS;
  const ct = data.cardType;
  return OPS.filter((o) => {
    if (o.kind === 'membership_discount_checkout') return ct === 'membership_card';
    if (o.kind === 'checkout') return ct !== 'membership_card' && ct !== 'gift_card';
    if (o.kind === 'gift_spend') return ct === 'gift_card';
    if (o.kind === 'redeem_stamp_reward') return ct === 'stamp_card' || ct === 'multipass';
    return true;
  });
}

export function ScannerWorkspace() {
  const { t } = useTranslation('scanner');
  const lk = useScannerLookup();
  const op = useScannerOperation((res) => lk.applyResult(res, lk.data));
  const [cameraOpen, setCameraOpen] = useState(false);
  const [manual, setManual] = useState('');
  const [sheet, setSheet] = useState<ScannerOperationDraft | null>(null);

  const preview = useMemo(() => {
    if (!lk.data || !sheet) return null;
    return computeScannerDeltas({
      cardType: lk.data.cardType, settings: null, snapshot: lk.data.snapshot,
      kind: sheet.kind, amount: sheet.amount, discountPercent: sheet.discountPercent,
      pointsToSpend: sheet.pointsToSpend, stamps: sheet.stamps,
      lastVisitAt: lk.data.lastVisitAt, now: new Date().toISOString(),
    } as never);
  }, [lk.data, sheet]);

  const visitCountedNow = lk.data ? isVisitCounted(lk.data.lastVisitAt, new Date().toISOString()) : true;

  // Scan success: fill the manual input first (visible/correctable), then lookup immediately.
  // manual is independent state, so a not-found result keeps the scanned value for re-try.
  const handleScannedSerial = (s: string) => {
    setManual(s);
    void lk.lookup(s);
  };

  const submitSheet = async () => {
    if (!sheet || !lk.data) return;
    const res = await op.submit(lk.serial || lk.data.passIdentifier || '', sheet);
    if (res) setSheet(null);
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

          <section className="rounded-lg border border-border bg-card p-6 shadow-[var(--shadow-lifted)]" aria-label={t('operationsTitle')}>
            <h3 className="mb-4 text-lg font-semibold">{t('operationsTitle')}</h3>
            {!lk.data && <p className="mb-3 text-sm text-muted-foreground">{t('scanFirstHint')}</p>}
            <div className="grid grid-cols-2 gap-3">
              {visibleKinds(lk.data).map((o) => (
                <button key={o.kind} type="button" disabled={!lk.data || op.submitting} onClick={() => setSheet({ kind: o.kind, stamps: o.kind === 'stamp' ? 1 : undefined })}
                  className="min-h-12 rounded-md border bg-background px-3 py-3 text-sm font-medium hover:bg-muted disabled:opacity-40">
                  {t(o.kind === 'membership_discount_checkout' ? 'membershipCheckout' : o.kind === 'redeem_stamp_reward' ? 'redeemStamp' : o.kind === 'gift_spend' ? 'giftSpend' : o.kind === 'manual_adjust' ? 'manualAdjust' : o.kind)}
                </button>
              ))}
            </div>
            {lk.data && <p className="mt-3 text-xs text-muted-foreground">{visitCountedNow ? t('visitCounted') : t('visitNotCounted')}</p>}
            {lk.data?.earnRule.kind === 'none' && <p className="mt-2 text-xs text-muted-foreground">{t('noEarnRule')}</p>}
          </section>
        </div>
        <div className="space-y-6">
          <CustomerCard data={lk.data} />
          <CardInfo data={lk.data} />
          <Recent data={lk.data} />
        </div>
      </div>

      <CameraScanModal open={cameraOpen} onClose={() => setCameraOpen(false)} onSerial={handleScannedSerial} />

      {op.toast && <div role="status" className="fixed bottom-24 left-1/2 z-[9999] -translate-x-1/2 rounded-full bg-primary px-5 py-3 text-primary-foreground shadow-lg">{t('successToast')}</div>}
      {op.banner && <div role="alert" className="fixed inset-x-4 top-20 z-[9999] rounded-lg border border-destructive/40 bg-destructive p-4 text-destructive-foreground shadow-lg">{op.banner}</div>}

      {sheet && (
        <div className="fixed inset-0 z-[9999]">
          <div className="absolute inset-0 bg-black/50" onClick={() => setSheet(null)} aria-hidden />
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl bg-card p-6 sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl" role="dialog" aria-modal="true">
            <h3 className="mb-4 text-lg font-semibold">{t(sheet.kind === 'membership_discount_checkout' ? 'membershipCheckout' : sheet.kind === 'redeem_stamp_reward' ? 'redeemStamp' : sheet.kind === 'gift_spend' ? 'giftSpend' : sheet.kind === 'manual_adjust' ? 'manualAdjust' : sheet.kind)}</h3>
            <div className="space-y-4">
              {(sheet.kind === 'checkout' || sheet.kind === 'membership_discount_checkout') && (
                <label className="block text-sm">{t('amount')}<input type="number" inputMode="decimal" min="0" value={sheet.amount ?? ''} onChange={(e) => setSheet({ ...sheet, amount: Number(e.target.value) || undefined })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
              )}
              {sheet.kind === 'membership_discount_checkout' && (
                <label className="block text-sm">{t('discountPercent')}<input type="number" inputMode="decimal" min="0" max="100" value={sheet.discountPercent ?? ''} onChange={(e) => setSheet({ ...sheet, discountPercent: Number(e.target.value) || undefined })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
              )}
              {sheet.kind === 'gift_spend' && (
                <label className="block text-sm">{t('points')}<input type="number" inputMode="numeric" min="1" value={sheet.pointsToSpend ?? ''} onChange={(e) => setSheet({ ...sheet, pointsToSpend: Number(e.target.value) || undefined })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
              )}
              {sheet.kind === 'stamp' && (
                <label className="block text-sm">{t('stamps')}<input type="number" inputMode="numeric" min="1" value={sheet.stamps ?? 1} onChange={(e) => setSheet({ ...sheet, stamps: Number(e.target.value) || 1 })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
              )}
              {sheet.kind === 'manual_adjust' && (<>
                <label className="block text-sm">{t('metric')}<select value={sheet.metric ?? 'pointsBalance'} onChange={(e) => setSheet({ ...sheet, metric: e.target.value })} style={{ colorScheme: 'light' }} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base text-foreground">
                  {['pointsBalance','giftPoints','cashbackBalance','spendAccumulated','stampCount','visitCount'].map((m) => <option key={m} value={m} style={{ color: '#000000' }}>{m}</option>)}
                </select></label>
                <label className="block text-sm">{t('delta')}<input type="number" value={sheet.delta ?? ''} onChange={(e) => setSheet({ ...sheet, delta: Number(e.target.value) || undefined })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
                <label className="block text-sm">{t('reason')}<input value={sheet.reason ?? ''} onChange={(e) => setSheet({ ...sheet, reason: e.target.value })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
              </>)}
              {sheet.kind === 'refund' && (<>
                <label className="block text-sm">{t('grossAmount')}<input type="number" inputMode="decimal" min="0" value={sheet.amount ?? ''} onChange={(e) => setSheet({ ...sheet, amount: Number(e.target.value) || undefined })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
                <label className="block text-sm">{t('reason')}<input value={sheet.reason ?? ''} onChange={(e) => setSheet({ ...sheet, reason: e.target.value })} className="mt-1 h-12 w-full rounded-md border bg-background px-3 text-base" /></label>
              </>)}
              {preview?.ok && preview.estimatedPoints > 0 && <p className="text-sm text-primary">{t('estimatedPoints', { points: preview.estimatedPoints })}</p>}
              {sheet.kind === 'visit' && <p className="text-sm text-muted-foreground">{visitCountedNow ? t('visitCounted') : t('visitNotCounted')}</p>}
            </div>
            <div className="mt-6 flex gap-3">
              <button type="button" onClick={() => setSheet(null)} className="h-12 flex-1 rounded-md border hover:bg-muted">{t('cancel')}</button>
              <button type="button" disabled={op.submitting} onClick={() => void submitSheet()} className="h-12 flex-1 rounded-md bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50">{op.submitting ? t('submitting') : t('confirm')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
export default ScannerWorkspace;
