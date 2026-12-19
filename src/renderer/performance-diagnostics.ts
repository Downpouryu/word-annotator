import type { PerformanceDiagnosticsReport } from '../shared/contracts';

/**
 * Opt-in, one-shot renderer diagnostics. Everything here is dormant until the
 * user enables 设置 → 性能诊断. A session starts with the first live stroke and
 * accumulates only frames on which at least one live stroke is still held. It
 * reports after 5000 ms of actual writing so pauses between strokes do not look
 * like slow animation frames. The compositor layer snapshot and GPU feature
 * status are collected by the main process and share the sessionId.
 */
const DIAGNOSTIC_WRITING_MS = 5000;

interface DiagnosticSession {
  id: string;
  startedAt: string;
  activeMs: number;
  lastFrameAt: number | null;
  activeAtLastFrame: boolean;
  rafHandle: number;
  flushMs: number[];
  rafMs: number[];
  inputLatencyMs: number[];
  ended: boolean;
}

let enabled = false;
let reported = false;
let activeStrokes = 0;
let session: DiagnosticSession | null = null;
let serial = 0;
/** pointermove timestamps waiting for the rAF that will paint their samples. */
const pendingInputs = new Map<number, number[]>();
const DROPPED_FRAME_THRESHOLD_MS = 20;

function quantile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function summarize(values: number[]): { count: number; medianMs: number; p95Ms: number; maxMs: number } {
  return {
    count: values.length,
    medianMs: round3(quantile(values, 0.5)),
    p95Ms: round3(quantile(values, 0.95)),
    maxMs: round3(values.length ? Math.max(...values) : 0),
  };
}

function finish(target: DiagnosticSession): void {
  if (target.ended) return;
  target.ended = true;
  target.rafHandle && window.cancelAnimationFrame(target.rafHandle);
  if (session === target) session = null;
  pendingInputs.clear();
  reported = true;

  const shell = document.querySelector<HTMLElement>('.page-shell[data-page-index="0"]');
  const base = shell?.querySelector<HTMLCanvasElement>('canvas.ink-base');
  const live = shell?.querySelector<HTMLCanvasElement>('canvas.ink-live');
  const backing = (canvas: HTMLCanvasElement | null | undefined) => canvas ? { width: canvas.width, height: canvas.height } : null;
  const report: PerformanceDiagnosticsReport = {
    kind: 'word-annotator-performance-diagnostics',
    version: 2,
    sessionId: target.id,
    startedAt: target.startedAt,
    writingMs: Math.round(target.activeMs),
    flush: summarize(target.flushMs),
    raf: summarize(target.rafMs),
    inputLatency: summarize(target.inputLatencyMs),
    droppedFrames: {
      thresholdMs: DROPPED_FRAME_THRESHOLD_MS,
      count: target.rafMs.filter((dt) => dt > DROPPED_FRAME_THRESHOLD_MS).length,
      total: target.rafMs.length,
      ratio: target.rafMs.length ? round3(target.rafMs.filter((dt) => dt > DROPPED_FRAME_THRESHOLD_MS).length / target.rafMs.length) : 0,
    },
    context: {
      devicePixelRatio: window.devicePixelRatio,
      zoom: document.querySelector('#zoomValue')?.textContent ?? null,
      baseBacking: backing(base),
      liveBacking: backing(live),
    },
  };
  void window.wordApp.reportPerformanceDiagnostics(report).catch(() => {
    // Diagnostics must never interrupt or fail editing.
  });
}

function tick(target: DiagnosticSession, time: number): void {
  if (target.ended || session !== target) return;
  if (activeStrokes > 0) {
    if (target.lastFrameAt !== null && target.activeAtLastFrame) {
      const dt = time - target.lastFrameAt;
      if (dt > 0) {
        target.rafMs.push(dt);
        target.activeMs += dt;
      }
    }
    target.lastFrameAt = time;
    target.activeAtLastFrame = true;
  } else {
    // Do not count idle gaps between writing bursts as animation frames.
    target.lastFrameAt = time;
    target.activeAtLastFrame = false;
  }
  if (target.activeMs >= DIAGNOSTIC_WRITING_MS) {
    finish(target);
    return;
  }
  target.rafHandle = window.requestAnimationFrame((next) => tick(target, next));
}

/** Called synchronously by the drawing controller when a live stroke begins. */
export function notifyLiveStrokeStarted(): void {
  if (!enabled || reported) return;
  activeStrokes += 1;
  if (session) return;
  const target: DiagnosticSession = {
    id: 'perf-' + Date.now().toString(36) + '-' + (++serial),
    startedAt: new Date().toISOString(),
    activeMs: 0,
    lastFrameAt: null,
    activeAtLastFrame: false,
    rafHandle: 0,
    flushMs: [],
    rafMs: [],
    inputLatencyMs: [],
    ended: false,
  };
  session = target;
  target.rafHandle = window.requestAnimationFrame((time) => tick(target, time));
  void window.wordApp.beginPerformanceDiagnostics(target.id).catch(() => {
    // Missing diagnostics capture must not affect drawing.
  });
}

/** Called by the controller when a live stroke is committed, canceled or dropped. */
export function notifyLiveStrokeEnded(pointerId?: number): void {
  if (pointerId !== undefined) pendingInputs.delete(pointerId);
  if (!enabled || reported) return;
  if (activeStrokes > 0) activeStrokes -= 1;
}

/** Start timing one incremental flush. Returns -1 while diagnostics are off/idle. */
export function beginLiveFlushTiming(): number {
  return session && !session.ended ? performance.now() : -1;
}

/**
 * Queue the dispatched pointermove's timestamp for the next active rAF flush.
 * Called once per event that contributed at least one new sample. No-op unless
 * diagnostics are on. Coalesced samples belong to the same dispatched event.
 */
export function queueLiveInputTimestamp(pointerId: number, timeStamp: number): void {
  if (!session || session.ended || activeStrokes <= 0 || !Number.isFinite(timeStamp) || timeStamp < 0) return;
  let list = pendingInputs.get(pointerId);
  if (!list) { list = []; pendingInputs.set(pointerId, list); }
  if (list.length < 4096) list.push(timeStamp);
}

/**
 * Complete one timed flush. pointerIds contains only live strokes that were
 * actually advanced in this pass, so canceled/superseded pending events are
 * never charged to a later frame. Latency ends after the draw calls complete.
 */
export function endLiveFlushTiming(token: number, pointerIds?: readonly number[]): void {
  if (token < 0) return;
  const target = session;
  if (!target || target.ended) return;
  const finishedAt = performance.now();
  const measured = finishedAt - token;
  if (measured >= 0) target.flushMs.push(measured);
  if (pointerIds) {
    for (const pointerId of pointerIds) {
      const stamps = pendingInputs.get(pointerId);
      if (!stamps) continue;
      pendingInputs.delete(pointerId);
      for (const stamp of stamps) {
        const latency = finishedAt - stamp;
        if (latency >= 0 && latency < 10000) target.inputLatencyMs.push(latency);
      }
    }
  }
}

/** 设置 → 性能诊断. Disabling cancels an unfinished session; enabling is one-shot. */
export function setPerformanceDiagnosticsEnabled(next: boolean): void {
  if (next === enabled) return;
  enabled = next;
  reported = false;
  activeStrokes = 0;
  pendingInputs.clear();
  if (session) {
    session.ended = true;
    window.cancelAnimationFrame(session.rafHandle);
    session = null;
  }
}
