import { renderAsync } from 'docx-preview';
import { clamp, type AnnotationStore, type Stroke } from './annotations';
import type { LoadedDocument } from '../shared/contracts';
import { clearCanvas, drawLiveStrokeFinalTail, drawLiveStrokeIncrement, drawWholeStroke } from './ink';
import { computeCanvasBacking } from './canvas-metrics';

export interface ViewElements {
  viewport: HTMLElement;
  stage: HTMLElement;
  pages: HTMLElement;
  styleHost: HTMLElement;
  staging: HTMLElement;
}

export interface ZoomAnchor {
  pageIndex: number;
  fx: number;
  fy: number;
  clientX: number;
  clientY: number;
}

export interface PageInputMapping {
  pageWidth: number;
  pageHeight: number;
  /** Viewport/client offset of the page's live canvas, captured once at pointerdown. */
  left: number;
  top: number;
  /** Logical page units per CSS client pixel. */
  scaleX: number;
  scaleY: number;
}

export interface PageRecord {
  index: number;
  shell: HTMLDivElement;
  section: HTMLElement;
  width: number;
  height: number;
  loaded: boolean;
  baseCanvas: HTMLCanvasElement | null;
  liveCanvas: HTMLCanvasElement | null;
  baseCtx: CanvasRenderingContext2D | null;
  liveCtx: CanvasRenderingContext2D | null;
}

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 3.0;

const DOCX_OPTIONS = {
  className: 'docx',
  inWrapper: true,
  ignoreWidth: false,
  ignoreHeight: false,
  ignoreFonts: false,
  breakPages: true,
  debug: false,
  experimental: false,
  trimXmlDeclaration: true,
  ignoreLastRenderedPageBreak: false,
  renderHeaders: true,
  renderFooters: true,
  renderFootnotes: true,
  renderEndnotes: true,
  useBase64URL: true,
  renderChanges: false,
  renderComments: false,
  renderAltChunks: false,
  hideWrapperOnPrint: false,
};

/**
 * Read-only Word document view. docx-preview does the initial rendering once;
 * each rendered section is then owned by a page shell. Pages far from the
 * viewport are detached from the DOM (and their canvases are released) and
 * re-attached lazily. No code path writes to the .docx.
 */
export class DocumentView {
  readonly viewport: HTMLElement;
  readonly stage: HTMLElement;
  readonly pagesEl: HTMLElement;
  readonly styleHost: HTMLElement;
  readonly staging: HTMLElement;
  readonly records: PageRecord[] = [];
  store: AnnotationStore | null = null;
  liveStrokesProvider: (pageIndex: number) => readonly Stroke[] = () => [];
  /** Called after a full live-layer redraw so the controller can resync painted prefixes. */
  onLiveLayerRebuilt: ((pageIndex: number) => void) | null = null;
  onStateChange: (() => void) | null = null;
  protectedPages = new Set<number>();
  zoom = 1;
  private maxPageWidth = 1;
  private loadSeq = 0;
  private viewportRaf = 0;
  private sizeSettleTimer: number | null = null;
  private pendingResizeLayout = false;
  private sizeSettleDeferred = false;
  private interactionActive = false;
  private destroyed = false;

  constructor(elements: ViewElements) {
    this.viewport = elements.viewport;
    this.stage = elements.stage;
    this.pagesEl = elements.pages;
    this.styleHost = elements.styleHost;
    this.staging = elements.staging;
    this.viewport.addEventListener('scroll', this.handleScroll, { passive: true });
    window.addEventListener('resize', this.handleWindowResize, { passive: true });
    window.addEventListener('beforeunload', () => { this.destroyed = true; }, { once: true });
  }

  get pageCount(): number {
    return this.records.length;
  }

  get loadedPageIndices(): number[] {
    return this.records.filter((r) => r.loaded).map((r) => r.index);
  }

  get isInteracting(): boolean {
    return this.interactionActive;
  }

  private handleScroll = (): void => {
    if (this.destroyed || this.interactionActive) return;
    if (this.viewportRaf) return;
    this.viewportRaf = requestAnimationFrame(() => {
      this.viewportRaf = 0;
      this.updateVirtualPages();
      this.onStateChange?.();
    });
  };

  private handleWindowResize = (): void => {
    if (this.destroyed || this.records.length === 0) return;
    // Only canvas backing sizes are debounced. The realtime ink path never
    // calls this: pointermove paints increments into the existing backing.
    this.pendingResizeLayout = true;
    this.scheduleSizeSettle();
  };

  /** One backing rebuild after continuous zoom/resize input has been quiet for 120 ms. */
  private scheduleSizeSettle(): void {
    if (this.destroyed) return;
    if (this.sizeSettleTimer !== null) clearTimeout(this.sizeSettleTimer);
    this.sizeSettleTimer = window.setTimeout(() => {
      this.sizeSettleTimer = null;
      this.runSizeSettle();
    }, 120);
  }

  private runSizeSettle(): void {
    if (this.destroyed) return;
    if (this.records.length === 0) { this.pendingResizeLayout = false; this.sizeSettleDeferred = false; return; }
    // A live touch/pen stroke or a pinch gesture owns the canvas right now.
    // Defer the backing swap until all active ink is finished (then the normal
    // full render restores committed + active ink at the new resolution).
    if (this.interactionActive || this.protectedPages.size > 0) { this.sizeSettleDeferred = true; return; }
    this.sizeSettleDeferred = false;
    if (this.pendingResizeLayout) {
      this.pendingResizeLayout = false;
      this.keepViewportCenterWhile(() => this.layoutStage());
    }
    this.refreshLoadedPages(false);
    this.updateVirtualPages();
    this.onStateChange?.();
  }

  /** Settle a pending zoom/resize before a new live stroke starts, never during pointermove. */
  flushPendingSizeChanges(): void {
    if (this.destroyed || this.interactionActive || this.protectedPages.size > 0) return;
    if (this.sizeSettleTimer === null && !this.pendingResizeLayout && !this.sizeSettleDeferred) return;
    if (this.sizeSettleTimer !== null) { clearTimeout(this.sizeSettleTimer); this.sizeSettleTimer = null; }
    this.sizeSettleDeferred = false;
    this.runSizeSettle();
  }

  private cancelPendingSizeSettle(): void {
    if (this.sizeSettleTimer !== null) { clearTimeout(this.sizeSettleTimer); this.sizeSettleTimer = null; }
    this.pendingResizeLayout = false;
    this.sizeSettleDeferred = false;
  }

  private keepViewportCenterWhile(action: () => void): void {
    const rect = this.viewport.getBoundingClientRect();
    const anchor = this.getAnchorAt(rect.left + this.viewport.clientWidth / 2, rect.top + this.viewport.clientHeight / 2);
    action();
    if (anchor) this.restoreAnchor(anchor);
  }

  private restoreAnchor(anchor: ZoomAnchor): void {
    const record = this.records[anchor.pageIndex];
    if (!record) return;
    const rect = record.shell.getBoundingClientRect();
    const x = rect.left + anchor.fx * rect.width;
    const y = rect.top + anchor.fy * rect.height;
    this.viewport.scrollLeft += x - anchor.clientX;
    this.viewport.scrollTop += y - anchor.clientY;
  }

  reset(): void {
    this.cancelPendingSizeSettle();
    this.loadSeq++;
    this.records.length = 0;
    this.store = null;
    this.liveStrokesProvider = () => [];
    this.protectedPages.clear();
    this.pagesEl.replaceChildren();
    this.staging.replaceChildren();
    this.styleHost.replaceChildren();
    this.stage.style.width = '0px';
    this.stage.style.height = '0px';
    this.pagesEl.style.transform = 'scale(1)';
    this.zoom = 1;
    this.maxPageWidth = 1;
  }

  private waitForImages(root: HTMLElement): Promise<void> {
    const images = Array.from(root.querySelectorAll('img'));
    const waits = images.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => resolve();
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        setTimeout(done, 1800);
      });
    });
    return Promise.all(waits).then(() => undefined);
  }

  async loadDocument(doc: LoadedDocument, store: AnnotationStore, liveProvider: (pageIndex: number) => readonly Stroke[]): Promise<number> {
    this.cancelPendingSizeSettle();
    const seq = ++this.loadSeq;
    this.records.length = 0;
    this.pagesEl.replaceChildren();
    this.staging.replaceChildren();
    this.styleHost.replaceChildren();
    this.store = store;
    this.liveStrokesProvider = liveProvider;
    this.protectedPages.clear();
    this.stage.style.width = '0px';
    this.stage.style.height = '0px';

    const data = (doc.bytes.buffer as ArrayBuffer).slice(doc.bytes.byteOffset, doc.bytes.byteOffset + doc.bytes.byteLength);
    await renderAsync(data, this.staging, this.styleHost, DOCX_OPTIONS);
    if (seq !== this.loadSeq) return 0;
    await this.waitForImages(this.staging);
    if (seq !== this.loadSeq) return 0;
    try { await document.fonts.ready; } catch { /* font loading is best-effort */ }
    if (seq !== this.loadSeq) return 0;

    const wrapper = this.staging.querySelector<HTMLElement>('.docx-wrapper');
    let sections = wrapper
      ? Array.from(wrapper.children).filter((el): el is HTMLElement => el.tagName === 'SECTION' && el.classList.contains('docx'))
      : [];
    if (sections.length === 0) {
      sections = Array.from(this.staging.querySelectorAll<HTMLElement>('.docx-wrapper > section.docx'));
    }
    if (sections.length === 0) throw new Error('未能从文档中解析出可显示的页面');

    // Read all page sizes before moving sections out of the docx wrapper.
    const measured = sections.map((section) => {
      const rect = section.getBoundingClientRect();
      const width = Math.max(1, Number((rect.width || section.offsetWidth || 1).toFixed(2)));
      const height = Math.max(1, Number((rect.height || section.offsetHeight || 1).toFixed(2)));
      return { section, width, height };
    });

    for (let index = 0; index < measured.length; index++) {
      const { section, width, height } = measured[index];
      const shell = document.createElement('div');
      shell.className = 'page-shell is-unloaded';
      shell.dataset.pageIndex = String(index);
      shell.dataset.logicalWidth = String(width);
      shell.dataset.logicalHeight = String(height);
      shell.style.width = width + 'px';
      shell.style.height = height + 'px';
      shell.setAttribute('aria-label', '第 ' + (index + 1) + ' 页');
      const record: PageRecord = {
        index, shell, section, width, height, loaded: false,
        baseCanvas: null, liveCanvas: null, baseCtx: null, liveCtx: null,
      };
      this.records.push(record);
      this.pagesEl.appendChild(shell);
      shell.appendChild(section);
    }
    wrapper?.remove();
    this.staging.replaceChildren();

    this.maxPageWidth = Math.max(...this.records.map((r) => r.width));
    this.pagesEl.style.width = this.maxPageWidth + 'px';
    const viewportWidth = this.viewport.clientWidth || 1200;
    const rawFit = (viewportWidth - 52) / this.maxPageWidth;
    this.zoom = Math.round(clamp(rawFit, 0.75, 2.25) * 20) / 20;
    this.viewport.scrollTop = 0;
    this.viewport.scrollLeft = 0;
    this.layoutStage();
    this.updateVirtualPages(true);
    this.onStateChange?.();
    return this.records.length;
  }

  private layoutStage(): void {
    if (this.records.length === 0) return;
    this.pagesEl.style.width = this.maxPageWidth + 'px';
    this.pagesEl.style.transform = 'scale(' + this.zoom + ')';
    const scaledW = this.maxPageWidth * this.zoom;
    const viewportW = this.viewport.clientWidth;
    const stageW = Math.max(viewportW, Math.ceil(scaledW));
    const stageH = Math.max(1, Math.ceil(this.pagesEl.offsetHeight * this.zoom));
    this.stage.style.width = stageW + 'px';
    this.stage.style.height = stageH + 'px';
    this.pagesEl.style.left = Math.max(0, Math.round((stageW - scaledW) / 2)) + 'px';
  }

  getAnchorAt(clientX: number, clientY: number): ZoomAnchor | null {
    if (this.records.length === 0) return null;
    let nearest: PageRecord | null = null;
    let nearestDist = Infinity;
    let nearestRect: DOMRect | null = null;
    for (const record of this.records) {
      const rect = record.shell.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return {
          pageIndex: record.index,
          fx: (clientX - rect.left) / rect.width,
          fy: (clientY - rect.top) / rect.height,
          clientX, clientY,
        };
      }
      const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
      const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
      const dist = dx * dx + dy * dy;
      if (dist < nearestDist) { nearestDist = dist; nearest = record; nearestRect = rect; }
    }
    if (!nearest || !nearestRect) return null;
    return {
      pageIndex: nearest.index,
      fx: (clientX - nearestRect.left) / nearestRect.width,
      fy: (clientY - nearestRect.top) / nearestRect.height,
      clientX, clientY,
    };
  }

  getCenterAnchor(): ZoomAnchor | null {
    const rect = this.viewport.getBoundingClientRect();
    return this.getAnchorAt(rect.left + this.viewport.clientWidth / 2, rect.top + this.viewport.clientHeight / 2);
  }

  /** Zoom is bound to a point in page coordinates, never to a raw screen coordinate. */
  applyZoom(nextZoom: number, anchor?: ZoomAnchor | null): number {
    const target = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
    if (this.records.length === 0) { this.zoom = target; return this.zoom; }
    const effectiveAnchor = anchor === undefined ? this.getCenterAnchor() : anchor;
    if (Math.abs(target - this.zoom) < 0.0001) {
      // Pinch-pan with an unchanged scale still moves the anchor with the fingers.
      if (anchor) this.restoreAnchor(anchor);
      return this.zoom;
    }
    this.zoom = target;
    this.layoutStage();
    if (effectiveAnchor) this.restoreAnchor(effectiveAnchor);
    if (!this.interactionActive) this.scheduleSizeSettle();
    return this.zoom;
  }

  zoomBy(delta: number): number {
    return this.applyZoom(Math.round((this.zoom + delta) * 100) / 100);
  }

  setInteractionActive(active: boolean): void {
    if (this.interactionActive === active) return;
    this.interactionActive = active;
    if (!active) {
      // A pinch zoom is already at its final size when the fingers lift.
      if (this.sizeSettleTimer !== null) { clearTimeout(this.sizeSettleTimer); this.sizeSettleTimer = null; }
      this.sizeSettleDeferred = false;
      this.runSizeSettle();
    }
  }

  private canvasBackingSize(record: PageRecord): { bw: number; bh: number; dpr: number; widthLimited: boolean } {
    return computeCanvasBacking(record.width, record.height, this.zoom, window.devicePixelRatio || 1);
  }

  private attachCanvases(record: PageRecord): void {
    const base = document.createElement('canvas');
    base.className = 'ink-base';
    base.dataset.pageIndex = String(record.index);
    base.setAttribute('aria-hidden', 'true');
    const live = document.createElement('canvas');
    live.className = 'ink-live';
    live.dataset.pageIndex = String(record.index);
    live.setAttribute('aria-hidden', 'true');
    base.width = 1; base.height = 1; live.width = 1; live.height = 1;
    // Both layers are absolute children of the document section; together they
    // cover the full page canvas coordinate system without affecting layout.
    record.section.append(base, live);
    record.baseCanvas = base;
    record.liveCanvas = live;
    record.loaded = true;
    record.shell.classList.remove('is-unloaded');
  }

  private syncCanvasSize(record: PageRecord, force: boolean): boolean {
    if (!record.loaded || !record.baseCanvas || !record.liveCanvas) return false;
    const { bw, bh } = this.canvasBackingSize(record);
    if (force || record.baseCanvas.width !== bw || record.baseCanvas.height !== bh) {
      record.baseCanvas.width = bw; record.baseCanvas.height = bh;
      record.liveCanvas.width = bw; record.liveCanvas.height = bh;
      record.baseCtx = record.baseCanvas.getContext('2d', { alpha: true });
      // A normal (synchronized) 2D context is intentional: the live layer is
      // appended incrementally between pointer events, and a reliable
      // compositor update matters more here than the experimental
      // desynchronized canvas path (which can leave stale pixels on Windows).
      record.liveCtx = record.liveCanvas.getContext('2d', { alpha: true });
      return true;
    }
    if (!record.baseCtx) record.baseCtx = record.baseCanvas.getContext('2d', { alpha: true });
    if (!record.liveCtx) record.liveCtx = record.liveCanvas.getContext('2d', { alpha: true });
    return false;
  }

  private configureContexts(record: PageRecord): void {
    if (!record.baseCanvas || !record.liveCanvas || !record.baseCtx || !record.liveCtx) return;
    const sx = record.baseCanvas.width / record.width;
    const sy = record.baseCanvas.height / record.height;
    record.baseCtx.setTransform(sx, 0, 0, sy, 0, 0);
    record.baseCtx.globalAlpha = 1;
    record.baseCtx.globalCompositeOperation = 'source-over';
    record.liveCtx.setTransform(sx, 0, 0, sy, 0, 0);
    record.liveCtx.globalAlpha = 1;
    record.liveCtx.globalCompositeOperation = 'source-over';
  }

  /** Full-sync of one page's committed bitmap plus the active (uncommitted) strokes. */
  renderPage(record: PageRecord): void {
    if (!record.loaded || !record.baseCanvas || !record.liveCanvas || !record.baseCtx || !record.liveCtx) return;
    this.configureContexts(record);
    clearCanvas(record.baseCtx, record.baseCanvas);
    const committed = this.store?.getPageStrokes(record.index) ?? [];
    for (const stroke of committed) drawWholeStroke(record.baseCtx, stroke);
    this.redrawLiveLayer(record);
  }

  /**
   * Full dynamic-layer rebuild, only for canvas replacement (zoom/resize/load),
   * undo/redo, or removing a non-retainable stroke in multi-touch. The hot
   * pointermove path never calls this; it uses appendLiveInk below, which adds
   * only the newly finalized curve pieces and never clears the layer.
   */
  redrawLiveLayer(record: PageRecord): void {
    if (!record.loaded || !record.liveCanvas || !record.liveCtx) return;
    this.configureContexts(record);
    clearCanvas(record.liveCtx, record.liveCanvas);
    const live = this.liveStrokesProvider(record.index);
    // Rebuild exactly the prefix the incremental painter would have on screen
    // (ending at the last midpoint, not the final static tail). That way a
    // continuation after this rebuild starts at the same endpoint and never
    // double-composites a translucent highlighter over the already drawn tail.
    for (const stroke of live) drawLiveStrokeIncrement(record.liveCtx, stroke, 0);
    this.onLiveLayerRebuilt?.(record.index);
  }

  /** Synchronously finish the visible pen tail on pointerup; the static commit is deferred. */
  finishLiveStrokeToEndpoint(pageIndex: number, stroke: Stroke): void {
    const record = this.records[pageIndex];
    if (!record?.loaded || !record.liveCtx) return;
    this.configureContexts(record);
    drawLiveStrokeFinalTail(record.liveCtx, stroke);
  }

  /**
   * Highlighter pointerup: repaint ink-live with the just-finished stroke complete
   * at its endpoint, in original z-order, as one translucent path. Active strokes
   * keep their prefix-only live geometry. No store/history/base-layer work here.
   */
  redrawLiveLayerWithFinished(pageIndex: number, orderedStrokes: readonly Stroke[], finished: Stroke): void {
    const record = this.records[pageIndex];
    if (!record?.loaded || !record.liveCtx || !record.liveCanvas) return;
    this.configureContexts(record);
    clearCanvas(record.liveCtx, record.liveCanvas);
    for (const stroke of orderedStrokes) {
      if (stroke === finished) drawWholeStroke(record.liveCtx, stroke);
      else drawLiveStrokeIncrement(record.liveCtx, stroke, 0);
    }
    this.onLiveLayerRebuilt?.(pageIndex);
  }

  /** Incremental live ink: append the new quadratic pieces for one active stroke. */
  appendLiveInk(pageIndex: number, stroke: Stroke, lastPaintedIndex: number): number {
    const record = this.records[pageIndex];
    if (!record?.loaded || !record.liveCtx || !record.liveCanvas) return lastPaintedIndex;
    this.configureContexts(record);
    return drawLiveStrokeIncrement(record.liveCtx, stroke, lastPaintedIndex);
  }

  /** Capture the page-to-client mapping once on pointerdown for the whole stroke. */
  capturePageInputMapping(record: PageRecord): PageInputMapping {
    const rect = (record.liveCanvas ?? record.shell).getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    return {
      pageWidth: record.width,
      pageHeight: record.height,
      left: rect.left,
      top: rect.top,
      scaleX: record.width / width,
      scaleY: record.height / height,
    };
  }

  loadPage(record: PageRecord): void {
    if (record.loaded) return;
    this.attachCanvases(record);
    this.syncCanvasSize(record, true);
    this.renderPage(record);
  }

  unloadPage(record: PageRecord): void {
    if (!record.loaded) return;
    const base = record.baseCanvas;
    const live = record.liveCanvas;
    // Fully release both backing stores once the page leaves the +-1 virtual window.
    // Returning to the window recreates the canvases and syncCanvasSize allocates
    // their backing again from computeCanvasBacking.
    if (base) { base.width = 0; base.height = 0; base.remove(); }
    if (live) { live.width = 0; live.height = 0; live.remove(); }
    record.baseCanvas = null; record.liveCanvas = null; record.baseCtx = null; record.liveCtx = null;
    record.section.remove();
    record.loaded = false;
    record.shell.classList.add('is-unloaded');
  }

  refreshLoadedPages(force: boolean): void {
    for (const record of this.records) {
      if (!record.loaded) continue;
      const resized = this.syncCanvasSize(record, force);
      if (resized || force) this.renderPage(record);
    }
  }

  redrawPage(index: number): void {
    const record = this.records[index];
    if (record?.loaded) this.renderPage(record);
  }

  /** Called only after a completed stroke was appended to the store. */
  commitStrokeToBase(index: number, stroke: Stroke): void {
    const record = this.records[index];
    if (!record?.loaded || !record.baseCtx || !record.baseCanvas) return;
    this.configureContexts(record);
    drawWholeStroke(record.baseCtx, stroke);
  }

  setProtectedPages(pages: Iterable<number>): void {
    this.protectedPages = new Set(pages);
    this.updateVirtualPages();
    // All live ink just ended: a zoom/resize that arrived mid-stroke can now
    // rebuild once at the settled size (full rebuild restores committed ink).
    if (this.protectedPages.size === 0 && this.sizeSettleDeferred) this.runSizeSettle();
  }

  updateVirtualPages(force = false): void {
    if (this.records.length === 0) return;
    const viewportRect = this.viewport.getBoundingClientRect();
    let first = -1;
    let last = -1;
    const centerY = viewportRect.top + this.viewport.clientHeight / 2;
    let nearest = 0;
    let nearestDist = Infinity;
    for (const record of this.records) {
      const rect = record.shell.getBoundingClientRect();
      if (rect.bottom >= viewportRect.top + 1 && rect.top <= viewportRect.bottom - 1) {
        if (first < 0) first = record.index;
        last = record.index;
      }
      const dist = centerY < rect.top ? rect.top - centerY : centerY > rect.bottom ? centerY - rect.bottom : 0;
      if (dist < nearestDist) { nearestDist = dist; nearest = record.index; }
    }
    if (first < 0) { first = nearest; last = nearest; }
    const from = Math.max(0, first - 1);
    const to = Math.min(this.records.length - 1, last + 1);
    const wanted = new Set<number>();
    for (let i = from; i <= to; i++) wanted.add(i);
    for (const i of this.protectedPages) wanted.add(i);
    for (const record of this.records) {
      if (wanted.has(record.index) && !record.loaded) this.loadPage(record);
      else if (!wanted.has(record.index) && record.loaded) this.unloadPage(record);
    }
  }

  getCurrentPageIndex(): number {
    if (this.records.length === 0) return -1;
    const viewportRect = this.viewport.getBoundingClientRect();
    const centerY = viewportRect.top + this.viewport.clientHeight / 2;
    let nearest = 0;
    let nearestDist = Infinity;
    for (const record of this.records) {
      const rect = record.shell.getBoundingClientRect();
      const dist = centerY < rect.top ? rect.top - centerY : centerY > rect.bottom ? centerY - rect.bottom : 0;
      if (dist < nearestDist) { nearestDist = dist; nearest = record.index; }
      if (rect.top <= centerY && rect.bottom >= centerY) return record.index;
    }
    return nearest;
  }

  logicalPoint(record: PageRecord, clientX: number, clientY: number): { x: number; y: number } {
    const rect = (record.liveCanvas ?? record.shell).getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * record.width;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * record.height;
    return { x: clamp(x, 0, record.width), y: clamp(y, 0, record.height) };
  }

  recordFromTarget(target: EventTarget | null): PageRecord | null {
    if (!(target instanceof Element)) return null;
    const canvas = target.closest<HTMLCanvasElement>('canvas.ink-live');
    if (!canvas) return null;
    const index = Number(canvas.dataset.pageIndex);
    if (!Number.isInteger(index) || index < 0 || index >= this.records.length) return null;
    const record = this.records[index];
    return record?.loaded ? record : null;
  }

  recordAtClient(clientX: number, clientY: number): PageRecord | null {
    for (const record of this.records) {
      if (!record.loaded) continue;
      const rect = record.shell.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) return record;
    }
    return null;
  }

  getLoadedRecord(index: number): PageRecord | null {
    const record = this.records[index];
    return record?.loaded ? record : null;
  }
}
