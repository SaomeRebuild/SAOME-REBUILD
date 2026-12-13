import { useCallback, useRef, useState } from 'react';
import { scannerService } from '@/services/scannerService';
import type { ScannerLookupResponse, ScannerOperationResponse } from '@saome/shared/schemas/scanner';
import type { ScannerOperationDraft } from './ScannerWorkspace.types';

export function useScannerLookup() {
  const [data, setData] = useState<ScannerLookupResponse | null>(null);
  const [serial, setSerial] = useState('');
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lookup = useCallback(async (raw: string) => {
    const s = raw.trim();
    if (!s) return;
    setSerial(s); setLoading(true); setNotFound(false); setError(null);
    try {
      const res = await scannerService.lookup(s);
      setData(res);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/not found|404|scanner\.error\.notFound/i.test(msg)) setNotFound(true);
      else setError(msg);
      setData(null);
    } finally { setLoading(false); }
  }, []);

  const applyResult = useCallback((res: ScannerOperationResponse, current: ScannerLookupResponse | null) => {
    setData((prev) => {
      const base = prev ?? current;
      if (!base) return prev;
      return { ...base, snapshot: res.snapshot };
    });
  }, []);

  return { data, serial, setSerial, loading, notFound, error, lookup, applyResult, setData };
}

export function useScannerOperation(onDone: (res: ScannerOperationResponse) => void) {
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [toast, setToast] = useState(false);

  const submit = useCallback(async (serial: string, draft: ScannerOperationDraft) => {
    if (inFlight.current) return null;
    inFlight.current = true; setSubmitting(true); setBanner(null);
    try {
      const cryptoObj = globalThis.crypto;
      const idempotencyKey = cryptoObj?.randomUUID ? cryptoObj.randomUUID() : `${Date.now()}-${Math.random()}`;
      const res = await scannerService.operate({
        serial, kind: draft.kind, amount: draft.amount, discountPercent: draft.discountPercent,
        pointsToSpend: draft.pointsToSpend, stamps: draft.stamps,
        metric: draft.metric as never, delta: draft.delta, reason: draft.reason,
        rewardsToUse: draft.rewardsToUse, paymentMethod: draft.paymentMethod,
        stampBalanceToReverse: draft.stampBalanceToReverse, rewardsToReverse: draft.rewardsToReverse,
        idempotencyKey: idempotencyKey as never,
      } as never);
      onDone(res); setToast(true);
      window.setTimeout(() => setToast(false), 3000);
      return res;
    } catch (e) {
      setBanner(e instanceof Error ? e.message : String(e));
      return null;
    } finally { inFlight.current = false; setSubmitting(false); }
  }, [onDone]);

  return { submit, submitting, banner, toast, setBanner };
}
