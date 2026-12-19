import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RESULTS, makeWorkdir, sha256, launch, openDoc, save, sidecarStrokes, pickColor, setWidth,
  surface, sampleStrokePoint, closeWindowAndWait,
} from './e2e-helpers.mjs';

let ctx = null;
let phase = 'start';
function mark(name) { phase = name; console.log('  ... ' + name); }

async function frames(win, count = 3) {
  await win.evaluate((n) => new Promise((resolve) => {
    let seen = 0;
    const step = () => { seen += 1; if (seen >= n) resolve(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }), count);
}

async function screenAlpha(win, cx, cy, layer = 'ink-live') {
  return await win.evaluate(({ cx, cy, layer }) => {
    const canvas = document.querySelector('canvas.' + layer + '[data-page-index="0"]');
    if (!canvas) return -1;
    const r = canvas.getBoundingClientRect();
    const px = Math.round(((cx - r.left) / r.width) * canvas.width);
    const py = Math.round(((cy - r.top) / r.height) * canvas.height);
    const g = canvas.getContext('2d');
    if (!g) return -2;
    const data = g.getImageData(Math.max(0, px - 3), Math.max(0, py - 3), 7, 7).data;
    let max = 0;
    for (let i = 3; i < data.length; i += 4) max = Math.max(max, data[i]);
    return max;
  }, { cx, cy, layer });
}
const liveAt = (win, x, y) => screenAlpha(win, x, y, 'ink-live');
const baseAt = (win, x, y) => screenAlpha(win, x, y, 'ink-base');

function mainLog(dataDir) {
  try { return fs.readFileSync(path.join(dataDir, 'logs', 'WordAnnotator.log'), 'utf8'); } catch { return ''; }
}
async function waitFor(description, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('Timed out waiting for ' + description);
}
function parseLogRecord(text, marker) {
  const line = text.split(/\r?\n/).find((entry) => entry.includes(marker));
  if (!line) return null;
  return JSON.parse(line.slice(line.indexOf(marker) + marker.length).trim());
}
async function enablePerformanceDiagnostics(win, dataDir) {
  assert.equal(await win.locator('#performanceHud').count(), 0, 'diagnostic HUD must not exist while 性能诊断 is off');
  await win.locator('button[data-action="settings"]').click();
  await win.waitForSelector('#performanceDiagnosticsToggle');
  assert.equal(await win.locator('#performanceDiagnosticsToggle').isChecked(), false, '性能诊断 is off by default');
  assert.match(await win.locator('#modalRoot .modal-card').innerText(), /性能诊断/);
  await win.locator('#performanceDiagnosticsToggle').check();
  await win.locator('#modalRoot [data-modal-value="apply"]').click();
  await win.waitForFunction(() => document.querySelector('#modalRoot')?.classList.contains('hidden'), undefined, { timeout: 5000 });
  await win.waitForSelector('#performanceHud', { state: 'visible', timeout: 3000 });
  assert.match(await win.locator('#performanceHud').innerText(), /性能诊断.*fps.*输入→像素/s, 'enabling diagnostics creates the live HUD');
  await waitFor('settings.json to save performanceDiagnostics=true', () => {
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).performanceDiagnostics === true; } catch { return false; }
  });
}

function quantile(values, p) {
  const sorted = values.slice().sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function summarize(rows, drop = 0) {
  const r = rows.slice(drop);
  const dt = r.map((x) => x.dt);
  const strokes = r.map((x) => x.stroke);
  const quads = r.map((x) => x.quad);
  const sum = (key) => r.reduce((total, row) => total + row[key], 0);
  const half = Math.floor(r.length / 2);
  return {
    frames: rows.length, considered: r.length,
    dtMedian: +quantile(dt, 0.5).toFixed(2), dtP95: +quantile(dt, 0.95).toFixed(2), dtMax: +Math.max(...dt).toFixed(2),
    earlyMedian: +quantile(dt.slice(0, half), 0.5).toFixed(2), lateMedian: +quantile(dt.slice(half), 0.5).toFixed(2),
    strokeMedian: quantile(strokes, 0.5), strokeP95: quantile(strokes, 0.95), strokeMax: Math.max(...strokes),
    quadTotal: sum('quad'), strokeTotal: sum('stroke'), fillTotal: sum('fills'),
    liveClears: sum('liveClears'), baseClears: sum('baseClears'), rectReads: sum('rectReads'), styleReads: sum('styleReads'), offsetReads: sum('offsetReads'),
  };
}

async function installPerfProbe(win) {
  await win.evaluate(() => {
    if (window.__perfInput) return;
    const viewport = document.querySelector('#viewport');
    const live = () => document.querySelector('canvas.ink-live[data-page-index="0"]');
    const init = (type, id, x, y, extra) => ({
      pointerId: id, pointerType: type, isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y,
      width: extra.width ?? (type === 'touch' ? 20 : 1), height: extra.height ?? (type === 'touch' ? 20 : 1),
      pressure: extra.pressure ?? (extra.hover ? 0 : 0.5), button: extra.button ?? 0,
      buttons: extra.buttons ?? (type === 'pen' && extra.hover ? 0 : 1), coalescedEvents: [],
    });
    window.__perfInput = {
      down(id, type, x, y, extra = {}) { const target = live(); if (!target) throw new Error('no live canvas'); target.dispatchEvent(new PointerEvent('pointerdown', init(type, id, x, y, extra))); },
      move(id, type, x, y, extra = {}) { viewport.dispatchEvent(new PointerEvent('pointermove', { ...init(type, id, x, y, extra), button: -1 })); },
      up(id, type, x, y, extra = {}) { viewport.dispatchEvent(new PointerEvent('pointerup', init(type, id, x, y, { ...extra, buttons: 0, pressure: 0 }))); },
      cancel(id, type, x, y, extra = {}) { viewport.dispatchEvent(new PointerEvent('pointercancel', init(type, id, x, y, { ...extra, buttons: 0, pressure: 0 }))); },
    };
    const stats = window.__perfStats = {
      counting: false, strokeCalls: 0, quadCalls: 0, fillCalls: 0, liveClears: 0, baseClears: 0,
      rectReads: 0, styleReads: 0, offsetReads: 0,
    };
    const proto = CanvasRenderingContext2D.prototype;
    for (const name of ['stroke', 'quadraticCurveTo', 'clearRect', 'fill']) {
      const original = proto[name];
      proto[name] = function (...args) {
        if (stats.counting && this.canvas) {
          const cls = this.canvas.classList;
          if (cls.contains('ink-live')) {
            if (name === 'stroke') stats.strokeCalls += 1;
            else if (name === 'quadraticCurveTo') stats.quadCalls += 1;
            else if (name === 'fill') stats.fillCalls += 1;
            else if (name === 'clearRect') stats.liveClears += 1;
          } else if (name === 'clearRect' && cls.contains('ink-base')) {
            stats.baseClears += 1;
          }
        }
        return original.apply(this, args);
      };
    }
    const originalRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      if (stats.counting) stats.rectReads += 1;
      return originalRect.call(this);
    };
    const originalComputed = window.getComputedStyle.bind(window);
    window.getComputedStyle = function (...args) {
      if (stats.counting) stats.styleReads += 1;
      return originalComputed(...args);
    };
    for (const prop of ['offsetWidth', 'offsetHeight']) {
      const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
      if (desc?.get && desc.configurable) {
        Object.defineProperty(HTMLElement.prototype, prop, {
          configurable: true, enumerable: desc.enumerable,
          get() { if (stats.counting) stats.offsetReads += 1; return desc.get.call(this); },
        });
      }
    }
    window.__perfReset = () => {
      stats.strokeCalls = 0; stats.quadCalls = 0; stats.fillCalls = 0; stats.liveClears = 0; stats.baseClears = 0;
      stats.rectReads = 0; stats.styleReads = 0; stats.offsetReads = 0;
    };
    window.__perfSnapshot = () => ({
      stroke: stats.strokeCalls, quad: stats.quadCalls, fills: stats.fillCalls, liveClears: stats.liveClears, baseClears: stats.baseClears,
      rectReads: stats.rectReads, styleReads: stats.styleReads, offsetReads: stats.offsetReads,
    });
    window.__perfDiff = (after, before) => {
      const out = {};
      for (const key of Object.keys(after)) out[key] = after[key] - before[key];
      return out;
    };
    window.__perfLong = async (id, cx, cy, rx, ry, durationMs) => {
      const T = window.__perfInput;
      stats.counting = true;
      window.__perfReset();
      let before = window.__perfSnapshot();
      T.down(id, 'pen', cx + rx, cy, { pressure: 0.5 });
      let prevTime = performance.now();
      const start = prevTime;
      const rows = [];
      while (true) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const now = performance.now();
        const cur = window.__perfSnapshot();
        rows.push({ dt: now - prevTime, ...window.__perfDiff(cur, before) });
        prevTime = now; before = cur;
        if (now - start >= durationMs) break;
        const t = (now - start) / durationMs;
        const angle = t * Math.PI * 20; // ten full loops over the timed trace
        T.move(id, 'pen', cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry, { pressure: 0.45 + 0.35 * (0.5 + 0.5 * Math.sin(angle * 2)) });
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      const cur = window.__perfSnapshot();
      rows.push({ dt: now - prevTime, ...window.__perfDiff(cur, before) });
      stats.counting = false;
      T.up(id, 'pen', cx + rx, cy);
      return rows;
    };
    window.__perfBurst = async (id, x0, x1, y0, amplitude, cycles, frameCount, movesPerFrame, track) => {
      const T = window.__perfInput;
      stats.counting = track;
      if (track) window.__perfReset();
      let before = track ? window.__perfSnapshot() : null;
      const yAt = (t) => y0 + amplitude * Math.sin(t * Math.PI * 2 * cycles);
      T.down(id, 'pen', x0, yAt(0), { pressure: 0.5 });
      let prevTime = performance.now();
      const rows = [];
      const snapshotRow = (now) => {
        if (!track) { prevTime = now; return; }
        const cur = window.__perfSnapshot();
        rows.push({ dt: now - prevTime, ...window.__perfDiff(cur, before) });
        prevTime = now; before = cur;
      };
      for (let f = 0; f < frameCount; f++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        snapshotRow(performance.now());
        for (let j = 0; j < movesPerFrame; j++) {
          const step = f * movesPerFrame + j + 1;
          const t = step / (frameCount * movesPerFrame);
          T.move(id, 'pen', x0 + (x1 - x0) * t, yAt(t), { pressure: 0.5 + 0.2 * Math.sin(t * Math.PI * 4) });
        }
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      snapshotRow(performance.now());
      stats.counting = false;
      T.up(id, 'pen', x1, yAt(1));
      return rows;
    };
  });
}

try {
  const work = makeWorkdir('wa-perf-');
  const docPath = work.docPath;
  const originalHash = sha256(docPath);
  ctx = await launch(work.dataDir);
  let { app, win, logs } = ctx;
  await openDoc(app, win, docPath);
  await installPerfProbe(win);

  mark('P1 simulated DPR 3 clamps both ink layers to 1.5x backing');
  const dprResult = await win.evaluate(() => {
    try { Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => 3 }); window.dispatchEvent(new Event('resize')); return window.devicePixelRatio; }
    catch (error) { return String(error); }
  });
  console.log('  simulated devicePixelRatio ->', dprResult);
  assert.equal(dprResult, 3, 'renderer must accept the DPR simulation for this check');
  await win.waitForTimeout(850);
  const sizes = await win.evaluate(() => {
    const shell = document.querySelector('.page-shell[data-page-index="0"]');
    const r = shell.getBoundingClientRect();
    const base = document.querySelector('canvas.ink-base[data-page-index="0"]');
    const live = document.querySelector('canvas.ink-live[data-page-index="0"]');
    return { rectW: r.width, rectH: r.height, baseW: base.width, baseH: base.height, liveW: live.width, liveH: live.height, dpr: window.devicePixelRatio };
  });
  console.log('  DPR3 backing', JSON.stringify(sizes));
  assert.ok(Math.abs(sizes.liveW - Math.round(sizes.rectW * 1.5)) <= 2, 'live backing uses the final clamped limit 1.5, not raw DPR 3');
  assert.ok(Math.abs(sizes.liveH - Math.round(sizes.rectH * 1.5)) <= 2, 'live backing height uses clamped DPR 1.5');
  assert.equal(sizes.baseW, sizes.liveW);
  assert.equal(sizes.baseH, sizes.liveH);
  assert.ok(sizes.liveW < sizes.rectW * 2, 'backing is half the raw 3x pixel width and below 2x CSS');

  // -------------------------------------------------------------------------
  // P2. Two concurrent pens: incremental indices are independent; lifting one
  // keeps the other writer's wet ink and commits only the lifted stroke.
  // -------------------------------------------------------------------------
  await win.locator('button[data-action="tool-pen"]').click();
  await pickColor(win, '#7c3aed');
  await setWidth(win, 10);
  mark('P2 concurrent pens keep independent incremental live streaks and partial commits');
  await win.evaluate(() => {
    const T = window.__perfInput;
    T.down(601, 'pen', 360, 420, { pressure: 0.5 });
    T.move(601, 'pen', 405, 440, { pressure: 0.6 });
    T.move(601, 'pen', 475, 422, { pressure: 0.7 });
    T.move(601, 'pen', 478, 422, { pressure: 0.7 });
  });
  await frames(win, 3);
  assert.ok(await liveAt(win, 360, 420) > 20, 'pen A dot is live');
  assert.ok(await liveAt(win, 475, 422) > 20, 'pen A latest smoothed piece is live');
  assert.equal(await baseAt(win, 475, 422), 0);
  await win.evaluate(() => {
    const T = window.__perfInput;
    T.down(602, 'pen', 360, 760, { pressure: 0.5 });
    T.move(602, 'pen', 410, 776, { pressure: 0.6 });
    T.move(602, 'pen', 482, 762, { pressure: 0.7 });
    T.move(602, 'pen', 485, 762, { pressure: 0.7 });
  });
  await frames(win, 3);
  assert.ok(await liveAt(win, 482, 762) > 20, 'pen B live streak appears alongside A');
  assert.ok(await liveAt(win, 475, 422) > 20, 'A ink is still live after B started');
  assert.equal(await baseAt(win, 482, 762), 0);
  await win.evaluate(() => window.__perfInput.up(601, 'pen', 478, 422));
  await frames(win, 3);
  await win.waitForTimeout(60);
  assert.ok(await baseAt(win, 475, 422) > 20, 'lifting A commits it to the static layer');
  assert.ok(await liveAt(win, 482, 762) > 20, 'lifting A must not clear B wet ink');
  assert.equal(await baseAt(win, 482, 762), 0, 'B is still uncommitted while held');
  assert.ok(await liveAt(win, 475, 422) > 20, 'opaque A pixels may stay in live until the last writer lifts');
  await win.evaluate(() => {
    const T = window.__perfInput;
    T.move(602, 'pen', 560, 772, { pressure: 0.8 });
    T.move(602, 'pen', 563, 772, { pressure: 0.8 });
  });
  await frames(win, 3);
  assert.ok(await liveAt(win, 560, 772) > 20, 'B continues extending incrementally after A lifted');
  assert.ok(await liveAt(win, 482, 762) > 20, 'B early wet ink is still present');
  assert.equal(await baseAt(win, 560, 772), 0);
  await win.screenshot({ path: path.join(RESULTS, 'e2e-perf-concurrent-in-progress.png') });
  await win.evaluate(() => window.__perfInput.up(602, 'pen', 563, 772));
  await frames(win, 3);
  await win.waitForTimeout(80);
  assert.ok(await baseAt(win, 475, 422) > 20 && await baseAt(win, 482, 762) > 20 && await baseAt(win, 560, 772) > 20, 'both completed strokes are on base');
  assert.equal(await liveAt(win, 475, 422), 0, 'last writer lifted: live clears completely');
  assert.equal(await liveAt(win, 560, 772), 0);
  await win.locator('button[data-action="undo"]').click();
  await frames(win, 2);
  assert.ok(await baseAt(win, 475, 422) > 20, 'undo removes only the last writer (B)');
  assert.equal(await baseAt(win, 560, 772), 0);
  await win.locator('button[data-action="redo"]').click();
  await frames(win, 2);
  assert.ok(await baseAt(win, 560, 772) > 20, 'redo restores B incrementally rebuilt on base');

  // -------------------------------------------------------------------------
  // P3. A live highlighter must stay one 0.36-alpha layer, not darken at joins.
  // -------------------------------------------------------------------------
  mark('P3 incremental highlighter stays translucent at multiple frame seams');
  await win.locator('button[data-action="tool-highlighter"]').click();
  await pickColor(win, '#f59e0b');
  await setWidth(win, 6);
  await win.evaluate(() => window.__perfInput.down(603, 'pen', 350, 870, { pressure: 0.5 }));
  await frames(win, 2);
  for (const [x, n] of [[445, 2], [545, 2], [675, 2], [835, 2]]) {
    await win.evaluate(({ x, y, id }) => { const T = window.__perfInput; T.move(id, 'pen', x, y, { pressure: 0.5 }); T.move(id, 'pen', x + 3, y, { pressure: 0.5 }); }, { x, y: 870, id: 603 });
    await frames(win, n);
  }
  const hlSamples = [];
  for (const x of [370, 395, 420, 440, 460, 490, 520, 540, 565, 600, 640]) hlSamples.push(await liveAt(win, x, 870));
  console.log('  live highlighter alpha samples', JSON.stringify(hlSamples));
  assert.ok(hlSamples.every((a) => a > 45 && a < 122), 'live highlighter stays near 0.36 alpha without dark overlap beads: ' + hlSamples.join(','));
  await win.screenshot({ path: path.join(RESULTS, 'e2e-perf-highlighter-in-progress.png') });
  await win.evaluate(() => window.__perfInput.up(603, 'pen', 838, 870));
  await frames(win, 3);
  await win.waitForTimeout(80);
  assert.equal(await liveAt(win, 490, 870), 0, 'highlighter up clears live');
  assert.ok(await baseAt(win, 490, 870) > 20, 'highlighter committed to static layer');

  mark('P3b second finger entering the gesture window cancels incremental wet ink without residue');
  await win.evaluate(() => {
    const T = window.__perfInput;
    // Synthetic pen pointerup keeps hover state until it is cancelled/leaves;
    // clear that hover so this is a pure touch-only gesture check.
    T.cancel(601, 'pen', 478, 422); T.cancel(602, 'pen', 563, 772); T.cancel(603, 'pen', 838, 870);
    T.down(604, 'touch', 590, 530, { width: 22, height: 22 });
    T.move(604, 'touch', 675, 545);
    T.move(604, 'touch', 678, 545);
  });
  await frames(win, 3);
  assert.ok(await liveAt(win, 675, 545) > 20, 'first finger has incremental wet ink before the second lands');
  assert.equal(await baseAt(win, 675, 545), 0);
  await win.screenshot({ path: path.join(RESULTS, 'e2e-perf-gesture-cancel-before.png') });
  await win.evaluate(() => window.__perfInput.down(605, 'touch', 900, 530, { width: 22, height: 22 }));
  await frames(win, 3);
  assert.equal(await liveAt(win, 675, 545), 0, 'entering the two-finger gesture clears the first wet stroke completely');
  assert.equal(await liveAt(win, 590, 530), 0, 'no residue remains at the first finger\'s start dot');
  assert.equal(await baseAt(win, 675, 545), 0, 'canceled wet ink is never committed');
  assert.equal((await surface(win)).saveText, '未保存改动', 'the cancel did not add history or revert the earlier successful strokes');
  await win.evaluate(() => { const T = window.__perfInput; T.up(604, 'touch', 678, 545); T.up(605, 'touch', 900, 530); });
  await frames(win, 4);
  await win.waitForTimeout(220);
  assert.equal(await liveAt(win, 675, 545), 0, 'gesture ends with a clean live layer');
  assert.equal(await liveAt(win, 590, 530), 0);
  assert.equal((await surface(win)).zoom, '195%', 'a stationary two-finger gesture leaves zoom unchanged');

  await pickColor(win, '#16a34a');
  await setWidth(win, 6);
  await win.locator('button[data-action="tool-pen"]').click();

  // -------------------------------------------------------------------------
  // P3b. Opt-in diagnostics (off by default): switch it on through the real
  // settings dialog, then capture GPU status, the compositor LayerTree and
  // timed flush/rAF statistics during the upcoming five-second live stroke.
  // -------------------------------------------------------------------------
  mark('P3b enable 设置 → 性能诊断 and prepare main-process diagnostics capture');
  await enablePerformanceDiagnostics(win, work.dataDir);
  const gpuStatus = parseLogRecord(mainLog(work.dataDir), 'gpu feature status ');
  assert.ok(gpuStatus && typeof gpuStatus['2d_canvas'] === 'string' && typeof gpuStatus.gpu_compositing === 'string', 'main logged settled GPU feature status at startup');
  assert.equal(gpuStatus['2d_canvas'], 'enabled', 'hardware 2D canvas is enabled after GPU process startup');
  assert.equal(gpuStatus.gpu_compositing, 'enabled', 'hardware compositing is enabled after GPU process startup');
  assert.match(mainLog(work.dataDir), /gpu info settled .*"glImplementationParts":"\(gl=egl-angle,angle=d3d11\)"/, 'settled GPU info names the ANGLE D3D11 backend');
  assert.match(mainLog(work.dataDir), /app starting version=/, 'the normal startup log is still present');

  // -------------------------------------------------------------------------
  // P4. One pointermove per frame for >5s around 10 circles. Per-frame canvas
  // operations must stay constant instead of growing with the stroke length.
  // -------------------------------------------------------------------------
  mark('P4 >5s ten-loop real-time curve: O(new points) per frame, no live clear, no layout reads');
  const longRows = await win.evaluate(() => window.__perfLong(801, 700, 555, 170, 115, 5250));
  const longStats = summarize(longRows, 8);
  console.log('  LONG', JSON.stringify(longStats));
  const reportText = await waitFor('renderer performance diagnostics report in the main log', () => {
    const text = mainLog(work.dataDir);
    return text.includes('performance diagnostics report ') ? text : '';
  });
  const diagnosticTree = parseLogRecord(reportText, 'performance diagnostics layerTree ');
  const diagnosticReport = parseLogRecord(reportText, 'performance diagnostics report ');
  assert.ok(diagnosticTree && diagnosticTree.kind === 'word-annotator-layer-tree', 'CDP LayerTree snapshot is in the main log');
  assert.ok(diagnosticReport && diagnosticReport.kind === 'word-annotator-performance-diagnostics', 'flush/rAF report is in the main log');
  assert.equal(diagnosticTree.sessionId, diagnosticReport.sessionId, 'layer tree and timing report share one writing session');
  assert.ok(diagnosticReport.writingMs >= 5000 && diagnosticReport.writingMs < 5400, 'collected one ~5s active writing window: ' + diagnosticReport.writingMs);
  assert.ok(diagnosticReport.flush.count >= 100, 'flushLive was timed on the hot path: ' + diagnosticReport.flush.count);
  assert.ok(diagnosticReport.flush.medianMs < 6, 'JS flush median stays under the 6ms reference: ' + diagnosticReport.flush.medianMs);
  assert.ok(diagnosticReport.raf.count >= 100, 'adjacent rAF intervals were collected: ' + diagnosticReport.raf.count);
  assert.equal(diagnosticReport.version, 2, 'diagnostics report includes the feel-oriented metrics');
  assert.ok(diagnosticReport.inputLatency && diagnosticReport.inputLatency.count >= 100, 'pointermove timestamps were paired with their completed incremental flush: ' + JSON.stringify(diagnosticReport.inputLatency));
  assert.ok(diagnosticReport.inputLatency.medianMs >= 0 && diagnosticReport.inputLatency.maxMs >= diagnosticReport.inputLatency.p95Ms && diagnosticReport.inputLatency.p95Ms >= diagnosticReport.inputLatency.medianMs, 'input latency summary is ordered and non-negative');
  assert.ok(diagnosticReport.inputLatency.medianMs <= 4, 'event->completed flush median is now within the 4ms touch-response target, got ' + diagnosticReport.inputLatency.medianMs + 'ms');
  assert.equal(diagnosticReport.droppedFrames.thresholdMs, 20);
  assert.equal(diagnosticReport.droppedFrames.total, diagnosticReport.raf.count, 'dropped-frame denominator is every active rAF interval');
  assert.ok(diagnosticReport.droppedFrames.count >= 0 && diagnosticReport.droppedFrames.count <= diagnosticReport.droppedFrames.total);
  assert.ok(Math.abs(diagnosticReport.droppedFrames.ratio - diagnosticReport.droppedFrames.count / diagnosticReport.droppedFrames.total) < 0.002, 'dropped ratio matches count/total');
  assert.ok(diagnosticReport.compositing, 'main process attached the CDP tracing CompositeLayers summary to the same report');
  assert.equal(diagnosticReport.compositing.source, 'cdp-tracing');
  assert.equal(diagnosticReport.compositing.status, 'ok', 'tracing completed without protocol errors: ' + JSON.stringify(diagnosticReport.compositing));
  const trace = diagnosticReport.compositing;
  assert.ok(trace.windowMs >= 4500 && trace.windowMs < 8000, 'trace spans the active writing window: ' + trace.windowMs);
  if (trace.legacyEventAvailable) {
    assert.ok(trace.compositeLayersCount > 0 && trace.averageMs > 0, 'legacy CompositeLayers average is available when emitted: ' + JSON.stringify(trace));
  } else {
    // Electron 38.8.6 / Chromium 140 does not contain or emit the legacy trace slice.
    // Keep the literal field honest (0/null) and require measured modern stages.
    assert.equal(trace.compositeLayersCount, 0);
    assert.equal(trace.averageMs, null);
    assert.match(trace.note || '', /did not emit the legacy CompositeLayers event/);
    const stages = new Map(trace.stageMetrics.map((entry) => [entry.stage, entry]));
    for (const required of ['rendererMainFrame', 'canvasImageUpload', 'rasterWorkerTask', 'displayDrawAndSwap', 'gpuSwapBuffers']) {
      const stage = stages.get(required);
      assert.ok(stage && stage.count > 0 && stage.averageMs > 0, 'modern trace stage ' + required + ' has a measured average: ' + JSON.stringify(stage));
      assert.ok(stage.maxMs >= stage.p95Ms && stage.p95Ms >= stage.medianMs && stage.medianMs >= 0, required + ' summary is ordered');
    }
  }
  assert.equal(trace.dataLossOccurred, false, 'trace buffer did not overflow');
  console.log('  GPU_STATUS', JSON.stringify(gpuStatus));
  for (const layer of diagnosticTree.layers) {
    console.log('  LAYER', JSON.stringify({
      layerId: layer.layerId, parentLayerId: layer.parentLayerId, nodeId: layer.nodeId, backendNodeId: layer.backendNodeId,
      selector: layer.selector, tagName: layer.tagName, className: layer.className,
      boundsCss: layer.boundsCss, boundsDevice: layer.boundsDevice, boundsSource: layer.boundsSource,
      drawsContent: layer.drawsContent, composited: layer.composited, independentLayer: layer.independentLayer,
      compositingReasons: layer.compositingReasons, style: layer.style, layer: layer.layer,
    }));
  }
  console.log('  DIAGNOSTICS', JSON.stringify({ dpr: diagnosticTree.devicePixelRatio, flush: diagnosticReport.flush, raf: diagnosticReport.raf, context: diagnosticReport.context, treeError: diagnosticTree.error || null }));
  console.log('  FEEL', JSON.stringify({ inputLatency: diagnosticReport.inputLatency, droppedFrames: diagnosticReport.droppedFrames }));
  console.log('  TRACE', JSON.stringify({ windowMs: trace.windowMs, traceEvents: trace.traceEvents, traceBytes: trace.traceBytes, legacyEventAvailable: trace.legacyEventAvailable, compositeLayersCount: trace.compositeLayersCount, averageMs: trace.averageMs, stageMetrics: trace.stageMetrics, note: trace.note || null }));
  const drawnLayers = {};
  for (const cls of ['ink-base', 'ink-live']) {
    const matches = diagnosticTree.layers.filter((layer) => layer.drawsContent && (layer.className || '').split(/\s+/).includes(cls));
    assert.equal(matches.length, 1, 'exactly one drawn ' + cls + ' compositor layer in the active-writing snapshot');
    const layer = matches[0];
    drawnLayers[cls] = layer;
    assert.equal(layer.independentLayer, true, cls + ' is its own named composited layer');
    assert.ok(layer.backendNodeId > 0 && layer.nodeId > 0, cls + ' reports nodeId and backendNodeId');
    assert.ok(layer.compositingReasons.includes('WillChangeTransform'), cls + ' was promoted by will-change: transform');
    assert.equal(layer.boundsSource, 'dom-box-model');
    assert.ok(layer.boundsCss.width > 1000 && layer.boundsCss.height > 1500, cls + ' CSS bounds cover its page');
    assert.ok(Math.abs(layer.boundsDevice.width - layer.boundsCss.width * diagnosticTree.devicePixelRatio) < 0.01, cls + ' reports CSS and device-pixel bounds');
    assert.equal(layer.style?.willChange, 'transform', cls + ' computed will-change is transform');
  }
  assert.ok(Math.abs(drawnLayers['ink-base'].boundsCss.x - drawnLayers['ink-live'].boundsCss.x) < 0.01 && Math.abs(drawnLayers['ink-base'].boundsCss.y - drawnLayers['ink-live'].boundsCss.y) < 0.01, 'base and live layers have identical page-aligned bounds');
  const pagesLayer = diagnosticTree.layers.find((layer) => (layer.className || '').split(/\s+/).includes('pages'));
  assert.ok(pagesLayer && pagesLayer.drawsContent && pagesLayer.independentLayer, '.pages is an independent drawing layer');
  assert.ok(pagesLayer.compositingReasons.includes('WillChangeTransform'), '.pages layer is backed by its zoom transform');
  assert.ok(Math.abs(pagesLayer.boundsCss.width - drawnLayers['ink-base'].boundsCss.width) < 0.01, '.pages bounds width matches its page content');
  assert.ok(pagesLayer.boundsCss.height >= drawnLayers['ink-base'].boundsCss.height * 6, '.pages bounds span the full six-page column');
  assert.ok(pagesLayer.boundsDevice.width > pagesLayer.boundsCss.width, '.pages reports separate CSS and device bounds');
  assert.ok(longRows.length > 210, 'the real timed trace spans at least five seconds of animation frames: ' + longRows.length);
  assert.ok(longStats.dtMedian <= 17.5, 'acceptance: five-second curve dtMedian <= 17.5ms, measured ' + longStats.dtMedian);
  assert.ok(diagnosticReport.raf.medianMs <= 18, 'diagnostic rAF median also near 60Hz: ' + diagnosticReport.raf.medianMs + 'ms');
  assert.equal(longStats.strokeMedian, 1, 'the number of live strokes per frame is unchanged');
  assert.equal(longStats.liveClears, 0, 'no live clearRect during pointermove/rAF');
  assert.equal(longStats.baseClears, 0);
  assert.equal(longStats.rectReads, 0, 'pointermove/rAF path performs no getBoundingClientRect');
  assert.equal(longStats.styleReads, 0, 'pointermove/rAF path performs no getComputedStyle');
  assert.equal(longStats.offsetReads, 0, 'pointermove/rAF path performs no offsetWidth/Height read');
  assert.ok(longStats.strokeP95 <= 2, 'about one incremental stroke per frame even near the end: p95=' + longStats.strokeP95);
  assert.ok(longStats.strokeMax <= 6, 'no late-frame spike from repainting the whole stroke: max=' + longStats.strokeMax);
  assert.ok(longStats.quadTotal >= 100, 'quadraticCurveTo used for incremental pieces: ' + longStats.quadTotal);
  assert.ok(longStats.strokeTotal >= 100, 'new pieces were emitted over the trace: ' + longStats.strokeTotal);
  assert.ok(longStats.dtP95 < 70, 'no sustained frame stalls (p95=' + longStats.dtP95 + ' ms)');
  assert.ok(longStats.lateMedian <= longStats.earlyMedian * 1.6 + 4, 'late frames do not degrade versus early frames: ' + longStats.earlyMedian + ' -> ' + longStats.lateMedian + ' ms');
  await frames(win, 2);
  await win.waitForTimeout(80);
  assert.equal(await liveAt(win, 700, 440), 0, 'after up the long stroke is not left on live');
  assert.ok(await baseAt(win, 700, 440) > 20, 'the long stroke is committed to base');
  await save(win);
  let strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 4, 'two pens + highlighter + long pen');
  const longStroke = strokes[3];
  assert.ok(longStroke.points.length > 210, 'the timed stroke really accumulated a long point list: ' + longStroke.points.length);
  assert.ok(await sampleStrokePoint(win, longStroke) > 20, 'long committed stroke renders at its stored coordinates');

  // The HUD is diagnostic-only: after the one-shot report it keeps live FPS and
  // the current pointermove→canvas-flush latency visible while diagnostics is on.
  const hudDuringWriting = await win.evaluate(async () => {
    const T = window.__perfInput;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    T.down(806, 'pen', 420, 600, { pressure: 0.5 });
    for (let i = 1; i <= 6; i++) { T.move(806, 'pen', 420 + i * 9, 600 + (i % 2) * 4, { pressure: 0.5 + i * 0.03 }); await frame(); }
    await frame();
    const root = document.querySelector('#performanceHud');
    const during = { visible: !!root && getComputedStyle(root).display !== 'none', text: root?.innerText || '' };
    T.up(806, 'pen', 474, 600);
    return during;
  });
  console.log('  HUD_LIVE', JSON.stringify(hudDuringWriting));
  assert.equal(hudDuringWriting.visible, true);
  assert.match(hudDuringWriting.text, /\d+\s*fps/, 'HUD shows live rounded frames per second during writing: ' + hudDuringWriting.text);
  assert.match(hudDuringWriting.text, /本次输入→像素\s*\d+\.\d\s*ms/, 'HUD shows the measured event→completed-flush latency of the held stroke: ' + hudDuringWriting.text);
  await frames(win, 2); await win.waitForTimeout(100);
  await win.locator('button[data-action="undo"]').click();
  await frames(win, 2); await win.waitForTimeout(80);
  assert.equal(sidecarStrokes(docPath).length, 4, 'undo removed only the HUD probe stroke');

  // -------------------------------------------------------------------------
  // P5. Draw 21 long strokes in a row; compare the 21st with the first in the run.
  // -------------------------------------------------------------------------
  mark('P5 draw 21 long strokes in a row; the 21st still uses constant operations and frame time');
  const burst = await win.evaluate(async () => {
    const out = {};
    for (let k = 1; k <= 21; k++) {
      const rows = await window.__perfBurst(710 + k, 300, 1000, 305 + ((k - 1) % 6) * 95, 28, 2.5, 20, 6, k === 1 || k === 21);
      if (k === 1) out.first = rows;
      if (k === 21) out.last = rows;
    }
    return out;
  });
  // Drop the pointerdown frame: it captures the page mapping and protects the
  // page once. Only frames driven by pointermove/rAF are checked for reflows.
  const firstStats = summarize(burst.first, 1);
  const lastStats = summarize(burst.last, 1);
  console.log('  first stroke pointerdown frame reflow reads', burst.first[0].rectReads, burst.first[0].styleReads, burst.first[0].offsetReads);
  console.log('  STROKE_1', JSON.stringify(firstStats));
  console.log('  STROKE_21', JSON.stringify(lastStats));
  assert.ok(firstStats.frames >= 20 && lastStats.frames >= 20);
  assert.ok(firstStats.rectReads === 0 && firstStats.styleReads === 0 && firstStats.offsetReads === 0, 'burst path also avoids forced reflow');
  assert.ok(lastStats.rectReads === 0 && lastStats.styleReads === 0 && lastStats.offsetReads === 0);
  assert.equal(firstStats.liveClears, 0);
  assert.equal(lastStats.liveClears, 0);
  assert.ok(Math.abs(lastStats.strokeMedian - firstStats.strokeMedian) <= 1, '21st stroke emits the same number of live strokes per frame');
  assert.ok(lastStats.strokeMax <= firstStats.strokeMax + 2, '21st has no growing per-frame repaint: ' + firstStats.strokeMax + ' vs ' + lastStats.strokeMax);
  assert.ok(Math.abs(lastStats.dtMedian - firstStats.dtMedian) < 3, 'acceptance: first vs 21st dtMedian differs by <3ms: ' + firstStats.dtMedian + ' -> ' + lastStats.dtMedian + ' ms');
  assert.ok(lastStats.dtMedian <= firstStats.dtMedian * 1.5 + 4, '21st frame median is not slower: ' + firstStats.dtMedian + ' -> ' + lastStats.dtMedian + ' ms');
  assert.ok(lastStats.dtP95 <= firstStats.dtP95 * 1.8 + 8, '21st p95 is not degraded: ' + firstStats.dtP95 + ' -> ' + lastStats.dtP95 + ' ms');
  await frames(win, 2);
  await win.waitForTimeout(100);
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 25, 'two concurrent pens + highlighter + long trace + twenty-one bursts');
  const bursts = strokes.slice(4);
  assert.equal(bursts.length, 21);
  assert.ok(bursts.every((s) => s.points.length >= 100), 'all twenty-one burst strokes are long: ' + bursts.map((s) => s.points.length).join(','));
  assert.ok(strokes.every((s) => s.color !== '#000000'));
  assert.equal(await liveAt(win, 650, 305), 0, 'last burst leaves no live residue');
  assert.ok(await sampleStrokePoint(win, strokes[24]) > 20, '21st burst stroke is committed to base');

  // -------------------------------------------------------------------------
  // P6. At 300% zoom with simulated DPR3 the effective DPR is still 1.5.
  // This portrait fixture is 3572 px wide (< 4096); the 4096 hard cap for wider
  // pages is covered by the computeCanvasBacking unit tests.
  // -------------------------------------------------------------------------
  mark('P6 zoom to 300% at DPR3 keeps the 1.5x effective DPR and below the 4096 width guard');
  await win.evaluate(() => { const buttons = document.querySelectorAll('button[data-action="zoom-in"]'); for (let i = 0; i < 12; i++) buttons[0].click(); });
  await win.waitForTimeout(1400);
  const capped = await win.evaluate(() => {
    const shell = document.querySelector('.page-shell[data-page-index="0"]');
    const r = shell.getBoundingClientRect();
    const base = document.querySelector('canvas.ink-base[data-page-index="0"]');
    const live = document.querySelector('canvas.ink-live[data-page-index="0"]');
    return { zoom: document.querySelector('#zoomValue')?.textContent, rectW: r.width, rectH: r.height, baseW: base.width, baseH: base.height, liveW: live.width, liveH: live.height, dpr: window.devicePixelRatio };
  });
  console.log('  CAPPED', JSON.stringify(capped));
  assert.equal(capped.zoom, '300%');
  const expectedW = Math.round(capped.rectW * 1.5);
  assert.equal(capped.baseW, expectedW, '1.5x effective DPR applies to ink-base at 300%');
  assert.equal(capped.liveW, expectedW, '1.5x effective DPR applies to ink-live at 300%');
  const expectedH = Math.round(capped.rectH * 1.5);
  assert.ok(Math.abs(capped.baseH - expectedH) <= 2, 'height uses the same effective DPR: ' + capped.baseH + ' vs ' + expectedH);
  assert.ok(Math.abs(capped.baseH / capped.baseW - capped.rectH / capped.rectW) < 0.002, 'aspect ratio preserved after DPR reduction');
  assert.ok(capped.baseW < 4096, 'this portrait page stays below the 4096 hard width cap');
  assert.ok(capped.baseW < capped.rectW * 2, 'effective DPR is 1.5, below the former 2x cap');
  assert.ok(!logs.some((l) => l.startsWith('[pageerror]')), 'pageerror: ' + logs.join(' | '));
  assert.equal(sha256(docPath), originalHash, 'original docx bytes must not change');
  await closeWindowAndWait(app, win);
  ctx = null;
  console.log('E2E PERF PASS — DPR3 clamped to 1.5x with 21/21 strokes stable; concurrent incremental streaks and partial commit; live highlighter alpha; >5s ten-loop curve frame stats; 4096px width guard unit-tested for wide pages. workdir=' + work.dir);
} catch (error) {
  console.error('E2E PERF FAILED at phase: ' + phase);
  console.error(error?.stack || error);
  if (ctx) {
    try { await ctx.win.screenshot({ path: path.join(RESULTS, 'e2e-perf-failure.png') }); } catch {}
    try { console.error('SURFACE', JSON.stringify(await surface(ctx.win))); } catch {}
    console.error('LOGS', ctx.logs.join(' | '));
    // A dirty test document makes a polite app.close() wait for the unsaved
    // prompt. On failure we just stop this test instance.
    try { ctx.app.process().kill('SIGKILL'); } catch {}
    try { await Promise.race([ctx.app.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1500))]); } catch {}
  }
  process.exitCode = 1;
}
