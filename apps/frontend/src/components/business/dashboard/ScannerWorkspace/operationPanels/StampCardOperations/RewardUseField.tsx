import { useTranslation } from 'react-i18next';

/** Reward count input; turns red when it exceeds the available rewards. */
export function RewardUseField({ value, available, tooMany, onChange }: {
  value: number;
  available: number;
  tooMany: boolean;
  onChange: (n: number) => void;
}) {
  const { t } = useTranslation('scanner');
  return (
    <label className="block text-sm">
      {t('rewardsToUse')}
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={available}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-invalid={tooMany}
        className={`mt-1 h-12 w-full rounded-md border bg-background px-3 text-base ${tooMany ? 'border-destructive text-destructive' : ''}`}
      />
      <span className={`mt-1 block text-xs ${tooMany ? 'text-destructive' : 'text-muted-foreground'}`}>
        {tooMany ? t('rewardsTooMany', { available }) : t('rewardsAvailable', { available })}
      </span>
    </label>
  );
}
