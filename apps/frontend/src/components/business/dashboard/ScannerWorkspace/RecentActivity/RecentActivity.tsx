import { useTranslation } from 'react-i18next';
import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';

export function RecentActivity({ data }: { data: ScannerLookupResponse | null }) {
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
