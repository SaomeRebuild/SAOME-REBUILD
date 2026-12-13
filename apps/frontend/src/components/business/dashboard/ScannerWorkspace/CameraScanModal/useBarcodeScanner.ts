/**
 * useBarcodeScanner public hook (shared entry; platform binding in .web/.native).
 * Main file owns state; decoding delegated to web binding (Rule 024).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { startWebScanner, type WebScannerHandle } from './useBarcodeScanner.web';

export type ScannerMode = 'qr' | 'pdf417';

export interface ScannerOptions {
  facingMode: 'environment' | 'user';
  width?: number;
  torch?: boolean;
  /** qr: square frame + qr_code/linear formats; pdf417: wide frame + pdf417 format. */
  mode?: ScannerMode;
  /** Normalized (0-1) decode region matching the on-screen scan frame. Defaults by mode in web binding. */
  roi?: { x: number; y: number; width: number; height: number };
}

export function useBarcodeScanner(onSerial: (serial: string) => void) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const handleRef = useRef<WebScannerHandle | null>(null);
  const [error, setError] = useState<'permission-denied' | 'unavailable' | null>(null);
  const [running, setRunning] = useState(false);
  const cbRef = useRef(onSerial);
  cbRef.current = onSerial;

  const stop = useCallback(async () => {
    await handleRef.current?.stop();
    handleRef.current = null;
    setRunning(false);
  }, []);

  const start = useCallback(async (opts: ScannerOptions) => {
    await stop();
    setError(null);
    try {
      const h = await startWebScanner(videoRef.current, opts, (s) => cbRef.current(s));
      handleRef.current = h;
      setRunning(true);
    } catch (e) {
      const name = (e as Error)?.name;
      setError(name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'permission-denied' : 'unavailable');
    }
  }, [stop]);

  useEffect(() => () => { void handleRef.current?.stop(); }, []);

  return { videoRef, start, stop, running, error };
}
