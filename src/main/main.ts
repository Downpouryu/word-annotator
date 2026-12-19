import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_SETTINGS,
  IPC,
  sanitizeSettings,
  type AppRuntimeInfo,
  type AppSettings,
  type CompositeLayersTiming,
  type FullscreenState,
  type LoadedDocument,
  type MaximizeState,
  type PerformanceDiagnosticsReport,
  type SaveResult,
} from '../shared/contracts';
import { captureCompositorDiagnostics } from './compositor-diagnostics';
import { startCompositorTrace, type CompositorTrace } from './compositor-trace';

const MAX_DOCX_BYTES = 300 * 1024 * 1024;
const MAX_ANNOTATION_BYTES = 100 * 1024 * 1024;

function resolveProjectRoot(): string {
  // dist-electron/main/main.js -> project root (or app.asar root when packaged)
  return path.resolve(__dirname, '..', '..');
}

const projectRoot = resolveProjectRoot();
const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.WORD_ANNOTATOR_DATA_DIR);

function resolveDataRoot(): string {
  if (process.env.WORD_ANNOTATOR_DATA_DIR) {
    return path.resolve(process.env.WORD_ANNOTATOR_DATA_DIR);
  }
  if (!app.isPackaged) {
    return path.join(projectRoot, 'data');
  }
  // electron-builder's portable target sets PORTABLE_EXECUTABLE_DIR to the folder
  // containing the single .exe. Everything the app persists lives beside it.
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  return path.join(path.resolve(portableDir), 'data');
}

let dataRoot = '';
let dataDirectoryReady = false;
let dataDirectoryError = '';
try {
  dataRoot = resolveDataRoot();
  fs.mkdirSync(dataRoot, { recursive: true });
  const profileDir = path.join(dataRoot, 'profile');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(path.join(dataRoot, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(dataRoot, 'crashes'), { recursive: true });
  // Must happen before app is ready: Chromium/Electron caches and preferences are
  // redirected away from %APPDATA% into <exe-dir>/data/profile.
  app.setPath('userData', profileDir);
  app.setPath('sessionData', profileDir);
  app.setPath('logs', path.join(dataRoot, 'logs'));
  app.setPath('crashDumps', path.join(dataRoot, 'crashes'));
  dataDirectoryReady = true;
} catch (error) {
  dataDirectoryError = error instanceof Error ? error.message : String(error);
}

if (dataDirectoryReady) {
  app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');
}

function log(message: string): void {
  if (!dataDirectoryReady) return;
  try {
    const logDir = path.join(dataRoot, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'WordAnnotator.log');
    try {
      const st = fs.statSync(logFile);
      if (st.size > 2 * 1024 * 1024) {
        fs.renameSync(logFile, path.join(logDir, 'WordAnnotator.previous.log'));
      }
    } catch {
      // First log write, or previous log cannot be rotated.
    }
    fs.appendFileSync(logFile, '[' + new Date().toISOString() + '] ' + message + '\n', 'utf8');
  } catch {
    // Logging must never take down editing.
  }
}

/**
 * app.getGPUFeatureStatus() reports a transient disabled_software state until
 * the first window has started Chromium's GPU process. Poll briefly so the
 * diagnostics log records the settled backend (hardware ANGLE/D3D11 or a real
 * software fallback), not that startup placeholder. Basic GPU info is also
 * cached from before initialization; only the complete snapshot is meaningful.
 */
async function logSettledGpuDiagnostics(): Promise<void> {
  try {
    let feature = app.getGPUFeatureStatus();
    for (let attempt = 0; attempt < 30; attempt++) {
      const pending = feature['2d_canvas'] === 'disabled_software' || feature.gpu_compositing === 'disabled_software';
      if (!pending) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      feature = app.getGPUFeatureStatus();
    }
    log('gpu feature status ' + JSON.stringify(feature));
    const complete = await app.getGPUInfo('complete') as {
      auxAttributes?: Record<string, unknown> & { overlayInfo?: { directComposition?: boolean } };
      gpuDevice?: Array<{ active?: boolean; deviceString?: string; driverVersion?: string }>;
    };
    const aux = complete.auxAttributes ?? {};
    const devices = Array.isArray(complete.gpuDevice) ? complete.gpuDevice : [];
    log('gpu info settled ' + JSON.stringify({
      activeDevices: devices.filter((device) => device.active).map((device) => ({ deviceString: device.deviceString, driverVersion: device.driverVersion })),
      displayType: aux.displayType ?? null,
      glImplementationParts: aux.glImplementationParts ?? null,
      glRenderer: aux.glRenderer ?? null,
      glVersion: aux.glVersion ?? null,
      skiaBackendType: aux.skiaBackendType ?? null,
      inProcessGpu: aux.inProcessGpu ?? null,
      sandboxed: aux.sandboxed ?? null,
      initializationTimeMs: aux.initializationTime ?? null,
      directComposition: aux.overlayInfo?.directComposition ?? null,
    }));
  } catch (error) {
    log('gpu settled diagnostics unavailable: ' + (error instanceof Error ? error.message : String(error)));
  }
}

function settingsFile(): string {
  return path.join(dataRoot, 'settings.json');
}

function readSettings(): AppSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return sanitizeSettings(raw);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeFileAtomic(target: string, content: string, exclusiveTemp = true): void {
  const temp = target + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let written = false;
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: exclusiveTemp ? 'wx' : 'w' });
    written = true;
    fs.renameSync(temp, target);
  } catch (error) {
    if (written) {
      try { fs.unlinkSync(temp); } catch { /* ignore cleanup failure */ }
    }
    throw error;
  }
}

let settingsCache: AppSettings = { ...DEFAULT_SETTINGS };
let mainWindow: BrowserWindow | null = null;
/** Main-only CDP Tracing state shared by diagnostics begin/report handlers. */
let diagnosticTraceStart: Promise<CompositorTrace | null> | null = null;
let allowClose = false;
let rendererReady = false;
let closePromptOutstanding = false;

function friendlyFsError(error: unknown): string {
  const err = error as NodeJS.ErrnoException;
  if (!err) return '未知错误';
  if (err.code === 'EACCES' || err.code === 'EPERM') return '没有写入权限。请确认批注文件所在目录可写，或该文件未被其他程序占用。';
  if (err.code === 'ENOSPC') return '磁盘空间不足，无法写入批注文件。';
  if (err.code === 'EROFS') return '目录为只读，无法写入批注文件。';
  if (err.code === 'EBUSY') return '文件正被其他程序占用，请稍后重试。';
  return err.message || String(error);
}

function isDocxPath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.docx';
}

function sidecarPathFor(docPath: string): string {
  return docPath + '.annotations.json';
}

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

function createWindow(): void {
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#e7edf5',
    title: 'WordAnnotator',
    ...(app.isPackaged ? {} : { icon: path.join(projectRoot, 'build', 'icon.ico') }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      zoomFactor: 1,
      backgroundThrottling: false,
      devTools: isTest || !app.isPackaged,
    },
  });
  mainWindow = win;
  allowClose = false;
  rendererReady = false;
  closePromptOutstanding = false;

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });

  win.webContents.on('did-start-loading', () => { rendererReady = false; });
  win.webContents.on('did-finish-load', () => { rendererReady = true; closePromptOutstanding = false; });
  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer gone: ' + details.reason);
    if (!allowClose) {
      allowClose = true;
      if (!win.isDestroyed()) win.destroy();
      app.quit();
    }
  });

  // Mouse wheel must scroll, never zoom the whole UI. The renderer also
  // intercepts wheel events; this is a second guard for Chromium's zoom path.
  win.webContents.on('zoom-changed', (event) => {
    event.preventDefault();
    win.webContents.setZoomFactor(1);
  });
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);

  win.on('enter-full-screen', () => {
    log('window entered fullscreen');
    sendToRenderer(IPC.fullscreenChanged, { fullscreen: true } satisfies FullscreenState);
  });
  win.on('leave-full-screen', () => {
    log('window left fullscreen');
    sendToRenderer(IPC.fullscreenChanged, { fullscreen: false } satisfies FullscreenState);
  });
  win.on('maximize', () => sendToRenderer(IPC.maximizedChanged, { maximized: true } satisfies MaximizeState));
  win.on('unmaximize', () => sendToRenderer(IPC.maximizedChanged, { maximized: false } satisfies MaximizeState));

  win.on('close', (event) => {
    if (allowClose) return;
    event.preventDefault();
    if (!rendererReady) {
      allowClose = true;
      win.close();
      return;
    }
    if (closePromptOutstanding) return;
    closePromptOutstanding = true;
    win.webContents.send(IPC.closeRequested);
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(projectRoot, 'dist', 'index.html'));
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.openDialog, async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '打开 Word 文档',
      buttonLabel: '打开',
      properties: ['openFile'],
      filters: [
        { name: 'Word 文档 (*.docx)', extensions: ['docx'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle(IPC.readDocument, async (_event, requestedPath: unknown): Promise<LoadedDocument> => {
    if (typeof requestedPath !== 'string' || requestedPath.trim() === '') {
      throw new Error('无效的文档路径');
    }
    const abs = path.resolve(requestedPath);
    if (!isDocxPath(abs)) {
      throw new Error('只支持打开 .docx 格式的 Word 文档');
    }
    const stat = await fs.promises.stat(abs);
    if (!stat.isFile()) throw new Error('所选路径不是文件');
    if (stat.size > MAX_DOCX_BYTES) throw new Error('文档超过 300 MB，暂不支持打开');
    // Read-only access. The original .docx is never opened for writing anywhere in the app.
    const bytes = await fs.promises.readFile(abs);
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    const sidecar = sidecarPathFor(abs);
    let annotationText: string | null = null;
    let annotationError: string | null = null;
    try {
      const annStat = await fs.promises.stat(sidecar);
      if (annStat.isFile() && annStat.size > MAX_ANNOTATION_BYTES) {
        annotationError = '批注文件超过 100 MB，已忽略';
      } else {
        annotationText = await fs.promises.readFile(sidecar, 'utf8');
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        annotationError = '无法读取同名批注文件：' + friendlyFsError(error);
      }
    }
    log('opened doc="' + path.basename(abs) + '" bytes=' + stat.size + ' sha256=' + hash.slice(0, 16) + ' sidecar=' + (annotationText !== null ? 'found' : 'none'));
    return {
      path: abs,
      name: path.basename(abs),
      directory: path.dirname(abs),
      sidecarPath: sidecar,
      size: stat.size,
      modifiedMs: stat.mtimeMs,
      hash,
      bytes: Uint8Array.from(bytes),
      annotationText,
      annotationError,
    };
  });

  ipcMain.handle(IPC.saveAnnotations, async (_event, requestedPath: unknown, json: unknown): Promise<SaveResult> => {
    if (typeof requestedPath !== 'string' || !isDocxPath(requestedPath)) {
      return { ok: false, error: '无效的文档路径' };
    }
    if (typeof json !== 'string' || json.length === 0) {
      return { ok: false, error: '批注数据为空' };
    }
    if (Buffer.byteLength(json, 'utf8') > MAX_ANNOTATION_BYTES) {
      return { ok: false, error: '批注数据超过 100 MB，无法保存' };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return { ok: false, error: '批注数据格式无效' };
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { pages?: unknown }).pages)) {
      return { ok: false, error: '批注数据缺少 pages 字段' };
    }
    const abs = path.resolve(requestedPath);
    const sidecar = sidecarPathFor(abs);
    try {
      // Only the sidecar is written. The .docx is not touched by the save path.
      writeFileAtomic(sidecar, json, true);
      log('saved annotations sidecar="' + path.basename(sidecar) + '" bytes=' + Buffer.byteLength(json, 'utf8'));
      return { ok: true, savedAt: Date.now(), sidecarPath: sidecar };
    } catch (error) {
      log('save annotations failed: ' + friendlyFsError(error));
      return { ok: false, error: friendlyFsError(error) };
    }
  });

  ipcMain.handle(IPC.loadSettings, async (): Promise<AppSettings> => ({ ...settingsCache }));
  ipcMain.handle(IPC.saveSettings, async (_event, candidate: unknown): Promise<SaveResult> => {
    const next = sanitizeSettings(candidate);
    try {
      writeFileAtomic(settingsFile(), JSON.stringify(next, null, 2) + '\n', true);
      settingsCache = next;
      return { ok: true, savedAt: Date.now() };
    } catch (error) {
      return { ok: false, error: friendlyFsError(error) };
    }
  });

  ipcMain.handle(IPC.runtimeInfo, async (): Promise<AppRuntimeInfo> => ({
    version: app.getVersion(),
    dataDirectory: dataRoot,
    portable: app.isPackaged,
  }));

  // Opt-in performance diagnostics. The renderer calls begin only when its
  // 设置 → 性能诊断 switch is on and a live stroke actually starts; normal
  // editing never attaches the debugger or writes these log lines.
  ipcMain.handle(IPC.performanceDiagnosticsBegin, async (_event, rawSessionId: unknown): Promise<void> => {
    const sessionId = typeof rawSessionId === 'string' ? rawSessionId.slice(0, 80) : '';
    if (!/^perf-[a-z0-9-]+$/.test(sessionId) || !mainWindow || mainWindow.isDestroyed()) return;
    log('performance diagnostics begin session=' + sessionId);
    // Start tracing first: the detailed LayerTree annotation below takes
    // several hundred ms and must not shorten the ~5 s tracing window.
    try {
      if (diagnosticTraceStart) {
        const previous = await diagnosticTraceStart.catch(() => null);
        diagnosticTraceStart = null;
        if (previous) await previous.stop();
      }
      diagnosticTraceStart = startCompositorTrace(mainWindow.webContents, sessionId).catch((error) => {
        log('performance diagnostics tracing start error session=' + sessionId + ' ' + (error instanceof Error ? error.message : String(error)));
        return null;
      });
    } catch (error) {
      log('performance diagnostics tracing start error session=' + sessionId + ' ' + (error instanceof Error ? error.message : String(error)));
    }
    try {
      // captureCompositorDiagnostics reuses our attached debugger (it sees it is
      // already attached and only detaches if it attached itself).
      const snapshot = await captureCompositorDiagnostics(mainWindow.webContents, sessionId);
      log('performance diagnostics layerTree ' + JSON.stringify(snapshot));
    } catch (error) {
      log('performance diagnostics layerTree error session=' + sessionId + ' ' + (error instanceof Error ? error.message : String(error)));
    }
  });

  ipcMain.handle(IPC.performanceDiagnosticsReport, async (_event, rawReport: unknown): Promise<void> => {
    const report = rawReport as PerformanceDiagnosticsReport | null;
    if (!report || report.kind !== 'word-annotator-performance-diagnostics' || typeof report.sessionId !== 'string') return;
    if (!/^perf-[a-z0-9-]+$/.test(report.sessionId)) return;
    let compositing: CompositeLayersTiming | undefined;
    const traceStart = diagnosticTraceStart;
    if (traceStart) {
      diagnosticTraceStart = null;
      try {
        const trace = await traceStart;
        if (trace) compositing = await trace.stop();
      } catch (error) {
        compositing = {
          source: 'cdp-tracing', status: 'error', windowMs: 0, categories: [],
          compositeLayersCount: 0, averageMs: null, medianMs: null, p95Ms: null, maxMs: null, totalThreadMs: null,
          traceEvents: 0, traceBytes: 0, dataLossOccurred: false,
          legacyEventAvailable: false, stageMetrics: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    // Keep the renderer's report and main-process compositor summary in one
    // record so both halves share sessionId and can be compared directly.
    log('performance diagnostics report ' + JSON.stringify(compositing ? { ...report, compositing } : report));
  });

  ipcMain.handle(IPC.toggleFullscreen, async (): Promise<FullscreenState> => {
    if (!mainWindow) return { fullscreen: false };
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return { fullscreen: next };
  });

  ipcMain.handle(IPC.getWindowState, async (): Promise<{ fullscreen: boolean; maximized: boolean }> => ({
    fullscreen: mainWindow?.isFullScreen() ?? false,
    maximized: mainWindow?.isMaximized() ?? false,
  }));

  ipcMain.handle(IPC.minimize, async () => {
    mainWindow?.minimize();
  });

  ipcMain.handle(IPC.toggleMaximize, async (): Promise<MaximizeState> => {
    if (!mainWindow) return { maximized: false };
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return { maximized: mainWindow.isMaximized() };
  });

  ipcMain.handle(IPC.requestClose, async () => {
    mainWindow?.close();
  });

  ipcMain.on(IPC.confirmClose, () => {
    if (!mainWindow || !closePromptOutstanding) return;
    allowClose = true;
    closePromptOutstanding = false;
    mainWindow.close();
  });

  ipcMain.on(IPC.cancelClose, () => {
    closePromptOutstanding = false;
  });
}

if (!dataDirectoryReady) {
  app.whenReady().then(() => {
    dialog.showErrorBox('WordAnnotator 无法启动', '无法创建应用数据目录：\n' + dataDirectoryError + '\n\n请将 WordAnnotator.exe 放在有写入权限的文件夹后重试。');
    app.quit();
  });
} else {
  settingsCache = readSettings();
  log('app starting version=' + app.getVersion() + ' packaged=' + app.isPackaged + ' dataRoot=' + dataRoot + ' exeDir=' + path.dirname(app.getPath('exe')));
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });

    app.whenReady().then(() => {
      const gpuSwitches: Record<string, string | boolean> = {};
      for (const name of ['disable-gpu', 'disable-gpu-compositing', 'disable-software-rasterizer', 'in-process-gpu', 'use-gl', 'use-angle', 'enable-features', 'disable-features']) {
        gpuSwitches[name] = app.commandLine.hasSwitch(name) ? (app.commandLine.getSwitchValue(name) || true) : false;
      }
      log('gpu command switches ' + JSON.stringify(gpuSwitches));
      registerIpc();
      createWindow();
      void logSettledGpuDiagnostics();
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
      });
    });

    app.on('before-quit', (event) => {
      if (mainWindow && !mainWindow.isDestroyed() && !allowClose) {
        event.preventDefault();
        mainWindow.close();
      }
    });

    app.on('window-all-closed', () => {
      log('all windows closed; quitting');
      if (process.platform !== 'darwin') app.quit();
    });
  }
}
