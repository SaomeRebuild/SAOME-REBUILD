import { describe, it, expect } from 'vitest';
import { MAX_DECODE_WIDTH, ROI_BY_MODE, computeRoiCrop } from './useBarcodeScanner.web';

describe('low-pixel decode pipeline (wave 1)', () => {
  it('decode cap is 1920, not the old 1280 that blurred dense codes on 5MP cameras', () => {
    expect(MAX_DECODE_WIDTH).toBe(1920);
  });

  it('ROI_BY_MODE matches the on-screen frames (qr square, pdf417 wide band)', () => {
    expect(ROI_BY_MODE.qr).toEqual({ x: 0.07, y: 0.09, width: 0.86, height: 0.82 });
    expect(ROI_BY_MODE.pdf417).toEqual({ x: 0.06, y: 0.3, width: 0.88, height: 0.4 });
  });

  it('computeRoiCrop converts normalized ROI to pixels for a 5MP frame (2592x1944)', () => {
    const crop = computeRoiCrop(ROI_BY_MODE.qr, 2592, 1944);
    expect(crop).toEqual({ sx: 181, sy: 175, sw: 2229, sh: 1594 });
    // ROI width before the 1920 cap stays above the old 1280 cap — detail is retained.
    expect(crop.sw).toBeGreaterThan(1280);
  });

  it('computeRoiCrop clamps out-of-range ROI to the frame', () => {
    const crop = computeRoiCrop({ x: 0.8, y: 0.8, width: 0.5, height: 0.5 }, 1000, 1000);
    expect(crop).toEqual({ sx: 800, sy: 800, sw: 200, sh: 200 });
  });
});
