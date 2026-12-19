export type PointerKind = 'pen' | 'touch' | 'mouse';

export interface FingerDrawPolicy {
  onlyPen: boolean;
  fingerDraw: boolean;
  /** True while a pen is down or hovering in range (not merely a mouse). */
  penActive: boolean;
}

export function isPenPointer(pointerType: string): boolean {
  return pointerType === 'pen';
}

/**
 * Pointer Events contact geometry is in CSS pixels. Hybrid screens sometimes
 * report 0 or 1 px for fingers; those values never trigger palm rejection.
 */
export function exceedsPalmThreshold(pointerType: string, width: number, height: number, threshold: number): boolean {
  if (pointerType !== 'touch') return false;
  const widest = Math.max(Number.isFinite(width) ? width : 0, Number.isFinite(height) ? height : 0);
  return widest > 0 && widest > threshold;
}

/**
 * Only applies to a single finger starting/continuing a drawing action.
 * Double-finger navigation is intentionally handled separately and remains
 * available in only-pen mode (where fingers can never leave ink).
 */
export function canFingerDraw(policy: FingerDrawPolicy): boolean {
  return !policy.onlyPen && policy.fingerDraw && !policy.penActive;
}

export function clampZoom(zoom: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, zoom));
}

export interface PinchMathResult {
  centerX: number;
  centerY: number;
  distance: number;
}

export function pinchGeometry(ax: number, ay: number, bx: number, by: number): PinchMathResult {
  return {
    centerX: (ax + bx) / 2,
    centerY: (ay + by) / 2,
    distance: Math.hypot(bx - ax, by - ay),
  };
}

/**
 * Scale is multiplied by the finger-distance ratio. Pointer Events coordinates
 * are CSS px, so the result is independent of screen DPI.
 */
export function scaledPinchZoom(startZoom: number, startDistance: number, currentDistance: number, min: number, max: number): number {
  if (!Number.isFinite(currentDistance) || !Number.isFinite(startDistance) || startDistance <= 0) return clampZoom(startZoom, min, max);
  return clampZoom(startZoom * (currentDistance / startDistance), min, max);
}
