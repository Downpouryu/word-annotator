export type Theme = 'light' | 'dark';

export interface AppSettings {
  theme: Theme;
  palmThreshold: number;
  fingerDraw: boolean;
  onlyPen: boolean;
  /** Most recently chosen ink colours, newest first (max 4). */
  recentColors: string[];
  /** Opt-in one-shot capture of GPU, compositor, flush and rAF timings. */
  performanceDiagnostics: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  palmThreshold: 30,
  fingerDraw: true,
  onlyPen: false,
  recentColors: [],
  performanceDiagnostics: false,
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

export interface PerformanceDiagnosticsReport {
  kind: 'word-annotator-performance-diagnostics';
  version: 1;
  sessionId: string;
  startedAt: string;
  /** Accumulated rAF time with at least one live stroke held, not idle gaps. */
  writingMs: number;
  /** Time spent inside flushLive(), measured in the renderer. */
  flush: PerformanceTimingSummary;
  /** Intervals between adjacent rAF callbacks during active writing. */
  raf: PerformanceTimingSummary;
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
