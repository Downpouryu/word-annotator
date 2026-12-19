import { pressureFactor, type Point, type Stroke, type StrokeTool } from './annotations';

export const HIGHLIGHTER_ALPHA = 0.36;

export function clearCanvas(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.restore();
}

function widthForPoint(stroke: Stroke, point: Point): number {
  if (stroke.tool === 'highlighter') return stroke.width;
  return Math.max(0.4, stroke.width * pressureFactor(point[2]));
}

function fillRoundDot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

/**
 * Trace the midpoint-quadratic centerline of a complete stroke into the current
 * path. Consecutive quadratic pieces meet at midpoints and are tangent there:
 * each piece ends where the next begins, with the intermediate sample as its
 * control point. This is the same geometry used by the incremental live
 * painter, so ink does not jump when pointerup commits it to the static layer.
 */
function traceSmoothedCenterline(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
  const count = points.length;
  ctx.moveTo(points[0][0], points[0][1]);
  if (count === 1) return;
  if (count === 2) {
    ctx.lineTo(points[1][0], points[1][1]);
    return;
  }
  // The first half-segment runs from p0 to mid(p0,p1). Every following piece
  // runs from mid(p[i-1],p[i]) to mid(p[i],p[i+1]) with p[i] as control; the
  // final piece reaches the last real sample so the committed cap is exact.
  ctx.lineTo((points[0][0] + points[1][0]) / 2, (points[0][1] + points[1][1]) / 2);
  for (let i = 1; i < count - 1; i++) {
    const control = points[i];
    const next = points[i + 1];
    ctx.quadraticCurveTo(control[0], control[1], (control[0] + next[0]) / 2, (control[1] + next[1]) / 2);
  }
  const last = points[count - 1];
  ctx.quadraticCurveTo(last[0], last[1], last[0], last[1]);
}

/**
 * Draw one complete stroke (finished stroke, static-layer commit, or a full
 * rebuild after undo/zoom/resize). Pen width follows pressure at each smoothed
 * piece; a highlighter is one continuous path so it is composited only once.
 */
export function drawWholeStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  const points = stroke.points;
  const count = points.length;
  if (count === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = HIGHLIGHTER_ALPHA;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    if (count === 1) {
      fillRoundDot(ctx, points[0][0], points[0][1], stroke.width / 2, stroke.color);
    } else {
      ctx.lineWidth = stroke.width;
      ctx.beginPath();
      traceSmoothedCenterline(ctx, points);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  if (count === 1) {
    fillRoundDot(ctx, points[0][0], points[0][1], widthForPoint(stroke, points[0]) / 2, stroke.color);
    ctx.restore();
    return;
  }
  if (count === 2) {
    ctx.lineWidth = (widthForPoint(stroke, points[0]) + widthForPoint(stroke, points[1])) / 2;
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    ctx.lineTo(points[1][0], points[1][1]);
    ctx.stroke();
    ctx.restore();
    return;
  }
  // Opening half-piece: p0 -> mid(p0,p1). Width uses the same average the old
  // straight first segment used, so slow starts keep their pressure response.
  const firstMidX = (points[0][0] + points[1][0]) / 2;
  const firstMidY = (points[0][1] + points[1][1]) / 2;
  ctx.lineWidth = (widthForPoint(stroke, points[0]) + widthForPoint(stroke, points[1])) / 2;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  ctx.lineTo(firstMidX, firstMidY);
  ctx.stroke();
  // Each intermediate sample controls the curve that passes through it. This
  // mirrors the pieces emitted by drawLiveStrokeIncrement one point at a time.
  for (let i = 1; i < count - 1; i++) {
    const control = points[i];
    const next = points[i + 1];
    const previous = points[i - 1];
    ctx.lineWidth = widthForPoint(stroke, control);
    ctx.beginPath();
    ctx.moveTo((previous[0] + control[0]) / 2, (previous[1] + control[1]) / 2);
    ctx.quadraticCurveTo(control[0], control[1], (control[0] + next[0]) / 2, (control[1] + next[1]) / 2);
    ctx.stroke();
  }
  // Final tail to the actual last sample (the live painter intentionally lags
  // this last half-piece until pointerup, then the whole static stroke is drawn).
  const beforeLast = points[count - 2];
  const last = points[count - 1];
  ctx.lineWidth = widthForPoint(stroke, last);
  ctx.beginPath();
  ctx.moveTo((beforeLast[0] + last[0]) / 2, (beforeLast[1] + last[1]) / 2);
  ctx.quadraticCurveTo(last[0], last[1], last[0], last[1]);
  ctx.stroke();
  ctx.restore();
}

/**
 * Incrementally paint only the not-yet-drawn tail of an active stroke onto the
 * live canvas. It never clears and never reads/slices the whole point list:
 * every returned index consumes just the new points in [lastPaintedIndex, n).
 *
 * Smoothing is the midpoint quadratic used by drawWholeStroke. The live layer
 * deliberately stops at the midpoint before the newest sample (the final
 * half-piece is painted by the full commit on pointerup); an opaque pen is
 * already within half a sample of the pointer and no provisional tail has to
 * be erased or redrawn on the next frame.
 *
 * @returns the new lastPaintedIndex
 */
export function drawLiveStrokeIncrement(ctx: CanvasRenderingContext2D, stroke: Stroke, lastPaintedIndex: number): number {
  const points = stroke.points;
  const count = points.length;
  if (count === 0) return 0;
  const painted = Math.max(0, Math.min(lastPaintedIndex, count));
  if (painted >= count) return painted;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  if (stroke.tool === 'highlighter') {
    ctx.globalAlpha = HIGHLIGHTER_ALPHA;
    ctx.lineWidth = stroke.width;
    // A semi-transparent dot left from pointerdown could not be extended later
    // without darkening the overlap. Skip the live dot for the highlighter: it
    // appears on the first movement, and a tap still commits its dot on up.
    if (painted === 0) {
      if (count === 1) { ctx.restore(); return 1; }
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      ctx.lineCap = 'butt';
    } else if (painted === 1) {
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      ctx.lineCap = 'butt';
    } else {
      const anchor = points[painted - 2];
      const previous = points[painted - 1];
      ctx.beginPath();
      ctx.moveTo((anchor[0] + previous[0]) / 2, (anchor[1] + previous[1]) / 2);
      ctx.lineCap = 'butt';
    }
    // All curves finalized in this frame are one path: one stroke call means
    // adjacent pieces never double-composite the 0.36 alpha on top of each other.
    for (let i = Math.max(1, painted); i < count; i++) {
      const previous = points[i - 1];
      const current = points[i];
      if (i === 1) {
        ctx.lineTo((previous[0] + current[0]) / 2, (previous[1] + current[1]) / 2);
      } else {
        ctx.quadraticCurveTo(previous[0], previous[1], (previous[0] + current[0]) / 2, (previous[1] + current[1]) / 2);
      }
    }
    ctx.stroke();
    ctx.restore();
    return count;
  }

  ctx.lineCap = 'round';
  let paintedCount = painted;
  if (paintedCount === 0) {
    fillRoundDot(ctx, points[0][0], points[0][1], widthForPoint(stroke, points[0]) / 2, stroke.color);
    paintedCount = 1;
  }
  for (let i = paintedCount; i < count; i++) {
    if (i === 1) {
      // First half-piece: p0 -> mid(p0,p1), no control point needed yet.
      const a = points[0];
      const b = points[1];
      ctx.lineWidth = (widthForPoint(stroke, a) + widthForPoint(stroke, b)) / 2;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      ctx.stroke();
    } else {
      // New point i finalizes the piece governed by point i-1:
      // mid(i-2,i-1) -> mid(i-1,i), with i-1 as the quadratic control point.
      const beforeControl = points[i - 2];
      const control = points[i - 1];
      const current = points[i];
      ctx.lineWidth = widthForPoint(stroke, control);
      ctx.beginPath();
      ctx.moveTo((beforeControl[0] + control[0]) / 2, (beforeControl[1] + control[1]) / 2);
      ctx.quadraticCurveTo(control[0], control[1], (control[0] + current[0]) / 2, (control[1] + current[1]) / 2);
      ctx.stroke();
    }
  }
  ctx.restore();
  return count;
}

/**
 * On pointerup a pen's live prefix already reaches the midpoint before the last
 * sample. Append only the remaining half-piece (same pressure width/control
 * point as drawWholeStroke) so the wet ink reaches the pointer immediately.
 * Opaque pens can append onto ink-live; highlighters must be redrawn as one path
 * so their translucent joins do not darken (controller handles that case).
 */
export function drawLiveStrokeFinalTail(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  const points = stroke.points;
  const count = points.length;
  if (stroke.tool !== 'pen' || count < 2) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  const last = points[count - 1];
  const previous = points[count - 2];
  const midX = (previous[0] + last[0]) / 2;
  const midY = (previous[1] + last[1]) / 2;
  ctx.beginPath();
  ctx.moveTo(midX, midY);
  if (count === 2) {
    ctx.lineWidth = (widthForPoint(stroke, previous) + widthForPoint(stroke, last)) / 2;
    ctx.lineTo(last[0], last[1]);
  } else {
    ctx.lineWidth = widthForPoint(stroke, last);
    ctx.quadraticCurveTo(last[0], last[1], last[0], last[1]);
  }
  ctx.stroke();
  ctx.restore();
}

export function drawStrokeToContext(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  if (stroke.tool === 'highlighter') drawWholeStroke(ctx, stroke);
  else drawWholeStroke(ctx, stroke);
}

export function effectiveStrokeWidth(stroke: Stroke, pointIndex = -1): number {
  if (stroke.tool === 'highlighter') return stroke.width;
  const point = stroke.points[Math.max(0, Math.min(stroke.points.length - 1, pointIndex < 0 ? Math.floor(stroke.points.length / 2) : pointIndex))];
  return point ? stroke.width * pressureFactor(point[2]) : stroke.width;
}

export function makeStrokeForTool(tool: 'pen' | 'highlighter', baseWidth: number): { tool: StrokeTool; width: number } {
  return tool === 'highlighter' ? { tool, width: baseWidth * 2.2 } : { tool: 'pen', width: baseWidth };
}

export function hexColor(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : '#111827';
}
