export type Theme = 'light' | 'dark';
export type ToolbarPosition = 'top' | 'bottom';

export interface AppSettings {
  theme: Theme;
  palmThreshold: number;
  fingerDraw: boolean;
  onlyPen: boolean;
  /** Most recently chosen ink colours, newest first (max 4). */
  recentColors: string[];
  /** Opt-in one-shot capture of GPU, compositor, flush and rAF timings. */
  performanceDiagnostics: boolean;
  /** Which edge of the app shell hosts the toolbar. */
  toolbarPosition: ToolbarPosition;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  palmThreshold: 30,
  fingerDraw: true,
  onlyPen: false,
  recentColors: [],
  performanceDiagnostics: false,
  toolbarPosition: 'top',
};

export const PALM_THRESHOLD_MIN = 10;
export const PALM_THRESHOLD_MAX = 80;

export function sanitizeSettings(input: unknown): AppSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<AppSettings>;
  const threshold = Number(raw.palmThreshold);
  const onlyPen = typeof raw.onlyPen === 'boolean' ? raw.onlyPen : DEFAULT_SETTINGS.onlyPen;
  const recent: string[] = [];
  if (Array.isArray(raw.recentColors)) {
    for (const entry of raw.recentColors) {
      if (typeof entry !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(entry)) continue;
      const lowered = entry.toLowerCase();
      if (!recent.includes(lowered)) recent.push(lowered);
      if (recent.length >= 4) break;
    }
  }
  return {
    theme: raw.theme === 'dark' ? 'dark' : 'light',
    palmThreshold: Number.isFinite(threshold)
      ? Math.min(PALM_THRESHOLD_MAX, Math.max(PALM_THRESHOLD_MIN, Math.round(threshold)))
      : DEFAULT_SETTINGS.palmThreshold,
    // Only-pen mode always forces finger drawing off; the two flags can never
    // contradict each other on disk or in the renderer.
    fingerDraw: onlyPen ? false : (typeof raw.fingerDraw === 'boolean' ? raw.fingerDraw : DEFAULT_SETTINGS.fingerDraw),
    onlyPen,
    recentColors: recent,
    performanceDiagnostics: raw.performanceDiagnostics === true,
    toolbarPosition: raw.toolbarPosition === 'bottom' ? 'bottom' : 'top',
  };
}

export interface LoadedDocument {
  path: string;
  name: string;
  directory: string;
  sidecarPath: string;
  size: number;
  modifiedMs: number;
  hash: string;
  bytes: Uint8Array;
  annotationText: string | null;
  annotationError: string | null;
}

export interface SaveResult {
  ok: boolean;
  error?: string;
  savedAt?: number;
  sidecarPath?: string;
}

export interface FullscreenState {
  fullscreen: boolean;
}

export interface MaximizeState {
  maximized: boolean;
}

export interface AppRuntimeInfo {
  version: string;
  dataDirectory: string;
  portable: boolean;
}

export interface PerformanceTimingSummary {
  count: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
}

/** Active-writing rAF intervals above the missed-frame threshold. */
export interface DroppedFrameSummary {
  thresholdMs: number;
  count: number;
  total: number;
  /** count / total, from 0 to 1. */
  ratio: number;
}

/** One modern Chromium trace event used when the legacy CompositeLayers event is unavailable. */
export interface TraceStageTiming {
  /** Machine-readable stage id. */
  stage: string;
  /** Exact Chromium trace event name. */
  event: string;
  count: number;
  averageMs: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  /** Sum of durations across threads/processes; may overlap wall time. */
  totalThreadMs: number | null;
}

/** Main-process CDP Tracing result for the same writing session. */
export interface CompositeLayersTiming {
  source: 'cdp-tracing';
  status: 'ok' | 'error';
  /** Wall time between Tracing.start and the completed trace. */
  windowMs: number;
  categories: string[];
  compositeLayersCount: number;
  /** Mean duration of one CompositeLayers trace event, in milliseconds. */
  averageMs: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  /** Sum of all CompositeLayers event durations; events on different threads overlap in wall time. */
  totalThreadMs: number | null;
  traceEvents: number;
  traceBytes: number;
  dataLossOccurred: boolean;
  /**
   * Electron 38/Chromium 140 no longer emits the legacy CompositeLayers event.
   * These are measured modern frame/compositor/raster/upload stages from the
   * same trace, so compositing work can still be located.
   */
  legacyEventAvailable: boolean;
  stageMetrics: TraceStageTiming[];
  note?: string;
  error?: string;
}

export interface PerformanceDiagnosticsReport {
  kind: 'word-annotator-performance-diagnostics';
  version: 2;
  sessionId: string;
  startedAt: string;
  /** Accumulated rAF time with at least one live stroke held, not idle gaps. */
  writingMs: number;
  /** Time spent inside flushLive(), measured in the renderer. */
  flush: PerformanceTimingSummary;
  /** Intervals between adjacent rAF callbacks during active writing. */
  raf: PerformanceTimingSummary;
  /** Dispatched pointermove event.timeStamp to performance.now() right after its rAF flushLive finished. */
  inputLatency: PerformanceTimingSummary;
  /** Active rAF intervals greater than 20 ms. */
  droppedFrames: DroppedFrameSummary;
  /** Filled by the main process when the same report log is written. */
  compositing?: CompositeLayersTiming;
  context: {
    devicePixelRatio: number;
    zoom: string | null;
    baseBacking: { width: number; height: number } | null;
    liveBacking: { width: number; height: number } | null;
  };
}

export interface WordAnnotatorApi {
  openDocxDialog(): Promise<string | null>;
  readDocument(docPath: string): Promise<LoadedDocument>;
  saveAnnotations(docPath: string, json: string): Promise<SaveResult>;
  loadSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<SaveResult>;
  getRuntimeInfo(): Promise<AppRuntimeInfo>;
  toggleFullscreen(): Promise<FullscreenState>;
  getWindowState(): Promise<{ fullscreen: boolean; maximized: boolean }>;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<MaximizeState>;
  requestWindowClose(): Promise<void>;
  confirmWindowClose(): void;
  cancelWindowClose(): void;
  onCloseRequested(callback: () => void): () => void;
  onFullscreenChanged(callback: (state: FullscreenState) => void): () => void;
  onMaximizedChanged(callback: (state: MaximizeState) => void): () => void;
  onFilesDropped(callback: (paths: string[]) => void): () => void;
  beginPerformanceDiagnostics(sessionId: string): Promise<void>;
  reportPerformanceDiagnostics(report: PerformanceDiagnosticsReport): Promise<void>;
}

export const IPC = {
  openDialog: 'doc:open-dialog',
  readDocument: 'doc:read',
  saveAnnotations: 'doc:save-annotations',
  loadSettings: 'settings:load',
  saveSettings: 'settings:save',
  runtimeInfo: 'app:runtime-info',
  toggleFullscreen: 'window:toggle-fullscreen',
  getWindowState: 'window:get-state',
  minimize: 'window:minimize',
  toggleMaximize: 'window:toggle-maximize',
  requestClose: 'window:request-close',
  confirmClose: 'window:confirm-close',
  cancelClose: 'window:cancel-close',
  closeRequested: 'window:close-requested',
  fullscreenChanged: 'window:fullscreen-changed',
  maximizedChanged: 'window:maximized-changed',
  performanceDiagnosticsBegin: 'diagnostics:performance-begin',
  performanceDiagnosticsReport: 'diagnostics:performance-report',
} as const;
