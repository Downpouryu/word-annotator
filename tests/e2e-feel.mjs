import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RESULTS, makeWorkdir, sha256, launch, openDoc, save, sidecarStrokes, surface, closeWindowAndWait } from './e2e-helpers.mjs';

const work = makeWorkdir('wa-feel-');
let ctx = null;
let phase = 'startup';
const mark = (label) => console.log('  ... ' + label);
const median = (values) => {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round = (value, digits = 2) => +Number(value).toFixed(digits);

async function installFeelProbe(win) {
  await win.evaluate(() => {
    if (window.__feel) return;
    const viewport = document.getElementById('viewport');
    const live = () => document.querySelector('canvas.ink-live[data-page-index="0"]');
    const base = () => document.querySelector('canvas.ink-base[data-page-index="0"]');
    const init = (type, id, x, y, extra = {}) => ({
      pointerId: id, pointerType: type, isPrimary: true, bubbles: true, cancelable: true,
      clientX: x, clientY: y, width: extra.width ?? (type === 'touch' ? 20 : 1), height: extra.height ?? (type === 'touch' ? 20 : 1),
      pressure: extra.pressure ?? 0.5, button: extra.button ?? 0, buttons: extra.buttons ?? 1,
    });
    const alphaAt = (layer, x, y) => {
      const canvas = layer === 'base' ? base() : live();
      if (!canvas) return -1;
      const rect = canvas.getBoundingClientRect();
      const ctx = canvas.getContext('2d');
      if (!ctx) return -2;
      const px = Math.max(0, Math.min(canvas.width - 1, Math.round((x - rect.left) / rect.width * canvas.width)));
      const py = Math.max(0, Math.min(canvas.height - 1, Math.round((y - rect.top) / rect.height * canvas.height)));
      return ctx.getImageData(px, py, 1, 1).data[3];
    };
    const down = (id, x, y, type = 'pen', extra = {}) => {
      const event = new PointerEvent('pointerdown', init(type, id, x, y, extra));
      const started = performance.now();
      live().dispatchEvent(event);
      const elapsed = performance.now() - started;
      return { elapsed, liveAlpha: alphaAt('live', x, y), baseAlpha: alphaAt('base', x, y) };
    };
    const move = (id, x, y, type = 'pen', extra = {}) => {
      const event = new PointerEvent('pointermove', init(type, id, x, y, { ...extra, button: -1 }));
      const started = performance.now();
      viewport.dispatchEvent(event);
      const elapsed = performance.now() - started;
      return { elapsed, alpha: alphaAt('live', x, y) };
    };
    const up = (id, x, y, type = 'pen', extra = {}) => {
      const event = new PointerEvent('pointerup', init(type, id, x, y, { ...extra, pressure: 0, buttons: 0 }));
      const started = performance.now();
      viewport.dispatchEvent(event);
      return { elapsed: performance.now() - started };
    };
    window.__feel = { alphaAt, down, move, up };
  });
}

try {
  ctx = await launch(work.dataDir);
  const { app, win, logs } = ctx;
  const originalHash = sha256(work.docPath);
  await openDoc(app, win, work.docPath);
  await installFeelProbe(win);

  // F1. pointerdown paints an opaque pen dot before dispatchEvent returns.
  phase = 'F1 pointerdown immediate dot';
  mark('F1 pen pointerdown -> same-macrotask live dot alpha');
  const f1 = await win.evaluate(() => window.__feel.down(1101, 500, 400, 'pen', { pressure: 0.5 }));
  console.log('  F1', JSON.stringify(f1));
  assert.ok(f1.liveAlpha > 0, 'pen dot must already be on ink-live inside the pointerdown task: ' + JSON.stringify(f1));
  assert.equal(f1.baseAlpha, 0, 'first dot is on live only before pointerup');
  assert.ok(f1.elapsed < 4, 'pointerdown dispatch including the synchronous first dot stays under 4ms: ' + f1.elapsed);
  await win.evaluate(async () => {
    window.__feel.up(1101, 500, 400);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.ok(await win.evaluate(() => window.__feel.alphaAt('base', 500, 400)) > 0, 'tap dot commits to base on the following frame');
  assert.equal(await win.evaluate(() => window.__feel.alphaAt('live', 500, 400)), 0, 'live is cleared after the last writer commits');

  // F2. One pointermove every ~8 ms. Each new piece is sampled at the midpoint
  // where the live incremental painter ends (not at the unfinalised pointer tip).
  phase = 'F2 pointermove latency';
  mark('F2 pointermove every 8ms -> live midpoint pixel latency');
  const f2 = await win.evaluate(async () => {
    const F = window.__feel, id = 1102, x0 = 500, y0 = 520, step = 16, count = 12;
    const first = F.down(id, x0, y0, 'pen', { pressure: 0.5 });
    const latencies = [], intervals = [], alphas = [];
    let prevAt = performance.now();
    for (let i = 1; i <= count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 8));
      const x = x0 + i * step, y = y0;
      const event = new PointerEvent('pointermove', { pointerId: id, pointerType: 'pen', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y, width: 1, height: 1, pressure: 0.5, button: -1, buttons: 1 });
      const started = performance.now();
      intervals.push(started - prevAt);
      prevAt = started;
      document.getElementById('viewport').dispatchEvent(event);
      // The synchronous handler has returned: that instant is when the pixels are
      // already present. The expensive getImageData below only verifies them and is
      // deliberately NOT charged to input latency.
      latencies.push(performance.now() - started);
      // Corresponding finalized endpoint of this move: midpoint(prevSample, thisSample).
      const alpha = F.alphaAt('live', x - step / 2, y);
      alphas.push(alpha);
    }
    F.up(id, x0 + count * step, y0);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { first, latencies, intervals, alphas };
  });
  const f2Latency = { median: round(median(f2.latencies)), max: round(Math.max(...f2.latencies)) };
  console.log('  F2', JSON.stringify({ samples: f2.latencies.length, medianMs: f2Latency.median, maxMs: f2Latency.max, intervalMedianMs: round(median(f2.intervals)), minAlpha: Math.min(...f2.alphas), latencies: f2.latencies.map((v) => round(v)) }));
  assert.ok(f2.alphas.every((alpha) => alpha > 0), 'every dispatched pointermove already has its midpoint pixels: ' + f2.alphas.join(','));
  assert.ok(f2Latency.median <= 4, 'event dispatch -> pixel-visible median must be <=4ms: ' + f2Latency.median);
  assert.ok(f2.intervals.every((dt) => dt >= 4), 'sampling cadence stays above the sync-flush threshold: ' + JSON.stringify(f2.intervals.map((v) => round(v, 1))));

  // F3. pointerup appends the final half-piece to live immediately and defers the
  // store/history/base commit to rAF. No long-frame average: measure this stroke.
  phase = 'F3 pointerup continuity and deferred commit';
  mark('F3 pointerup completes live endpoint synchronously; base commit arrives next frame <16ms');
  const f3 = await win.evaluate(async () => {
    const F = window.__feel, id = 1103, x0 = 500, y0 = 620;
    F.down(id, x0, y0, 'pen', { pressure: 0.5 });
    let x = x0, y = y0;
    for (let i = 1; i <= 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      x = x0 + i * 20; y = y0 + i * 2;
      F.move(id, x, y, 'pen', { pressure: 0.5 + i * 0.05 });
    }
    const beforeUpLive = F.alphaAt('live', x, y);
    const beforeUpBase = F.alphaAt('base', x, y);
    const upStarted = performance.now();
    const upResult = F.up(id, x, y);
    const upFinished = performance.now();
    const immediateLive = F.alphaAt('live', x, y);
    const immediateBase = F.alphaAt('base', x, y);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const observedAt = performance.now();
    return { x, y, beforeUpLive, beforeUpBase, upDispatchMs: upResult.elapsed, upHandlerAndReadMs: upFinished - upStarted, immediateLive, immediateBase, commitLatencyMs: observedAt - upStarted, baseAtEnd: F.alphaAt('base', x, y), liveAtEnd: F.alphaAt('live', x, y) };
  });
  console.log('  F3', JSON.stringify(f3));
  assert.ok(f3.immediateLive > 0, 'the final half-piece reaches the actual pointer endpoint synchronously on pointerup');
  assert.equal(f3.immediateBase, 0, 'static base commit is deferred, not performed in the pointerup task');
  assert.ok(f3.baseAtEnd > 0, 'the completed stroke is painted into ink-base by the next rAF');
  assert.equal(f3.liveAtEnd, 0, 'the last writer clears ink-live after committing');
  assert.ok(f3.commitLatencyMs < 16, 'pointerup -> static commit observation stays below 16ms: ' + round(f3.commitLatencyMs));
  assert.equal((await surface(win)).dirty, true, 'deferred add reaches dirty tracking when committed');

  // F4. Three rapid short strokes 20ms apart. Also start a fourth in the very same
  // task right after pointerup, before the prior commit rAF, to show non-blocking.
  phase = 'F4 rapid strokes / non-blocking next pointerdown';
  mark('F4 three short strokes 20ms apart + next pointerdown before preceding commit frame');
  const f4 = await win.evaluate(async () => {
    const F = window.__feel;
    const groups = [];
    for (let g = 0; g < 3; g++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const id = 1110 + g, x0 = 420, y0 = 700 + g * 65;
      const down = F.down(id, x0, y0, 'pen', { pressure: 0.5 });
      for (let i = 1; i <= 3; i++) F.move(id, x0 + i * 25, y0, 'pen', { pressure: 0.5 });
      F.up(id, x0 + 75, y0);
      groups.push({ startMs: down.elapsed, alpha: down.liveAlpha });
    }
    // The third pointerup queued its commit for the next rAF. Dispatch this
    // down immediately in the same JavaScript task: it must still paint at once.
    const quick = F.down(1120, 760, 800, 'pen', { pressure: 0.5 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (let i = 1; i <= 3; i++) F.move(1120, 760 + i * 25, 800, 'pen', { pressure: 0.5 });
    F.up(1120, 835, 800);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { groups, quick };
  });
  console.log('  F4', JSON.stringify(f4));
  assert.ok(f4.groups.every((g) => g.startMs <= 4 && g.alpha > 0), 'each group pointerdown shows its dot within 4ms: ' + JSON.stringify(f4.groups));
  assert.ok(f4.groups[2].startMs <= 4, 'third group start latency must be <=4ms: ' + f4.groups[2].startMs);
  assert.ok(f4.quick.elapsed <= 4 && f4.quick.liveAlpha > 0, 'next pen-down paints immediately before previous deferred commit rAF: ' + JSON.stringify(f4.quick));
  for (let g = 0; g < 3; g++) {
    assert.ok(await win.evaluate(({ x, y }) => window.__feel.alphaAt('base', x, y), { x: 420, y: 700 + g * 65 }) > 0, 'short stroke group ' + g + ' ultimately commits to base');
  }
  assert.ok(await win.evaluate(() => window.__feel.alphaAt('base', 760, 800)) > 0, 'stroke started while prior commit pending commits too');

  // F5. The async window must still be safe for save and undo. Dispatch up and
  // click the real toolbar control in one JS task, before the commit rAF runs.
  phase = 'F5 pending commit barriers';
  mark('F5 immediate save/undo after pointerup flushes deferred store add correctly');
  assert.equal(fs.existsSync(work.docPath + '.annotations.json'), false, 'no save yet; all prior strokes are in-memory');
  await win.evaluate(() => {
    const F = window.__feel, id = 1201;
    F.down(id, 735, 430, 'pen', { pressure: 0.5 });
    for (let i = 1; i <= 3; i++) F.move(id, 735 + i * 18, 430, 'pen', { pressure: 0.5 });
    F.up(id, 789, 430);
    document.querySelector('button[data-action="save"]').click();
  });
  await win.waitForFunction(() => document.querySelector('#statusSaveText')?.textContent === '无未保存改动', undefined, { timeout: 10000 });
  const savedStrokes = sidecarStrokes(work.docPath);
  console.log('  SAVE_BARRIER', JSON.stringify({ count: savedStrokes.length, lastPoints: savedStrokes[savedStrokes.length - 1]?.points.length }));
  assert.equal(savedStrokes.length, 8, 'immediate save includes seven prior strokes plus the just-lifted one');
  assert.ok(savedStrokes[savedStrokes.length - 1].points.length >= 4, 'saved last stroke has all its sampled points');

  const undoProbe = await win.evaluate(() => {
    const F = window.__feel, id = 1202, x = 770, y = 455;
    F.down(id, x, y, 'pen', { pressure: 0.5 });
    F.move(id, x + 24, y, 'pen', { pressure: 0.5 });
    F.move(id, x + 48, y, 'pen', { pressure: 0.5 });
    F.up(id, x + 48, y);
    const button = document.querySelector('button[data-action="undo"]');
    const disabled = button.disabled;
    button.click();
    return { disabled, baseAtStart: F.alphaAt('base', x, y), liveAtStart: F.alphaAt('live', x, y) };
  });
  console.log('  UNDO_BARRIER', JSON.stringify(undoProbe));
  assert.equal(undoProbe.disabled, false, 'undo is enabled for prior history before the pending add is flushed');
  assert.ok(undoProbe.baseAtStart === 0 && undoProbe.liveAtStart === 0, 'immediate undo flushes the add then removes exactly that just-finished stroke');
  const afterUndo = await surface(win);
  assert.equal(afterUndo.dirty, false, 'undo of the just-added stroke returns to the saved state without a later zombie commit');
  await win.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await win.evaluate(() => window.__feel.alphaAt('base', 770, 455)), 0, 'no deferred rAF resurrects an undone stroke');
  await win.locator('button[data-action="redo"]').click();
  await win.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  assert.ok(await win.evaluate(() => window.__feel.alphaAt('base', 770, 455)) > 0, 'redo restores the probe stroke at its page coordinates');
  await save(win);
  const finalStrokes = sidecarStrokes(work.docPath);
  assert.equal(finalStrokes.length, 9, 'final sidecar has eight fast strokes plus the redone probe');
  assert.equal(sha256(work.docPath), originalHash, 'the original docx bytes stay unchanged');
  assert.ok(!logs.some((entry) => entry.startsWith('[pageerror]')), 'no pageerror: ' + logs.join(' | '));
  await closeWindowAndWait(app, win);
  ctx = null;
  const f2Summary = { medianMs: f2Latency.median, maxMs: f2Latency.max, samples: f2.latencies.length };
  console.log('E2E FEEL PASS — F1 dot alpha=' + f1.liveAlpha + ' in ' + round(f1.elapsed, 3) + 'ms; F2 median=' + f2Summary.medianMs + 'ms max=' + f2Summary.maxMs + 'ms over ' + f2Summary.samples + ' moves; F3 immediate live endpoint alpha=' + f3.immediateLive + ', commit=' + round(f3.commitLatencyMs) + 'ms; F4 third start=' + round(f4.groups[2].startMs, 3) + 'ms, same-task next=' + round(f4.quick.elapsed, 3) + 'ms; save+undo barriers safe; 9 strokes saved. workdir=' + work.dir);
} catch (error) {
  console.error('E2E FEEL FAILED at phase: ' + phase);
  console.error(error?.stack || error);
  if (ctx) {
    try { await ctx.win.screenshot({ path: path.join(RESULTS, 'e2e-feel-failure.png') }); } catch {}
    try { console.error('SURFACE', JSON.stringify(await surface(ctx.win))); } catch {}
    console.error('LOGS', ctx.logs.join(' | '));
    try { ctx.app.process().kill('SIGKILL'); } catch {}
    try { await Promise.race([ctx.app.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1500))]); } catch {}
  }
  process.exitCode = 1;
}
