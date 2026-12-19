import type { WebContents } from 'electron';
import type { CompositeLayersTiming, TraceStageTiming } from '../shared/contracts';

/**
 * Chromium tracing categories used for the opt-in ~5 s diagnostic capture.
 * Modern Blink/cc frame stats are in cc, raster/GPU stages in gpu, and the
 * display compositor's draw/swap in viz. The renderer's raster/upload slices
 * are also exposed by the devtools timeline categories.
 */
export const TRACE_CATEGORIES = [
  'disabled-by-default-devtools.timeline',
  'cc',
  'gpu',
  'viz',
];

/** Modern measured stages used when the legacy CompositeLayers slice is absent. */
const STAGE_EVENTS = [
  { stage: 'rendererMainFrame', event: 'ProxyMain::BeginMainFrame' },
  { stage: 'canvasImageUpload', event: 'ImageUploadTask' },
  { stage: 'implActivateSyncTree', event: 'LayerTreeHostImpl::ActivateSyncTree' },
  { stage: 'rasterWorkerTask', event: 'RasterTask' },
  { stage: 'gpuRasterFinish', event: 'RasterDecoderImpl::DoEndRasterCHROMIUM' },
  { stage: 'displayDrawAndSwap', event: 'Display::DrawAndSwap' },
  { stage: 'displayDirectRendererDrawFrame', event: 'DirectRenderer::DrawFrame' },
  { stage: 'gpuSwapBuffers', event: 'SkiaOutputSurfaceImplOnGpu::SwapBuffers' },
  { stage: 'gpuPresent', event: 'DXGISwapChainImageBacking::Present' },
] as const;

interface TraceComplete { stream?: string; dataLossOccurred?: boolean; error?: string; }
interface TraceEvent { name?: string; dur?: number; }

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function emptyResult(): CompositeLayersTiming {
  return {
    source: 'cdp-tracing', status: 'ok', windowMs: 0, categories: TRACE_CATEGORIES.slice(),
    compositeLayersCount: 0, averageMs: null, medianMs: null, p95Ms: null, maxMs: null, totalThreadMs: null,
    traceEvents: 0, traceBytes: 0, dataLossOccurred: false,
    legacyEventAvailable: false, stageMetrics: [],
  };
}

function summarizeDurations(stage: string, event: string, durationsMs: number[]): TraceStageTiming {
  const sorted = durationsMs.slice().sort((a, b) => a - b);
  const total = durationsMs.reduce((sum, value) => sum + value, 0);
  return {
    stage, event, count: durationsMs.length,
    averageMs: durationsMs.length ? round(total / durationsMs.length) : null,
    medianMs: durationsMs.length ? round(quantile(sorted, 0.5)) : null,
    p95Ms: durationsMs.length ? round(quantile(sorted, 0.95)) : null,
    maxMs: durationsMs.length ? round(sorted[sorted.length - 1]) : null,
    totalThreadMs: durationsMs.length ? round(total) : null,
  };
}

export interface CompositorTrace {
  stop(): Promise<CompositeLayersTiming>;
}

/**
 * Start a main-process-only DevTools tracing capture for one diagnostic writing
 * session. The debugger is attached for the ~5 s report window and detached
 * after stop() reads and summarizes the stream. Only aggregate durations are
 * kept; raw trace data never goes to the renderer or application log.
 */
export async function startCompositorTrace(webContents: WebContents, sessionId: string): Promise<CompositorTrace> {
  if (webContents.isDestroyed()) throw new Error('webContents destroyed before tracing started');
  const dbg = webContents.debugger;
  let attachedHere = false;
  let startedAtMs = Date.now();
  let stopped = false;
  let resolveComplete: ((value: TraceComplete) => void) | null = null;
  let completeTimer: ReturnType<typeof setTimeout> | null = null;
  const completion = new Promise<TraceComplete>((resolve) => { resolveComplete = resolve; });
  let listener: ((event: Electron.Event, method: string, params: Record<string, unknown>) => void) | null = null;

  const cleanup = (): void => {
    if (completeTimer) { clearTimeout(completeTimer); completeTimer = null; }
    if (listener) { dbg.removeListener('message', listener); listener = null; }
    resolveComplete = null;
    if (dbg.isAttached()) {
      if (attachedHere) { try { dbg.detach(); } catch { /* target may already be gone */ } }
    }
  };

  try {
    try {
      dbg.attach('1.3');
      attachedHere = true;
    } catch (error) {
      if (!dbg.isAttached()) throw error;
    }
    listener = (_event, method, params) => {
      if (method !== 'Tracing.tracingComplete' || !resolveComplete) return;
      const stream = typeof params.stream === 'string' ? params.stream : undefined;
      resolveComplete({ stream, dataLossOccurred: params.dataLossOccurred === true });
      resolveComplete = null;
    };
    dbg.on('message', listener);
    startedAtMs = Date.now();
    await dbg.sendCommand('Tracing.start', {
      transferMode: 'ReturnAsStream',
      traceConfig: {
        recordMode: 'recordUntilFull',
        traceBufferSizeInKb: 131072,
        includedCategories: TRACE_CATEGORIES,
      },
    });
  } catch (error) {
    cleanup();
    throw error;
  }

  const finish = async (): Promise<CompositeLayersTiming> => {
    const result = emptyResult();
    try {
      completeTimer = setTimeout(() => { const resolve = resolveComplete; resolveComplete = null; resolve?.({ error: 'Tracing.tracingComplete timeout after Tracing.end (12 s)' }); }, 12000);
      await dbg.sendCommand('Tracing.end');
      // Tracing stops when Tracing.end returns. Stream transfer/parse below is
      // diagnostic bookkeeping and not part of the measured writing window.
      result.windowMs = Date.now() - startedAtMs;
      const complete = await completion;
      result.dataLossOccurred = complete.dataLossOccurred === true;
      if (complete.error) throw new Error(complete.error);
      if (!complete.stream) throw new Error('Tracing returned no stream handle');
      let streamOpen = true;
      try {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for (;;) {
          const read = await dbg.sendCommand('IO.read', { handle: complete.stream, size: 4 * 1024 * 1024 }) as { data?: string; eof?: boolean; base64Encoded?: boolean };
          if (typeof read?.data === 'string' && read.data.length > 0) {
            const chunk = Buffer.from(read.data, read.base64Encoded ? 'base64' : 'utf8');
            chunks.push(chunk);
            bytes += chunk.length;
            if (bytes > 256 * 1024 * 1024) throw new Error('trace stream exceeded 256 MiB safety limit');
          }
          if (read?.eof) { streamOpen = false; break; }
        }
        result.traceBytes = bytes;
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { traceEvents?: TraceEvent[] } | TraceEvent[];
        const events = Array.isArray(parsed) ? parsed : parsed.traceEvents;
        if (!Array.isArray(events)) throw new Error('trace stream did not contain traceEvents');
        result.traceEvents = events.length;
        // Trace duration fields are microseconds. Durations from different
        // threads/processes overlap in wall time and are summarized separately.
        const legacy: number[] = [];
        const byEvent = new Map<string, number[]>();
        for (const definition of STAGE_EVENTS) byEvent.set(definition.event, []);
        for (const event of events) {
          if (typeof event?.dur !== 'number' || !Number.isFinite(event.dur) || event.dur < 0 || !event.name) continue;
          const ms = event.dur / 1000;
          if (event.name === 'CompositeLayers') legacy.push(ms);
          const bucket = byEvent.get(event.name);
          if (bucket) bucket.push(ms);
        }
        result.compositeLayersCount = legacy.length;
        result.legacyEventAvailable = legacy.length > 0;
        if (legacy.length) {
          const summary = summarizeDurations('legacyCompositeLayers', 'CompositeLayers', legacy);
          result.averageMs = summary.averageMs;
          result.medianMs = summary.medianMs;
          result.p95Ms = summary.p95Ms;
          result.maxMs = summary.maxMs;
          result.totalThreadMs = summary.totalThreadMs;
        } else {
          result.note = 'This Electron ' + process.versions.electron + '/Chromium ' + process.versions.chrome + ' runtime did not emit the legacy CompositeLayers event. Modern stageMetrics from the same CDP trace are reported instead.';
        }
        result.stageMetrics = STAGE_EVENTS
          .map((definition) => summarizeDurations(definition.stage, definition.event, byEvent.get(definition.event) ?? []))
          .filter((entry) => entry.count > 0);
      } finally {
        if (streamOpen) { try { await dbg.sendCommand('IO.close', { handle: complete.stream }); } catch { /* stream already closed */ } }
      }
    } catch (error) {
      result.status = 'error';
      result.error = error instanceof Error ? error.message : String(error);
      result.windowMs = result.windowMs || Date.now() - startedAtMs;
    } finally {
      cleanup();
    }
    return result;
  };

  return {
    stop(): Promise<CompositeLayersTiming> {
      if (stopped) return Promise.resolve({ ...emptyResult(), status: 'error', error: 'trace session ' + sessionId + ' already stopped' });
      stopped = true;
      return finish();
    },
  };
}
