/** Device-pixel limits for the per-page annotation canvases. */
export const MAX_DEVICE_PIXEL_RATIO = 1.5;
/** A 4K-wide surface is plenty for a single A4-like page; broader pages scale down. */
export const MAX_CANVAS_BACKING_WIDTH = 4096;

export interface CanvasBacking {
  bw: number;
  bh: number;
  /** Effective device pixels per CSS pixel after DPR clamp and width cap. */
  dpr: number;
  widthLimited: boolean;
}

/**
 * Compute canvas backing dimensions without touching the DOM. The page is
 * always drawn in logical page coordinates; the context transform is derived
 * from bw / pageWidth and bh / pageHeight, so reducing the effective DPR only
 * lowers raster resolution and never changes coordinates or alignment.
 */
export function computeCanvasBacking(pageWidth: number, pageHeight: number, zoom: number, devicePixelRatio: number): CanvasBacking {
  const w = Math.max(1, Number.isFinite(pageWidth) ? pageWidth : 1);
  const h = Math.max(1, Number.isFinite(pageHeight) ? pageHeight : 1);
  const z = Math.max(0.0001, Number.isFinite(zoom) ? zoom : 1);
  const requested = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  let dpr = Math.min(requested, MAX_DEVICE_PIXEL_RATIO);
  let bw = Math.max(1, Math.round(w * z * dpr));
  let widthLimited = false;
  if (bw > MAX_CANVAS_BACKING_WIDTH) {
    // Scale the effective DPR down proportionally and pin the backing to the
    // hard width limit. The height follows the same effective DPR so the
    // aspect ratio (and therefore the context transform) stays correct.
    dpr = MAX_CANVAS_BACKING_WIDTH / (w * z);
    bw = MAX_CANVAS_BACKING_WIDTH;
    widthLimited = true;
  }
  const bh = Math.max(1, Math.round(h * z * dpr));
  return { bw, bh, dpr, widthLimited };
}
