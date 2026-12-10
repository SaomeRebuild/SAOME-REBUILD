import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Camera, FlipHorizontal2, Flashlight, QrCode, RectangleHorizontal, X } from 'lucide-react';
import { useBarcodeScanner, type ScannerMode } from './useBarcodeScanner';

export interface CameraScanModalProps {
  open: boolean;
  onClose: () => void;
  onSerial: (serial: string) => void;
}

export function CameraScanModal({ open, onClose, onSerial }: CameraScanModalProps) {
  const { t } = useTranslation('scanner');
  const { videoRef, start, stop, error } = useBarcodeScanner((s) => {
    try { navigator.vibrate?.(30); } catch { /* noop */ }
    onSerial(s);
    void stop();
    onClose();
  });
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [width, setWidth] = useState<number | undefined>(1280);
  const [torch, setTorch] = useState(false);
  const [mode, setMode] = useState<ScannerMode>('qr');

  useEffect(() => {
    if (!open) return;
    void start({ facingMode: facing, width, torch, mode });
    return () => { void stop(); };
    // restart on control change
  }, [open, facing, width, torch, mode, start, stop]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[9999]" role="dialog" aria-modal="true" aria-label={t('cameraTitle')}>
      <div className="absolute inset-0 bg-black/70" onClick={onClose} aria-hidden="true" />
      <div className="absolute inset-x-0 bottom-0 flex h-[92dvh] flex-col rounded-t-2xl bg-card p-4 shadow-xl sm:inset-x-auto sm:left-1/2 sm:top-1/2 sm:h-[85dvh] sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl">
        <div className="mb-3 flex shrink-0 items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground"><Camera size={20} aria-hidden />{t('cameraTitle')}</h2>
          <button type="button" onClick={() => { void stop(); onClose(); }} aria-label={t('cameraClose')} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted"><X size={20} aria-hidden /></button>
        </div>
        {error ? (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">{t(error === 'permission-denied' ? 'cameraPermissionDenied' : 'cameraUnavailable')}</div>
        ) : (
          <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-black [container-type:size]">
            <video ref={videoRef} playsInline muted className="absolute inset-0 h-full w-full object-cover" />
            {/* Square guide for QR codes; wide guide for PDF417. Decoding runs on the
                full video frame, filtered to the active mode's formats. container-type:size
                makes cqw/cqh resolve against both axes, so frames never overflow the video.
                Border uses explicit primary color + shadow so the orange guide is always visible. */}
            <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
              {mode === 'qr' ? (
                <div data-testid="scan-frame-qr" className="relative aspect-square w-[min(86cqw,82cqh)] rounded-lg border-2 shadow-[0_0_0_2px_rgba(0,0,0,0.35)]" style={{ borderColor: '#F97316' }}>
                  <span className="absolute left-1/2 top-1/2 h-5 w-px -translate-x-1/2 -translate-y-1/2" style={{ backgroundColor: '#F97316' }} />
                  <span className="absolute left-1/2 top-1/2 h-px w-5 -translate-x-1/2 -translate-y-1/2" style={{ backgroundColor: '#F97316' }} />
                </div>
              ) : (
                <div data-testid="scan-frame-pdf417" className="relative aspect-[21/9] w-[min(88cqw,180cqh)] rounded-lg border-2 shadow-[0_0_0_2px_rgba(0,0,0,0.35)]" style={{ borderColor: '#F97316' }}>
                  <span className="absolute left-1/2 top-1/2 h-5 w-px -translate-x-1/2 -translate-y-1/2" style={{ backgroundColor: '#F97316' }} />
                  <span className="absolute left-1/2 top-1/2 h-px w-5 -translate-x-1/2 -translate-y-1/2" style={{ backgroundColor: '#F97316' }} />
                </div>
              )}
            </div>
          </div>
        )}
        <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
          <div role="group" aria-label={t('cameraTitle')} className="flex rounded-md border p-1">
            <button type="button" aria-pressed={mode === 'qr'} onClick={() => setMode('qr')} className={`flex h-11 items-center gap-2 rounded px-3 text-sm ${mode === 'qr' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
              <QrCode size={18} aria-hidden />{t('scanModeQr')}
            </button>
            <button type="button" aria-pressed={mode === 'pdf417'} onClick={() => setMode('pdf417')} className={`flex h-11 items-center gap-2 rounded px-3 text-sm ${mode === 'pdf417' ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
              <RectangleHorizontal size={18} aria-hidden />{t('scanModePdf417')}
            </button>
          </div>
          <label className="text-sm text-muted-foreground">
            {t('cameraResolution')}{' '}
            <select aria-label={t('cameraResolution')} value={width ?? 0} onChange={(e) => setWidth(Number(e.target.value) || undefined)} style={{ colorScheme: 'light' }} className="rounded-md border bg-background px-2 py-2 text-base text-foreground">
              <option value="1280" style={{ color: '#000000' }}>{t('res720')}</option>
              <option value="1920" style={{ color: '#000000' }}>{t('res1080')}</option>
              <option value="0" style={{ color: '#000000' }}>{t('resMax')}</option>
            </select>
          </label>
          <button type="button" onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))} className="flex h-11 items-center gap-2 rounded-md border px-3 text-sm hover:bg-muted">
            <FlipHorizontal2 size={18} aria-hidden />{facing === 'environment' ? t('cameraFront') : t('cameraBack')}
          </button>
          <button type="button" aria-pressed={torch} onClick={() => setTorch((v) => !v)} className={`flex h-11 items-center gap-2 rounded-md border px-3 text-sm ${torch ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
            <Flashlight size={18} aria-hidden />{t('cameraTorch')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
