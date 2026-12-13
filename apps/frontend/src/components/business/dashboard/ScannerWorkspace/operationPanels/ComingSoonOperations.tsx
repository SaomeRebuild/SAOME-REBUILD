import { Construction } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** Placeholder for card types whose operation panel is not built yet. */
export function ComingSoonOperations({ cardType }: { cardType: string | null }) {
  const { t } = useTranslation('scanner');
  return (
    <div className="rounded-lg border border-border bg-background p-6 text-center">
      <Construction size={32} className="mx-auto text-muted-foreground" aria-hidden />
      <p className="mt-3 font-semibold text-foreground">{t('comingSoonTitle')}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        {t('comingSoonBody', { cardType: cardType ? t(`cardTypes.${cardType}`, cardType) : '—' })}
      </p>
    </div>
  );
}
