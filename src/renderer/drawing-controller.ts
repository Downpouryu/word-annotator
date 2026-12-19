import {
  clamp,
  normalizePressure,
  strokeContains,
  type AnnotationStore,
  type Point,
  type Stroke,
  type StrokeInput,
} from './annotations';
import { DocumentView, MAX_ZOOM, MIN_ZOOM, type PageInputMapping, type PageRecord, type ZoomAnchor } from './document-view';
import {
  canFingerDraw,
  exceedsPalmThreshold,
  pinchGeometry,
  scaledPinchZoom,
  type PointerKind,
} from './input-policy';
import {
  beginLiveFlushTiming,
  endLiveFlushTiming,
  notifyLiveStrokeEnded,
  notifyLiveStrokeStarted,
  queueLiveInputTimestamp,
} from './performance-diagnostics';

export type DrawingTool = 'pen' | 'highlighter' | 'laser' | 'eraser';
export type InteractionMode = 'draw' | 'browse';

export interface DrawingConfig {
  mode: InteractionMode;
  tool: DrawingTool;
  color: string;
  baseWidth: number;
  onlyPen: boolean;
  fingerDraw: boolean;
  palmThreshold: number;
}

export interface DrawingMutation {
  kind: 'add' | 'erase' | 'undo' | 'redo' | 'clear';
  pages: number[];
}

export interface DrawingControllerDeps {
  view: DocumentView;
  getStore: () => AnnotationStore | null;
  getConfig: () => DrawingConfig;
  onMutated: (mutation: DrawingMutation) => void;
}

interface LiveStroke {
  pointerId: number;
  pointerType: PointerKind;
  pageIndex: number;
  stroke: Stroke;
  /** Page/client mapping captured at pointerdown; the hot move path only reads this. */
  mapping: PageInputMapping;
  /** Number of source points whose smoothed pieces have been painted into ink-live. */
  lastPaintedIndex: number;
}

interface PendingStrokeCommit {
  store: AnnotationStore;
  pageIndex: number;
  stroke: Stroke;
}

function mapClientToPage(mapping: PageInputMapping, clientX: number, clientY: number): { x: number; y: number } {
  return {
    x: clamp((clientX - mapping.left) * mapping.scaleX, 0, mapping.pageWidth),
    y: clamp((clientY - mapping.top) * mapping.scaleY, 0, mapping.pageHeight),
  };
}

interface TouchPoint {
  pointerId: number;
  x: number;
  y: number;
  isPalm: boolean;
  suppressed: boolean;
  /** performance.now() when the finger landed */
  downAt: number;
  /** True once this finger actually started wet ink, erasing or a laser dot */
  startedDrawing: boolean;
}

interface PinchGesture {
  pointerIds: [number, number];
  startDistance: number;
  startZoom: number;
  anchor: ZoomAnchor;
}

interface PanState {
  pointerId: number;
  pointerType: PointerKind;
  lastX: number;
  lastY: number;
}

interface EraserPointer {
  pointerId: number;
  pointerType: PointerKind;
  lastX: number;
  lastY: number;
}

interface LaserPointer {
  dot: HTMLDivElement;
  pointerType: PointerKind;
}

// 0.6 logical px keeps slow curves smooth at fit-width zoom while still
// dropping sub-pixel jitter. Coalesced pen samples are added individually.
const MIN_POINT_DISTANCE = 0.6;
/**
 * Nearly simultaneous finger downs (within this window) are a two-finger
 * pan/zoom intent; a finger landing later while another finger is already
 * writing is treated as a second, independent writer for multi-touch drawing.
 */
const GESTURE_START_WINDOW_MS = 320;
/** Minimum interval between synchronous incremental flushes; fast input falls back to rAF coalescing. */
const LIVE_FLUSH_INTERVAL_MS = 4;

function pointerKind(event: PointerEvent): PointerKind {
  return event.pointerType === 'pen' || event.pointerType === 'touch' ? event.pointerType : 'mouse';
}

/**
 * Owns all Pointer Events interaction: ink strokes, per-stroke eraser, laser
 * pointer, single-finger pan, two-finger pan+pinch, pen priority and palm rejection.
 * A single viewport-level listener set receives every pointer via capture, so
 * concurrent strokes on different pages cannot steal each other's events.
 */
export class DrawingController {
  private readonly view: DocumentView;
  private readonly viewport: HTMLElement;
  private readonly deps: DrawingControllerDeps;

  private readonly hoverPens = new Set<number>();
  private readonly pressedPens = new Set<number>();
  private readonly touchPoints = new Map<number, TouchPoint>();
  private gesture: PinchGesture | null = null;
  private gestureLocked = false;
  private gestureRaf = 0;
  private pan: PanState | null = null;

  private readonly liveByPointer = new Map<number, LiveStroke>();
  private readonly pageLive = new Map<number, LiveStroke[]>();
  private readonly dirtyLivePages = new Set<number>();
  private liveRaf = 0;
  private lastLiveFlushAt = -Infinity;
  private pendingCommits: PendingStrokeCommit[] = [];
  private pendingCommitRaf = 0;

  private readonly erasers = new Map<number, EraserPointer>();
  private readonly lasers = new Map<number, LaserPointer>();
  private laserLayer: HTMLDivElement | null = null;
  private readonly activeNonTouchIds = new Set<number>();
  /** The live canvas that captured each pointerdown, so capture is released with the pointer. */
  private readonly pointerCaptures = new Map<number, HTMLCanvasElement>();

  private destroyed = false;

  constructor(deps: DrawingControllerDeps) {
    this.deps = deps;
    this.view = deps.view;
    this.viewport = deps.view.viewport;
    // A full rebuild (zoom/resize/undo/erase) redraws every active stroke's
    // latest points; tell the per-stroke incremental state how far it got.
    this.view.onLiveLayerRebuilt = (pageIndex) => {
      const list = this.pageLive.get(pageIndex);
      if (!list) return;
      for (const live of list) live.lastPaintedIndex = live.stroke.points.length;
    };
    this.viewport.addEventListener('pointerdown', this.onPointerDown);
    this.viewport.addEventListener('pointermove', this.onPointerMove);
    this.viewport.addEventListener('pointerup', this.onPointerUp);
    this.viewport.addEventListener('pointercancel', this.onPointerCancel);
    this.viewport.addEventListener('pointerover', this.onPointerOver);
    this.viewport.addEventListener('pointerleave', this.onViewportPointerLeave, true);
    this.viewport.addEventListener('lostpointercapture', this.onLostPointerCapture);
    this.viewport.addEventListener('contextmenu', (event) => event.preventDefault());
    window.addEventListener('blur', this.onWindowBlur);
  }

  /** Live provider passed into DocumentView so full rebuilds include in-flight strokes. */
  getLiveStrokes = (pageIndex: number): readonly Stroke[] => {
    const list = this.pageLive.get(pageIndex);
    if (!list || list.length === 0) return [];
    return list.map((live) => live.stroke);
  };

  getPenActive(): boolean {
    return this.pressedPens.size > 0 || this.hoverPens.size > 0;
  }

  getTouchPointCount(): number {
    return this.touchPoints.size;
  }

  isGestureActive(): boolean {
    return this.gesture !== null;
  }

  // ---------------------------------------------------------------------------
  // Pointer event entry points
  // ---------------------------------------------------------------------------

  private onPointerDown = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const kind = pointerKind(event);
    if ((kind === 'mouse' || kind === 'pen') && event.button !== 0) return;
    const cfg = this.deps.getConfig();
    const store = this.deps.getStore();
    if (!store) return;
    // A queued zoom/resize backing rebuild settles HERE, before capture and
    // before any pointermove can arrive. It is never allowed to fire mid-stroke.
    this.view.flushPendingSizeChanges();
    this.capturePointer(event);

    if (kind === 'pen') {
      this.hoverPens.add(event.pointerId);
      this.pressedPens.add(event.pointerId);
      if (cfg.mode === 'draw') {
        this.enforcePenHoverPriority();
        this.enforcePressedPenPriority();
      }
    }

    if (kind === 'touch') {
      this.onTouchDown(event, cfg);
      return;
    }

    // Mouse or pen
    if (cfg.mode === 'browse') {
      this.beginPan(event.pointerId, kind, event.clientX, event.clientY);
      return;
    }

    this.activeNonTouchIds.add(event.pointerId);
    this.suppressTouchInteractionsForNonTouch();
    this.beginToolAction(event, cfg, false);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const id = event.pointerId;
    const kind = pointerKind(event);

    if (kind === 'pen') {
      this.hoverPens.add(id);
      const cfg = this.deps.getConfig();
      if (cfg.mode === 'draw') this.enforcePenHoverPriority();
    }

    const live = this.liveByPointer.get(id);
    if (live) {
      const tp = this.touchPoints.get(id);
      if (tp) { tp.x = event.clientX; tp.y = event.clientY; if (tp.suppressed) return; }
      this.appendLiveSamples(live, event);
      return;
    }

    if (this.pan && this.pan.pointerId === id) {
      const dx = event.clientX - this.pan.lastX;
      const dy = event.clientY - this.pan.lastY;
      this.pan.lastX = event.clientX;
      this.pan.lastY = event.clientY;
      this.viewport.scrollLeft -= dx;
      this.viewport.scrollTop -= dy;
      return;
    }

    const tp = this.touchPoints.get(id);
    if (tp) {
      tp.x = event.clientX;
      tp.y = event.clientY;
      if (tp.suppressed || tp.isPalm) return;
      if (this.gesture && this.gesture.pointerIds.includes(id)) {
        this.scheduleGestureFlush();
        return;
      }
    }

    if (this.erasers.has(id)) {
      this.moveEraser(id, event);
      return;
    }
    if (this.lasers.has(id)) {
      this.moveLaser(id, event);
    }
  };

  private onPointerUp = (event: PointerEvent): void => {
    this.endPointer(event, false);
  };

  private onPointerCancel = (event: PointerEvent): void => {
    this.endPointer(event, true);
  };

  private onPointerOver = (event: PointerEvent): void => {
    if (pointerKind(event) !== 'pen') return;
    this.hoverPens.add(event.pointerId);
    const cfg = this.deps.getConfig();
    if (cfg.mode === 'draw') this.enforcePenHoverPriority();
  };

  private onViewportPointerLeave = (event: PointerEvent): void => {
    if (pointerKind(event) !== 'pen') return;
    const id = event.pointerId;
    if (this.liveByPointer.has(id)) return; // capture is active, drawing continues
    this.hoverPens.delete(id);
  };

  private onLostPointerCapture = (event: PointerEvent): void => {
    if (this.destroyed) return;
    const id = event.pointerId;
    const canvas = this.pointerCaptures.get(id);
    if (canvas?.hasPointerCapture(id)) return;
    if (this.isTrackingPointer(id)) {
      this.endPointer(event, true);
    } else {
      this.pointerCaptures.delete(id);
    }
  };

  private onWindowBlur = (): void => {
    // Losing the application while a finger/pen is down should never leave a
    // half-finished stroke or a stuck gesture behind.
    if (this.liveByPointer.size > 0 || this.gesture || this.pan || this.erasers.size > 0 || this.lasers.size > 0) {
      this.cancelAllInput(false);
    }
    this.pressedPens.clear();
    this.hoverPens.clear();
    this.releaseAllCaptures();
  };

  private endPointer(event: PointerEvent, canceled: boolean): void {
    if (this.destroyed) return;
    const id = event.pointerId;
    const kind = pointerKind(event);

    if (kind === 'pen') {
      this.pressedPens.delete(id);
      if (canceled) this.hoverPens.delete(id);
    }

    if (this.liveByPointer.has(id)) this.finishLiveStroke(id, canceled);
    this.erasers.delete(id);
    if (this.lasers.has(id)) this.removeLaser(id);
    if (this.pan?.pointerId === id) this.pan = null;
    this.activeNonTouchIds.delete(id);

    if (this.touchPoints.has(id)) this.endTouchPointer(id);
    if (canceled && kind === 'touch' && this.pressedPens.size === 0) {
      // A canceled touch must not keep the app in a half-gesture state.
    }

    this.releaseCapture(id);
    this.syncProtectedPages();
  }

  private capturePointer(event: PointerEvent): void {
    const target = event.target instanceof Element ? event.target.closest<HTMLCanvasElement>('canvas.ink-live') : null;
    if (!target) return;
    try {
      // Capture on the visible drawing canvas, not the scrolling viewport, so
      // strokes keep receiving pointermove even if the pen leaves the canvas
      // (or the page) while the button is still down.
      target.setPointerCapture(event.pointerId);
      this.pointerCaptures.set(event.pointerId, target);
    } catch { /* synthetic pointer or a pointer that is already gone */ }
  }

  private releaseCapture(id: number): void {
    const target = this.pointerCaptures.get(id);
    if (!target) return;
    this.pointerCaptures.delete(id);
    try { if (target.hasPointerCapture(id)) target.releasePointerCapture(id); } catch { /* already released */ }
  }

  private releaseAllCaptures(): void {
    for (const [id, target] of Array.from(this.pointerCaptures.entries())) {
      try { if (target.hasPointerCapture(id)) target.releasePointerCapture(id); } catch { /* already released */ }
    }
    this.pointerCaptures.clear();
  }

  // ---------------------------------------------------------------------------
  // Pen priority, palm rejection, touch state machine
  // ---------------------------------------------------------------------------

  private onTouchDown(event: PointerEvent, cfg: DrawingConfig): void {
    const id = event.pointerId;
    const isPalm = exceedsPalmThreshold('touch', event.width, event.height, cfg.palmThreshold);
    const tp: TouchPoint = {
      pointerId: id, x: event.clientX, y: event.clientY, isPalm, suppressed: isPalm,
      downAt: performance.now(), startedDrawing: false,
    };
    this.touchPoints.set(id, tp);

    if (isPalm) return; // palm contact: ignore this pointer completely
    if (this.gesture) { tp.suppressed = true; return; } // extra fingers during pinch are ignored
    if (cfg.mode === 'draw' && (this.pressedPens.size > 0 || this.activeNonTouchIds.size > 0)) {
      tp.suppressed = true;
      return;
    }
    if (this.gestureLocked) { tp.suppressed = true; return; }

    const eligible = Array.from(this.touchPoints.values()).filter((t) => !t.isPalm && !t.suppressed);
    if (eligible.length >= 2) {
      const prior = eligible.filter((t) => t.pointerId !== id);
      const earliestDown = Math.min(...prior.map((t) => t.downAt));
      const concurrentWriter = prior.every((t) => t.startedDrawing) && performance.now() - earliestDown > GESTURE_START_WINDOW_MS;
      if (concurrentWriter) {
        // Another finger has already been writing for a while: this is a second
        // simultaneous writer, not the start of a pinch. Each pointer keeps its own
        // live stroke and takes its colour/width from the toolbar at this moment.
        if (this.pressedPens.size > 0 || this.hoverPens.size > 0) return;
        if (!canFingerDraw({ onlyPen: cfg.onlyPen, fingerDraw: cfg.fingerDraw, penActive: false })) return;
        tp.startedDrawing = this.beginToolAction(event, cfg, true);
        return;
      }
      // Two fingers landing nearly together (or fingers that were only browsing so
      // far) are a pan/zoom gesture. Wet ink from the first finger is discarded.
      this.beginGesture(eligible[0], eligible[1], cfg);
      return;
    }
    if (cfg.mode === 'browse') {
      // Single-finger drag pans in browse mode regardless of finger-draw setting.
      if (eligible.length === 1 && eligible[0].pointerId === id) this.beginPan(id, 'touch', event.clientX, event.clientY);
      return;
    }

    // Draw mode, one finger. It becomes ink/eraser/laser only when finger drawing
    // is enabled and no pen is in range. A lone ignored finger can still be the
    // first finger of a two-finger pan/zoom.
    if (eligible.length !== 1 || eligible[0].pointerId !== id) return;
    if (this.pressedPens.size > 0 || this.hoverPens.size > 0) return;
    if (!canFingerDraw({ onlyPen: cfg.onlyPen, fingerDraw: cfg.fingerDraw, penActive: false })) return;
    tp.startedDrawing = this.beginToolAction(event, cfg, true);
  }

  private endTouchPointer(id: number): void {
    const wasInGesture = this.gesture?.pointerIds.includes(id) ?? false;
    if (wasInGesture) {
      this.flushGestureNow();
      this.cancelGestureRaf();
      this.gesture = null;
      this.view.setInteractionActive(false);
      this.gestureLocked = this.touchPoints.size - 1 > 0;
    }
    if (this.pan?.pointerId === id) this.pan = null;
    this.touchPoints.delete(id);
    if (this.touchPoints.size === 0) {
      this.gestureLocked = false;
      if (this.gesture) {
        this.cancelGestureRaf();
        this.gesture = null;
        this.view.setInteractionActive(false);
      }
    }
  }

  private beginPan(pointerId: number, pointerType: PointerKind, x: number, y: number): void {
    this.pan = { pointerId, pointerType, lastX: x, lastY: y };
  }

  private beginGesture(a: TouchPoint, b: TouchPoint, cfg: DrawingConfig): void {
    const geo = pinchGeometry(a.x, a.y, b.x, b.y);
    const anchor = this.view.getAnchorAt(geo.centerX, geo.centerY);
    if (!anchor) return;
    // The first finger may already have left ink; entering a two-finger gesture
    // discards that uncommitted stroke so no stray mark remains.
    this.cancelTouchDrawingInteractions(new Set([a.pointerId, b.pointerId]));
    this.pan = null;
    this.gesture = {
      pointerIds: [a.pointerId, b.pointerId],
      startDistance: Math.max(1, geo.distance),
      startZoom: this.view.zoom,
      anchor,
    };
    this.gestureLocked = true;
    this.view.setInteractionActive(true);
  }

  private scheduleGestureFlush(): void {
    if (this.gestureRaf) return;
    this.gestureRaf = requestAnimationFrame(() => {
      this.gestureRaf = 0;
      this.flushGestureNow();
    });
  }

  private cancelGestureRaf(): void {
    if (this.gestureRaf) { cancelAnimationFrame(this.gestureRaf); this.gestureRaf = 0; }
  }

  private flushGestureNow(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    const a = this.touchPoints.get(gesture.pointerIds[0]);
    const b = this.touchPoints.get(gesture.pointerIds[1]);
    if (!a || !b) return;
    const geo = pinchGeometry(a.x, a.y, b.x, b.y);
    const zoom = scaledPinchZoom(gesture.startZoom, gesture.startDistance, geo.distance, MIN_ZOOM, MAX_ZOOM);
    // Center movement translates the page (anchor follows fingers); distance
    // ratio changes scale. Both happen in document-page coordinates.
    this.view.applyZoom(zoom, { ...gesture.anchor, clientX: geo.centerX, clientY: geo.centerY });
  }

  /** Pen hovering or pressed: no touch pointer may start or continue wet ink. */
  private enforcePenHoverPriority(): void {
    const cfg = this.deps.getConfig();
    if (cfg.mode !== 'draw' || this.hoverPens.size === 0) return;
    // Cancel wet ink/eraser/laser effects but keep the fingers as gesture
    // candidates: two-finger pan/zoom remains usable while a pen is hovering.
    for (const [id, live] of Array.from(this.liveByPointer.entries())) {
      if (live.pointerType === 'touch') this.finishLiveStroke(id, true);
    }
    for (const [id, eraser] of Array.from(this.erasers.entries())) {
      if (eraser.pointerType === 'touch') this.erasers.delete(id);
    }
    for (const [id, laser] of Array.from(this.lasers.entries())) {
      if (laser.pointerType === 'touch') this.removeLaser(id);
    }
  }

  /** A pressed pen takes priority even over a two-finger gesture. */
  private enforcePressedPenPriority(): void {
    const cfg = this.deps.getConfig();
    if (cfg.mode !== 'draw' || this.pressedPens.size === 0) return;
    this.cancelGestureRaf();
    if (this.gesture) {
      this.gesture = null;
      this.view.setInteractionActive(false);
    }
    this.cancelTouchDrawingInteractions(new Set());
    for (const tp of this.touchPoints.values()) tp.suppressed = true;
    if (this.touchPoints.size > 0) this.gestureLocked = true;
  }

  /** A mouse or pen is actively drawing: protect that stroke from touch gestures. */
  private suppressTouchInteractionsForNonTouch(): void {
    this.cancelGestureRaf();
    if (this.gesture) {
      this.gesture = null;
      this.view.setInteractionActive(false);
    }
    if (this.pan?.pointerType === 'touch') this.pan = null;
    this.cancelTouchDrawingInteractions(new Set());
    for (const tp of this.touchPoints.values()) tp.suppressed = true;
    if (this.touchPoints.size > 0) this.gestureLocked = true;
  }

  private cancelTouchDrawingInteractions(preserveIds: Set<number>): void {
    for (const [id, live] of Array.from(this.liveByPointer.entries())) {
      if (live.pointerType !== 'touch') continue;
      if (!preserveIds.has(id)) {
        const tp = this.touchPoints.get(id);
        if (tp) tp.suppressed = true;
      }
      this.finishLiveStroke(id, true);
    }
    for (const [id, eraser] of Array.from(this.erasers.entries())) {
      if (eraser.pointerType !== 'touch') continue;
      this.erasers.delete(id);
      if (!preserveIds.has(id)) {
        const tp = this.touchPoints.get(id);
        if (tp) tp.suppressed = true;
      }
    }
    for (const [id, laser] of Array.from(this.lasers.entries())) {
      if (laser.pointerType !== 'touch') continue;
      this.removeLaser(id);
      if (!preserveIds.has(id)) {
        const tp = this.touchPoints.get(id);
        if (tp) tp.suppressed = true;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Tools: ink, eraser, laser
  // ---------------------------------------------------------------------------

  private beginToolAction(event: PointerEvent, cfg: DrawingConfig, isTouch: boolean): boolean {
    if (cfg.tool === 'pen' || cfg.tool === 'highlighter') {
      const record = this.view.recordFromTarget(event.target);
      if (!record) return false;
      this.beginLiveStroke(event, record, cfg, isTouch);
      return true;
    }
    if (cfg.tool === 'eraser') {
      const record = this.view.recordFromTarget(event.target);
      if (!record) return false;
      this.beginEraser(event, cfg, isTouch);
      return true;
    }
    this.beginLaser(event, isTouch);
    return true;
  }

  private beginLiveStroke(event: PointerEvent, record: PageRecord, cfg: DrawingConfig, isTouch: boolean): void {
    const kind = pointerKind(event);
    // getBoundingClientRect() is read exactly once for the whole stroke. Every
    // coalesced sample, move and curve flush reuses this page/client mapping.
    const mapping = this.view.capturePageInputMapping(record);
    const p = mapClientToPage(mapping, event.clientX, event.clientY);
    const pressure = normalizePressure(kind === 'touch' ? 'touch' : kind, event.pressure);
    const tool = cfg.tool === 'highlighter' ? 'highlighter' : 'pen';
    const width = tool === 'highlighter' ? cfg.baseWidth * 2.2 : cfg.baseWidth;
    const id = 'live-' + event.pointerId;
    const stroke: Stroke = {
      id,
      color: cfg.color.toLowerCase(),
      width,
      tool,
      points: [[p.x, p.y, pressure] as Point],
      bbox: { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y },
    };
    const live: LiveStroke = { pointerId: event.pointerId, pointerType: kind, pageIndex: record.index, stroke, mapping, lastPaintedIndex: 0 };
    this.liveByPointer.set(event.pointerId, live);
    const list = this.pageLive.get(record.index) ?? [];
    list.push(live);
    this.pageLive.set(record.index, list);
    notifyLiveStrokeStarted();
    // First ink is synchronous: no rAF wait on pointerdown. Reuse the exact
    // incremental painter at index 0 (opaque pen: pressure-width round dot;
    // lastPaintedIndex=1). Highlighter produces no live dot and logically
    // consumes its single point exactly as a first rAF flush did.
    live.lastPaintedIndex = this.view.appendLiveInk(record.index, stroke, 0);
    this.lastLiveFlushAt = performance.now();
    this.syncProtectedPages();
    void isTouch;
  }

  private appendLiveSamples(live: LiveStroke, event: PointerEvent): void {
    const record = this.view.getLoadedRecord(live.pageIndex);
    if (!record) return;
    let samples: PointerEvent[] = [event];
    try {
      if (typeof event.getCoalescedEvents === 'function') {
        const coalesced = event.getCoalescedEvents();
        if (coalesced.length > 0) {
          samples = Array.from(coalesced);
          // Some Chromium builds return only the earlier coalesced samples.
          // Always include the dispatched event itself as the final sample.
          const last = samples[samples.length - 1];
          if (last.clientX !== event.clientX || last.clientY !== event.clientY || last.pressure !== event.pressure) {
            samples.push(event);
          }
        }
      }
    } catch { samples = [event]; }
    let added = false;
    for (const sample of samples) {
      if (this.appendLivePoint(live, record, sample.clientX, sample.clientY, sample.pressure)) added = true;
    }
    if (added) {
      this.dirtyLivePages.add(live.pageIndex);
      queueLiveInputTimestamp(live.pointerId, event.timeStamp);
      this.flushLiveSoon();
    }
  }

  private appendLivePoint(live: LiveStroke, record: PageRecord, clientX: number, clientY: number, rawPressure: number): boolean {
    void record; // resolved once at pointerdown; never re-read layout per sample
    const mapping = live.mapping;
    const x = clamp((clientX - mapping.left) * mapping.scaleX, 0, mapping.pageWidth);
    const y = clamp((clientY - mapping.top) * mapping.scaleY, 0, mapping.pageHeight);
    const points = live.stroke.points;
    const last = points[points.length - 1];
    const dx = x - last[0];
    const dy = y - last[1];
    if (dx * dx + dy * dy < MIN_POINT_DISTANCE * MIN_POINT_DISTANCE) return false;
    const pressure = normalizePressure(live.pointerType, rawPressure);
    points.push([x, y, pressure]);
    return true;
  }

  private scheduleLiveFlush(): void {
    if (this.liveRaf) return;
    this.liveRaf = requestAnimationFrame(() => {
      this.liveRaf = 0;
      if (this.dirtyLivePages.size === 0) return;
      // Coalescing rAF paint: do not move the synchronous-rate timestamp here.
      // Otherwise an input arriving right after every rAF would always look <4ms
      // old and could starve synchronous flushes forever; only a sync paint updates it.
      this.flushLive();
    });
  }

  /** ≥4 ms since the last paint: flush in the input event. Faster input coalesces into rAF. */
  private flushLiveSoon(): void {
    if (!this.liveRaf && performance.now() - this.lastLiveFlushAt >= LIVE_FLUSH_INTERVAL_MS) {
      this.flushLive();
      this.lastLiveFlushAt = performance.now();
      return;
    }
    this.scheduleLiveFlush();
  }

  /** Pointerup barrier: paint any queued incremental prefix now, cancel the redundant rAF. */
  private flushPendingLivePrefix(): void {
    if (this.liveRaf) { cancelAnimationFrame(this.liveRaf); this.liveRaf = 0; }
    if (this.dirtyLivePages.size > 0) this.flushLive();
    this.lastLiveFlushAt = performance.now();
  }

  /**
   * One incremental dynamic-layer pass per animation frame, scheduled by
   * pointerdown and pointermove. For each active stroke only the newly finalized
   * quadratic pieces [lastPaintedIndex, points.length) are appended to ink-live.
   * There is no clearRect here, no full-point traversal, and no static-history
   * work, so frame cost is O(points added since the previous frame). The hot
   * path also performs no layout reads and allocates no point slices/arrays.
   */
  private flushLive(): void {
    if (this.dirtyLivePages.size === 0) return;
    const diagnosticToken = beginLiveFlushTiming();
    let timedPointers: number[] | null = diagnosticToken >= 0 ? [] : null;
    for (const pageIndex of this.dirtyLivePages) {
      const record = this.view.getLoadedRecord(pageIndex);
      if (!record?.liveCtx) continue;
      const active = this.pageLive.get(pageIndex);
      if (!active || active.length === 0) continue;
      for (const live of active) {
        if (live.lastPaintedIndex >= live.stroke.points.length) continue;
        live.lastPaintedIndex = this.view.appendLiveInk(pageIndex, live.stroke, live.lastPaintedIndex);
        if (timedPointers) timedPointers.push(live.pointerId);
      }
    }
    this.dirtyLivePages.clear();
    endLiveFlushTiming(diagnosticToken, timedPointers ?? undefined);
  }

  private rebuildLiveLayer(pageIndex: number): void {
    const record = this.view.getLoadedRecord(pageIndex);
    if (record) this.view.redrawLiveLayer(record);
    this.dirtyLivePages.delete(pageIndex);
  }

  private finishLiveStroke(pointerId: number, canceled: boolean): void {
    const live = this.liveByPointer.get(pointerId);
    if (!live) return;
    const valid = !canceled && live.stroke.points.length > 0;
    // A move may have been coalesced into the pending rAF. Complete all of its
    // incremental pieces now, then append the final half-piece synchronously.
    // Notify after measuring that flush so its latency is recorded and the HUD
    // clears to idle when the last held stroke ends.
    if (valid) this.flushPendingLivePrefix();
    notifyLiveStrokeEnded(pointerId);
    this.liveByPointer.delete(pointerId);
    const list = this.pageLive.get(live.pageIndex);
    const orderedBeforeUp = list ? list.slice() : [];
    if (list) {
      const index = list.indexOf(live);
      if (index >= 0) list.splice(index, 1);
      if (list.length === 0) this.pageLive.delete(live.pageIndex);
    }

    if (valid) {
      if (live.stroke.tool === 'pen') {
        // Opaque: append only the missing final half-piece to ink-live. The
        // pointer sees the exact endpoint before the static commit is deferred.
        this.view.finishLiveStrokeToEndpoint(live.pageIndex, live.stroke);
      } else if (live.stroke.tool === 'highlighter') {
        // Translucent: repaint as one complete path in original z-order. A
        // separate tail stroke would double-composite alpha at the join.
        this.view.redrawLiveLayerWithFinished(live.pageIndex, orderedBeforeUp.map((entry) => entry.stroke), live.stroke);
        this.dirtyLivePages.delete(live.pageIndex);
      }
      this.lastLiveFlushAt = performance.now();
    }

    const store = this.deps.getStore();
    if (valid && store) {
      // Store/history/base-layer work belongs to the next animation frame, not
      // this pointerup. A following pointerdown can draw its first dot at once.
      this.pendingCommits.push({ store, pageIndex: live.pageIndex, stroke: live.stroke });
      if (!this.pendingCommitRaf) {
        this.pendingCommitRaf = requestAnimationFrame(() => {
          this.pendingCommitRaf = 0;
          this.flushPendingCommits();
        });
      }
    } else {
      this.rebuildLiveLayer(live.pageIndex);
    }
    this.syncProtectedPages();
  }

  /**
   * Commit already-finished pointerups now. Save/open/close/undo/redo/clear and
   * switching to the eraser call this barrier so the deferred store additions and
   * history are visible to those operations. Normal pen hot paths never call it.
   */
  flushPendingCommits(): void {
    if (this.pendingCommitRaf) { cancelAnimationFrame(this.pendingCommitRaf); this.pendingCommitRaf = 0; }
    while (this.pendingCommits.length > 0) {
      const pending = this.pendingCommits.shift()!;
      const committed = pending.store.addStroke(pending.pageIndex, {
        color: pending.stroke.color,
        width: pending.stroke.width,
        tool: pending.stroke.tool,
        points: pending.stroke.points,
      });
      // Only the finished stroke is added to base. The live layer is cleared/rebuilt
      // only when a translucent retired copy or the last writer requires it.
      this.view.commitStrokeToBase(pending.pageIndex, committed);
      const remaining = this.pageLive.get(pending.pageIndex)?.length ?? 0;
      if (!(pending.stroke.tool === 'pen' && remaining > 0)) {
        this.rebuildLiveLayer(pending.pageIndex);
      }
      this.deps.onMutated({ kind: 'add', pages: [pending.pageIndex] });
    }
  }

  private beginEraser(event: PointerEvent, _cfg: DrawingConfig, _isTouch: boolean): void {
    // An eraser tap is a discrete action, not the next pen-down hot path: include
    // a just-finished pen in history before hit-testing its stroke.
    this.flushPendingCommits();
    const id = event.pointerId;
    this.erasers.set(id, {
      pointerId: id,
      pointerType: pointerKind(event),
      lastX: event.clientX,
      lastY: event.clientY,
    });
    this.eraseAtClient(event.clientX, event.clientY);
  }

  private moveEraser(id: number, event: PointerEvent): void {
    const eraser = this.erasers.get(id);
    if (!eraser) return;
    const dx = event.clientX - eraser.lastX;
    const dy = event.clientY - eraser.lastY;
    if (dx * dx + dy * dy < 4) return;
    eraser.lastX = event.clientX;
    eraser.lastY = event.clientY;
    this.eraseAtClient(event.clientX, event.clientY);
  }

  /** Per-stroke eraser: geometry hit-testing, never pixel-erasing the bitmap. */
  private eraseAtClient(clientX: number, clientY: number): void {
    const store = this.deps.getStore();
    if (!store) return;
    const record = this.view.recordAtClient(clientX, clientY);
    if (!record) return;
    const { x, y } = this.view.logicalPoint(record, clientX, clientY);
    const tolerance = Math.max(6, 9 / Math.max(0.1, this.view.zoom));
    const hits = store.getPageStrokes(record.index).filter((stroke) => strokeContains(stroke, x, y, tolerance));
    if (hits.length === 0) return;
    for (const stroke of hits) store.eraseStroke(record.index, stroke.id);
    this.view.redrawPage(record.index);
    this.dirtyLivePages.delete(record.index);
    this.deps.onMutated({ kind: 'erase', pages: [record.index] });
  }

  private ensureLaserLayer(): HTMLDivElement {
    if (this.laserLayer) return this.laserLayer;
    const layer = document.createElement('div');
    layer.className = 'laser-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
    this.laserLayer = layer;
    return layer;
  }

  private beginLaser(event: PointerEvent, _isTouch: boolean): void {
    const dot = document.createElement('div');
    dot.className = 'laser-dot';
    dot.dataset.pointerId = String(event.pointerId);
    dot.style.left = event.clientX + 'px';
    dot.style.top = event.clientY + 'px';
    const core = document.createElement('span');
    core.className = 'laser-core';
    dot.appendChild(core);
    this.ensureLaserLayer().appendChild(dot);
    this.lasers.set(event.pointerId, { dot, pointerType: pointerKind(event) });
  }

  private moveLaser(id: number, event: PointerEvent): void {
    const laser = this.lasers.get(id);
    if (!laser) return;
    laser.dot.style.left = event.clientX + 'px';
    laser.dot.style.top = event.clientY + 'px';
  }

  private removeLaser(id: number): void {
    const laser = this.lasers.get(id);
    if (!laser) return;
    laser.dot.remove();
    this.lasers.delete(id);
  }

  // ---------------------------------------------------------------------------
  // History, clear, protected pages, reset
  // ---------------------------------------------------------------------------

  undo(): boolean {
    this.flushPendingCommits();
    const store = this.deps.getStore();
    if (!store) return false;
    const change = store.undo();
    if (!change) return false;
    this.redrawAfterHistory(change.pages);
    this.deps.onMutated({ kind: 'undo', pages: change.pages });
    return true;
  }

  redo(): boolean {
    this.flushPendingCommits();
    const store = this.deps.getStore();
    if (!store) return false;
    const change = store.redo();
    if (!change) return false;
    this.redrawAfterHistory(change.pages);
    this.deps.onMutated({ kind: 'redo', pages: change.pages });
    return true;
  }

  clearAll(): boolean {
    this.flushPendingCommits();
    const store = this.deps.getStore();
    if (!store) return false;
    if (store.strokeCount === 0) return false;
    // Discard any half-finished strokes first: after a confirmed clear nothing
    // that was being drawn before the confirmation can appear afterwards.
    this.cancelAllLiveStrokes();
    const pages = store.allPages().map((p) => p.pageIndex);
    if (!store.clearAll()) return false;
    this.redrawAfterHistory(pages);
    this.deps.onMutated({ kind: 'clear', pages });
    return true;
  }

  private redrawAfterHistory(pages: number[]): void {
    const unique = new Set(pages);
    for (const pageIndex of unique) {
      this.view.redrawPage(pageIndex);
      this.dirtyLivePages.delete(pageIndex);
    }
  }

  private cancelAllLiveStrokes(): void {
    for (const id of Array.from(this.liveByPointer.keys())) this.finishLiveStroke(id, true);
  }

  private syncProtectedPages(): void {
    const pages = new Set<number>();
    for (const live of this.liveByPointer.values()) pages.add(live.pageIndex);
    const current = this.view.protectedPages;
    if (pages.size === current.size && Array.from(pages).every((p) => current.has(p))) return;
    this.view.setProtectedPages(pages);
  }

  private isTrackingPointer(id: number): boolean {
    return this.liveByPointer.has(id) || this.touchPoints.has(id) || this.erasers.has(id) || this.lasers.has(id) || this.pan?.pointerId === id;
  }

  /**
   * Cancel all gesture, live stroke, laser and eraser state. If keepDocumentView
   * is true the view stays on its current document; otherwise the caller is
   * expected to reset/reload the view immediately afterwards.
   */
  cancelAllInput(keepDocumentView: boolean): void {
    // Already-lifted strokes are finished work: commit them before reset/teardown.
    this.flushPendingCommits();
    this.cancelGestureRaf();
    if (this.gesture) {
      this.gesture = null;
      this.view.setInteractionActive(false);
    }
    this.gestureLocked = false;
    this.pan = null;
    this.cancelAllLiveStrokes();
    if (this.liveRaf) { cancelAnimationFrame(this.liveRaf); this.liveRaf = 0; }
    this.lastLiveFlushAt = -Infinity;
    this.dirtyLivePages.clear();
    this.erasers.clear();
    for (const id of Array.from(this.lasers.keys())) this.removeLaser(id);
    this.touchPoints.clear();
    this.pressedPens.clear();
    this.hoverPens.clear();
    this.activeNonTouchIds.clear();
    this.liveByPointer.clear();
    this.pageLive.clear();
    this.releaseAllCaptures();
    this.view.setProtectedPages(new Set());
    if (keepDocumentView) this.view.refreshLoadedPages(false);
    void keepDocumentView;
  }
}
