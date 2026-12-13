import { useTranslation } from 'react-i18next';
import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';

function birthdayThisMonth(b: string | null): boolean {
  if (!b) return false;
  const d = new Date(b);
  return !Number.isNaN(d.getTime()) && d.getMonth() === new Date().getMonth();
}

export function CustomerCard({ data }: { data: ScannerLookupResponse | null }) {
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
