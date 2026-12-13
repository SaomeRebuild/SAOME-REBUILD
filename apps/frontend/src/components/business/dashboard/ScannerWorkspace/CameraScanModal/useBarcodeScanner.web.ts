/**
 * Web binding: getUserMedia + dual decode backend.
 * Native BarcodeDetector first; lazy zxing-wasm ponyfill (barcode-detector) fallback for iOS Safari.
 * Throttled to ~5fps. Decode uses native-width frames (capped at 1920px) cropped to the
 * scan-frame ROI so low-pixel cameras (5MP) keep enough detail for dense codes / PDF417.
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

/** Max decode width. 1280 (previous cap) hollowed out dense codes on 5MP cameras. */
export const MAX_DECODE_WIDTH = 1920;

/** Normalized (0-1) region of interest matching the on-screen scan frame per mode. */
export const ROI_BY_MODE: Record<ScannerMode, { x: number; y: number; width: number; height: number }> = {
  qr: { x: 0.07, y: 0.09, width: 0.86, height: 0.82 },
  pdf417: { x: 0.06, y: 0.3, width: 0.88, height: 0.4 },
};

export type ScannerRoi = { x: number; y: number; width: number; height: number };

/** Convert a normalized ROI + source frame size into clamped pixel crop rect. */
export function computeRoiCrop(
  roi: ScannerRoi,
  srcW: number,
  srcH: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const x = clamp01(roi.x);
  const y = clamp01(roi.y);
  const w = Math.min(clamp01(roi.width), 1 - x);
  const h = Math.min(clamp01(roi.height), 1 - y);
  return {
    sx: Math.round(x * srcW),
    sy: Math.round(y * srcH),
    sw: Math.max(1, Math.round(w * srcW)),
    sh: Math.max(1, Math.round(h * srcH)),
  };
}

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
  opts: { facingMode: 'environment' | 'user'; width?: number; torch?: boolean; mode?: ScannerMode; roi?: ScannerRoi },
  onSerial: (serial: string) => void,
): Promise<WebScannerHandle> {
  const mode: ScannerMode = opts.mode ?? 'qr';
  const roi = opts.roi ?? ROI_BY_MODE[mode];
  if (!video) throw new Error('No video element');
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: opts.facingMode,
      width: opts.width ? { ideal: opts.width } : undefined,
      // Continuous focus helps low-end cameras settle faster; unsupported devices ignore it.
      advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
    } as MediaStreamConstraints['video'],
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
  let decoding = false;
  const tick = async () => {
    if (stopped || !detector || !ctx || video.readyState < 2 || decoding) return;
    decoding = true;
    const srcW = video.videoWidth || 640;
    const srcH = video.videoHeight || 480;
    const scale = Math.min(1, MAX_DECODE_WIDTH / srcW);
    const crop = computeRoiCrop(roi, srcW, srcH);
    canvas.width = Math.max(1, Math.round(crop.sw * scale));
    canvas.height = Math.max(1, Math.round(crop.sh * scale));
    ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, canvas.width, canvas.height);
    try {
      const codes = await detector.detect(canvas);
      const allowed = FORMATS_BY_MODE[mode];
      const hit = codes.find((c) => !c.format || allowed.includes(c.format));
      if (hit?.rawValue) { onSerial(hit.rawValue); return; }
    } catch { /* transient decode miss */ } finally { decoding = false; }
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
