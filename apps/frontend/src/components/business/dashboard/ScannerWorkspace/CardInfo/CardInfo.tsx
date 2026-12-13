import { useTranslation } from 'react-i18next';
import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';
import { StampModeBadge } from '../operationPanels/StampCardOperations/StampModeBadge';

export function CardInfo({ data }: { data: ScannerLookupResponse | null }) {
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
      {data.cardType === 'stamp_card' && <StampModeBadge mode={data.stampAccrualMode} />}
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
