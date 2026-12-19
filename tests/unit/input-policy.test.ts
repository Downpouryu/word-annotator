import { describe, expect, it } from 'vitest';
import { canFingerDraw, exceedsPalmThreshold, pinchGeometry, scaledPinchZoom } from '../../src/renderer/input-policy';

describe('palm rejection and finger drawing policy', () => {
  it('only treats large touch contacts as palms, never pen/mouse', () => {
    expect(exceedsPalmThreshold('touch', 35, 20, 30)).toBe(true);
    expect(exceedsPalmThreshold('touch', 20, 35, 30)).toBe(true);
    expect(exceedsPalmThreshold('touch', 24, 24, 30)).toBe(false);
    expect(exceedsPalmThreshold('touch', 0, 0, 30)).toBe(false);
    expect(exceedsPalmThreshold('pen', 60, 60, 30)).toBe(false);
    expect(exceedsPalmThreshold('mouse', 60, 60, 30)).toBe(false);
  });

  it('fingers draw only with permission and without an active pen', () => {
    expect(canFingerDraw({ onlyPen: false, fingerDraw: true, penActive: false })).toBe(true);
    expect(canFingerDraw({ onlyPen: false, fingerDraw: true, penActive: true })).toBe(false);
    expect(canFingerDraw({ onlyPen: false, fingerDraw: false, penActive: false })).toBe(false);
    expect(canFingerDraw({ onlyPen: true, fingerDraw: true, penActive: false })).toBe(false);
  });

  it('maps two-finger center and distance to pan and scale', () => {
    const start = pinchGeometry(100, 100, 200, 100);
    expect(start).toMatchObject({ centerX: 150, centerY: 100, distance: 100 });
    const moved = pinchGeometry(120, 140, 270, 140);
    expect(moved.centerX).toBe(195);
    expect(moved.centerY).toBe(140);
    expect(moved.distance).toBe(150);
    expect(scaledPinchZoom(1.5, 100, 150, 0.5, 3)).toBe(2.25);
    expect(scaledPinchZoom(2.8, 100, 200, 0.5, 3)).toBe(3);
    expect(scaledPinchZoom(0.6, 100, 50, 0.5, 3)).toBe(0.5);
    expect(scaledPinchZoom(1, 0, 50, 0.5, 3)).toBe(1);
  });
});
