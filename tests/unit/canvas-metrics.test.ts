import { describe, expect, it } from 'vitest';
import { computeCanvasBacking, MAX_CANVAS_BACKING_WIDTH, MAX_DEVICE_PIXEL_RATIO } from '../../src/renderer/canvas-metrics';

describe('computeCanvasBacking', () => {
  it('uses the native DPR up to 1.5 and clamps DPR 3 to 1.5', () => {
    expect(MAX_DEVICE_PIXEL_RATIO).toBe(1.5);
    const plain = computeCanvasBacking(793.7, 1122.5, 1.95, 1);
    expect(plain.bw).toBe(Math.round(793.7 * 1.95));
    expect(plain.dpr).toBe(1);
    const dpr3 = computeCanvasBacking(793.7, 1122.5, 1.95, 3);
    expect(dpr3.dpr).toBe(1.5);
    expect(dpr3.bw).toBe(Math.round(793.7 * 1.95 * 1.5));
    expect(dpr3.bh).toBe(Math.round(1122.5 * 1.95 * 1.5));
    expect(dpr3.widthLimited).toBe(false);
    expect(dpr3.bw).toBeLessThan(Math.round(793.7 * 1.95 * 2));
  });

  it('still caps wide/high-scale backing width at 4096 and scales effective DPR/h proportionally', () => {
    // At the 1.5 DPR cap a portrait demo page at 300% is only 3572 wide, so the
    // 4096 guard is exercised with a wider logical page at the same zoom/DPR.
    const capped = computeCanvasBacking(1100, 1555.5, 3, 3);
    expect(capped.widthLimited).toBe(true);
    expect(capped.bw).toBe(MAX_CANVAS_BACKING_WIDTH);
    expect(capped.dpr).toBeCloseTo(4096 / (1100 * 3), 12);
    expect(capped.dpr).toBeLessThan(MAX_DEVICE_PIXEL_RATIO);
    // Height uses the same reduced effective DPR: no stretched aspect ratio.
    expect(capped.bh).toBe(Math.round(1555.5 * 3 * capped.dpr));
    expect(Math.abs(capped.bh / capped.bw - 1555.5 / 1100)).toBeLessThan(0.01);
    // Logical coordinates are unchanged: backing / page logical = transform.
    expect(capped.bw / 1100).toBeCloseTo(3 * capped.dpr, 10);
    expect(capped.bh / 1555.5).toBeCloseTo(3 * capped.dpr, 2);
  });

  it('keeps native DPR below the 1.5 cap and tolerates missing DPR', () => {
    const fit = computeCanvasBacking(793.7, 1122.5, 1.95, 1.5);
    expect(fit.widthLimited).toBe(false);
    expect(fit.dpr).toBe(1.5);
    expect(fit.bw).toBe(Math.round(793.7 * 1.95 * 1.5));
    expect(computeCanvasBacking(793.7, 1122.5, 1.95, 1.25).dpr).toBe(1.25);
    expect(computeCanvasBacking(793.7, 1122.5, 1.95, 0).dpr).toBe(1);
    expect(computeCanvasBacking(793.7, 1122.5, 1.95, Number.NaN).dpr).toBe(1);
  });
});
