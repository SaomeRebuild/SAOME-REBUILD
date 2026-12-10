/**
 * Web binding: getUserMedia + dual decode backend.
 * Native BarcodeDetector first; lazy zxing-wasm ponyfill (barcode-detector) fallback for iOS Safari.
 * Throttled to ~5fps, frames capped at 1280px wide.
 */
export interface WebScannerHandle { stop: () => Promise<void> }

type DetectorLike = { detect: (src: CanvasImageSource) => Promise<Array<{ rawValue: string; format?: string }>> };

export type ScannerMode = 'qr' | 'pdf417';

const FORMATS_BY_MODE: Record<ScannerMode, string[]> = {
  qr: ['qr_code', 'code_128', 'ean_13'],
  pdf417: ['pdf417'],
};

const PRIMARY_FORMAT_BY_MODE: Record<ScannerMode, string> = {
  qr: 'qr_code',
  pdf417: 'pdf417',
};

async function createDetector(mode: ScannerMode): Promise<DetectorLike | null> {
  const wanted = FORMATS_BY_MODE[mode];
  const BD = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => DetectorLike & { getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
  if (BD) {
    try {
      const formats = BD.prototype.getSupportedFormats ? await BD.prototype.getSupportedFormats.call(new BD({ formats: [PRIMARY_FORMAT_BY_MODE[mode]] })) : wanted;
      if (formats.includes(PRIMARY_FORMAT_BY_MODE[mode])) {
        return new BD({ formats: wanted });
      }
    } catch { /* fall through to wasm ponyfill */ }
  }
  try {
    // Lazy: only loaded when camera opens on unsupported browsers; keeps wasm out of first bundle.
    const mod = await import('barcode-detector');
    const Ctor = (mod as unknown as { BarcodeDetector: new (o: { formats: string[] }) => DetectorLike }).BarcodeDetector;
    return new Ctor({ formats: wanted });
  } catch { return null; }
}

export async function startWebScanner(
  video: HTMLVideoElement | null,
  opts: { facingMode: 'environment' | 'user'; width?: number; torch?: boolean; mode?: ScannerMode },
  onSerial: (serial: string) => void,
): Promise<WebScannerHandle> {
  const mode: ScannerMode = opts.mode ?? 'qr';
  if (!video) throw new Error('No video element');
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: opts.facingMode, width: opts.width ? { ideal: opts.width } : undefined },
    audio: false,
  });
  video.srcObject = stream;
  await video.play().catch(() => undefined);
  if (opts.torch) {
    try {
      const track = stream.getVideoTracks()[0];
      await track?.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] });
    } catch { /* torch unsupported */ }
  }
  const detector = await createDetector(mode);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stopped = false;
  let timer: number | undefined;
  const tick = async () => {
    if (stopped || !detector || !ctx || video.readyState < 2) return;
    const scale = Math.min(1, 1280 / (video.videoWidth || 1280));
    canvas.width = Math.round((video.videoWidth || 640) * scale);
    canvas.height = Math.round((video.videoHeight || 480) * scale);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      const codes = await detector.detect(canvas);
      const allowed = FORMATS_BY_MODE[mode];
      const hit = codes.find((c) => !c.format || allowed.includes(c.format));
      if (hit?.rawValue) { onSerial(hit.rawValue); return; }
    } catch { /* transient decode miss */ }
  };
  timer = window.setInterval(() => { void tick(); }, 200); // ~5fps
  return {
    stop: async () => {
      stopped = true;
      if (timer) window.clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    },
  };
}
