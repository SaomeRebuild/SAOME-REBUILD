import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ScannerLookupResponse, ScannerOperationResponse } from '@saome/shared/schemas/scanner';
import { computeStampFillCount } from '@saome/shared/logic/stampCard';
import { composeStampCardImage, uploadStampCardImage } from '@/components/business/stampCard/StampCardImageComposer';
import { scannerService } from '@/services/scannerService';

/** The locked-in design always renders 5 columns (STAMPS_PER_ROW). */
const STAMP_DESIGN_COLS = 5;

export type StampStripStatus = 'idle' | 'composing' | 'uploading' | 'linking' | 'done' | 'error';

/**
 * After a successful scanner operation, refresh the holder's per-pass strip
 * image:
 *
 *   1. compose `stamp-{fillCount}.png` from the post-operation snapshot
 *   2. upload it via PUT /api/templates/:id/stamp-images/:fillCount
 *   3. point the pass at it via POST /api/scanner/operation/pass-background
 *
 * Never blocks the ledger: the operation already committed, so a failure here
 * only surfaces a non-blocking hint and the next operation retries.
 */
export function useStampStripRefresh(params: {
  data: ScannerLookupResponse;
  accessToken: string | null;
}) {
  const { data, accessToken } = params;
  const { t } = useTranslation('scanner');
  const [status, setStatus] = useState<StampStripStatus>('idle');
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async (result: ScannerOperationResponse) => {
    if (data.cardType !== 'stamp_card') return;
    if (!accessToken) return;
    const rows = (data.stampGridRows ?? 1) as 1 | 2 | 3 | 4;
    const fillCount = computeStampFillCount(result.snapshot.metrics.stampCount, rows * STAMP_DESIGN_COLS);
    setStatus('composing');
    setMessage(t('stripUpdating'));
    try {
      const blob = await composeStampCardImage({
        rows,
        cols: STAMP_DESIGN_COLS,
        gridColor: 'transparent',
        iconId: data.stampIconId || 'bell',
        iconColor: data.stampIconColor ?? '#000000',
        background: data.stampBackgroundImageUrl
          ? { type: 'image', url: data.stampBackgroundImageUrl }
          : { type: 'color', value: data.stampBackgroundColor ?? '#ffffff' },
        fillCount,
      });
      setStatus('uploading');
      await uploadStampCardImage(data.templateId, fillCount, blob, accessToken);
      setStatus('linking');
      await scannerService.setPassBackground({ serial: data.passIdentifier ?? data.passHolderId, fillCount });
      setStatus('done');
      setMessage(t('stripUpdated'));
    } catch (err) {
      console.warn('[useStampStripRefresh] strip refresh failed:', err);
      setStatus('error');
      setMessage(t('stripUpdateFailed'));
    }
  }, [data, accessToken, t]);

  const reset = useCallback(() => {
    setStatus('idle');
    setMessage(null);
  }, []);

  return { status, message, refresh, reset, busy: status === 'composing' || status === 'uploading' || status === 'linking' };
}
