import { useTranslation } from 'react-i18next';
import type { ScannerLookupResponse } from '@saome/shared/schemas/scanner';
import type { ScannerOperationDraft, ScannerSubmitResult } from '../ScannerWorkspace.types';
import { ComingSoonOperations } from './ComingSoonOperations';
import { StampCardOperations } from './StampCardOperations';
import type { OperationPanelProps } from './OperationPanelHost.types';

interface OperationPanelHostProps {
  data: ScannerLookupResponse | null;
  submitting: boolean;
  visitCounted: boolean;
  onSubmit: (draft: ScannerOperationDraft) => Promise<ScannerSubmitResult>;
}

/**
 * Dispatching shell of the operations area.
 *
 * Holds NO card logic: each card type lives in its own folder and gets
 * exactly the props it needs. Unsupported card types see the coming-soon
 * card instead of a half-working generic button grid.
 */
export function OperationPanelHost({ data, submitting, visitCounted, onSubmit }: OperationPanelHostProps) {
  const { t } = useTranslation('scanner');
  return (
    <section className="rounded-lg border border-border bg-card p-6 shadow-[var(--shadow-lifted)]" aria-label={t('operationsTitle')}>
      <h3 className="mb-4 text-lg font-semibold">{t('operationsTitle')}</h3>
      {!data ? <p className="text-sm text-muted-foreground">{t('scanFirstHint')}</p> : data.cardType === 'stamp_card' ? (
        <StampCardOperations data={data} submitting={submitting} visitCounted={visitCounted} onSubmit={onSubmit} />
      ) : (
        <ComingSoonOperations cardType={data.cardType} />
      )}
    </section>
  );
}

export type { OperationPanelProps };
