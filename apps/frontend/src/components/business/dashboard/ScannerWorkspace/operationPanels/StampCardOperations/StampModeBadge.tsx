import { useTranslation } from 'react-i18next';

/** Shows which accrual mode the stamp card uses (stamp / visit / spend). */
export function StampModeBadge({ mode }: { mode: 'per_stamp' | 'per_visit' | 'per_spend' | null }) {
  const { t } = useTranslation('scanner');
  if (!mode) return null;
  const label = mode === 'per_visit' ? t('stampMode.perVisit') : mode === 'per_spend' ? t('stampMode.perSpend') : t('stampMode.perStamp');
  return (
    <div className="mb-4 flex items-center gap-2">
      <span className="text-sm text-muted-foreground">{t('stampMode.label')}</span>
      <span className="rounded-full bg-primary/10 px-3 py-1 text-sm font-medium text-primary">{label}</span>
    </div>
  );
}
