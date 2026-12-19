import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RESULTS, makeWorkdir, sha256, launch, openDoc, save, sidecarStrokes, sampleAlpha,
  sampleStrokePoint, drawMouse, setWidth, pickColor, surface, closeWindowAndWait,
} from './e2e-helpers.mjs';

const work = makeWorkdir('wa-touch-');
const docPath = work.docPath;
const originalHash = sha256(docPath);
let ctx = null;
let phase = 'start';
function mark(name) { phase = name; console.log('  ... ' + name); }
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

async function frames(win, count = 3) {
  await win.evaluate((n) => new Promise((resolve) => {
    let seen = 0;
    const step = () => { seen += 1; if (seen >= n) resolve(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }), count);
}

async function installTouchHelpers(win) {
  await win.evaluate(() => {
    const viewport = document.querySelector('#viewport');
    const live = () => document.querySelector('canvas.ink-live[data-page-index="0"]');
    const init = (type, id, x, y, extra) => {
      const isPen = type === 'pen';
      return {
        pointerId: id, pointerType: type, isPrimary: true, bubbles: true, cancelable: true,
        clientX: x, clientY: y,
        width: extra.width ?? (type === 'touch' ? 20 : 1),
        height: extra.height ?? (type === 'touch' ? 20 : 1),
        pressure: extra.pressure ?? (extra.hover ? 0 : 0.5),
        button: extra.button ?? 0,
        buttons: extra.buttons ?? (type === 'pen' && extra.hover ? 0 : 1),
        coalescedEvents: [],
      };
    };
    window.__waTest = {
      down(id, type, x, y, extra = {}) {
        const target = live();
        if (!target) throw new Error('page-0 live canvas not loaded');
        target.dispatchEvent(new PointerEvent('pointerdown', init(type, id, x, y, extra)));
      },
      move(id, type, x, y, extra = {}) {
        viewport.dispatchEvent(new PointerEvent('pointermove', { ...init(type, id, x, y, extra), button: -1 }));
      },
      up(id, type, x, y, extra = {}) {
        viewport.dispatchEvent(new PointerEvent('pointerup', init(type, id, x, y, { ...extra, buttons: 0, pressure: 0 })));
      },
      cancel(id, type, x, y, extra = {}) {
        viewport.dispatchEvent(new PointerEvent('pointercancel', init(type, id, x, y, { ...extra, buttons: 0, pressure: 0 })));
      },
    };
  });
}

async function countLaserDots(win) {
  return await win.locator('.laser-dot').count();
}

async function logicalToClient(win, point) {
  return await win.evaluate(({ lx, ly }) => {
    const shell = document.querySelector('.page-shell[data-page-index="0"]');
    const rect = shell.getBoundingClientRect();
    return { x: rect.left + (lx / Number(shell.dataset.logicalWidth)) * rect.width, y: rect.top + (ly / Number(shell.dataset.logicalHeight)) * rect.height };
  }, { lx: point[0], ly: point[1] });
}

try {
  ctx = await launch(work.dataDir);
  let { app, win, logs } = ctx;
  await openDoc(app, win, docPath);
  await installTouchHelpers(win);
  console.log('  ... installed synthetic pointer helpers; pageCount=' + (await surface(win)).pageCount);

  mark('S1 single finger draws with current colour/width');
  await pickColor(win, '#dc2626');
  await setWidth(win, 5);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(1, 'touch', 300, 320, { width: 24, height: 24 });
    T.move(1, 'touch', 400, 335, { pressure: 0.4 });
    T.move(1, 'touch', 500, 330);
    T.move(1, 'touch', 600, 345);
    T.move(1, 'touch', 700, 325);
    T.move(1, 'touch', 800, 338);
    T.up(1, 'touch', 800, 338);
  });
  await frames(win);
  let ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动');
  assert.equal(ui.zoom, '195%');
  await save(win);
  let strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].color, '#dc2626');
  assert.equal(strokes[0].width, 5);
  assert.ok(!strokes[0].tool || strokes[0].tool === 'pen');
  assert.ok(strokes[0].points.length >= 5);
  assert.ok(strokes[0].points.every((p) => p[2] === 0.5), 'touch pressure is neutral');
  assert.ok(await sampleStrokePoint(win, strokes[0]) > 150);

  mark('S2 palm-sized contact is ignored');
  await pickColor(win, '#2563eb');
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(2, 'touch', 500, 500, { width: 75, height: 55 });
    T.move(2, 'touch', 530, 515);
    T.move(2, 'touch', 580, 500);
    T.up(2, 'touch', 580, 500);
  });
  await frames(win);
  assert.equal((await surface(win)).saveText, '无未保存改动');
  await save(win);
  assert.equal(sidecarStrokes(docPath).length, 1, 'palm added no stroke');

  mark('S3 highlighter is translucent, thick and stored with tool=highlighter');
  await win.locator('button[data-action="tool-highlighter"]').click();
  await pickColor(win, '#f59e0b');
  await setWidth(win, 12);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(3, 'touch', 300, 420);
    T.move(3, 'touch', 450, 425);
    T.move(3, 'touch', 600, 418);
    T.move(3, 'touch', 750, 428);
    T.move(3, 'touch', 900, 422);
    T.up(3, 'touch', 900, 422);
  });
  await frames(win);
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 2);
  let hl = strokes[1];
  assert.equal(hl.tool, 'highlighter');
  assert.equal(hl.color, '#f59e0b');
  assert.ok(near(hl.width, 26.4, 0.001), 'highlighter width = 2.2 x base: ' + hl.width);
  let hlAlpha = await sampleStrokePoint(win, hl);
  assert.ok(hlAlpha > 20 && hlAlpha < 170, 'highlighter is translucent, alpha=' + hlAlpha);

  mark('S4 laser shows a transient dot and leaves no annotation');
  await win.locator('button[data-action="tool-laser"]').click();
  await win.evaluate(() => { window.__waTest.down(10, 'pen', 900, 700, { pressure: 0.7 }); });
  await win.waitForTimeout(80);
  assert.equal(await countLaserDots(win), 1, 'laser dot visible while pressed');
  await win.evaluate(() => {
    const T = window.__waTest;
    T.move(10, 'pen', 950, 720, { pressure: 0.6 });
    T.move(10, 'pen', 1000, 700, { pressure: 0.5 });
  });
  await win.waitForTimeout(60);
  assert.equal(await countLaserDots(win), 1);
  await win.evaluate(() => { const T = window.__waTest; T.up(10, 'pen', 1000, 700); T.cancel(10, 'pen', 1000, 700); });
  await win.waitForTimeout(80);
  assert.equal(await countLaserDots(win), 0, 'laser dot disappears on release');
  assert.equal((await surface(win)).saveText, '无未保存改动');
  await save(win);
  assert.equal(sidecarStrokes(docPath).length, 2, 'laser left no stroke');

  mark('S5 pen pressure is recorded and pen draws while no touch does');
  await win.locator('button[data-action="tool-pen"]').click();
  await pickColor(win, '#7c3aed');
  await setWidth(win, 10);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(11, 'pen', 320, 600, { pressure: 0.2 });
    T.move(11, 'pen', 420, 580, { pressure: 0.3 });
    T.move(11, 'pen', 520, 610, { pressure: 0.55 });
    T.move(11, 'pen', 620, 590, { pressure: 0.8 });
    T.move(11, 'pen', 720, 615, { pressure: 1.0 });
    T.up(11, 'pen', 720, 615);
    T.cancel(11, 'pen', 720, 615);
  });
  await frames(win);
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 3);
  let penStroke = strokes[2];
  assert.equal(penStroke.color, '#7c3aed');
  assert.equal(penStroke.width, 10);
  const press = penStroke.points.map((p) => p[2]);
  assert.ok(Math.min(...press) < 0.4 && Math.max(...press) > 0.8, 'pressure values vary: ' + press.join(','));
  assert.ok(press[0] < press[press.length - 1], 'pressure trend preserved');

  mark('S6 finger-draw off and only-pen mode block fingers; pen still draws');
  const fingerButton = win.locator('button[data-action="finger-draw"]');
  const onlyPenButton = win.locator('button[data-action="only-pen"]');
  await fingerButton.click();
  assert.equal(await fingerButton.getAttribute('aria-pressed'), 'false');
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(20, 'touch', 400, 700);
    T.move(20, 'touch', 500, 720);
    T.move(20, 'touch', 600, 700);
    T.up(20, 'touch', 600, 700);
  });
  await frames(win);
  assert.equal((await surface(win)).saveText, '无未保存改动', 'finger-draw off blocks single-finger ink');
  await save(win);
  assert.equal(sidecarStrokes(docPath).length, 3);

  await onlyPenButton.click();
  assert.equal(await onlyPenButton.getAttribute('aria-pressed'), 'true');
  assert.equal(await fingerButton.getAttribute('aria-pressed'), 'false', 'only-pen turns finger-draw off');
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(21, 'touch', 400, 700);
    T.move(21, 'touch', 500, 720);
    T.up(21, 'touch', 500, 720);
  });
  await frames(win);
  assert.equal((await surface(win)).saveText, '无未保存改动', 'only-pen blocks finger ink');
  await pickColor(win, '#0d9488');
  await setWidth(win, 4);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(22, 'pen', 800, 600, { pressure: 0.5 });
    T.move(22, 'pen', 860, 620, { pressure: 0.6 });
    T.move(22, 'pen', 920, 610, { pressure: 0.55 });
    T.up(22, 'pen', 920, 610);
    T.cancel(22, 'pen', 920, 610);
  });
  await frames(win);
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 4, 'pen still draws in only-pen mode');
  assert.equal(strokes[3].color, '#0d9488');
  await onlyPenButton.click();
  assert.equal(await onlyPenButton.getAttribute('aria-pressed'), 'false');
  await fingerButton.click();
  assert.equal(await fingerButton.getAttribute('aria-pressed'), 'true');
  assert.equal(await onlyPenButton.getAttribute('aria-pressed'), 'false');

  mark('S6b hovering pen blocks touch ink; pen itself draws');
  await pickColor(win, '#111827');
  await setWidth(win, 4);
  await win.evaluate(() => { window.__waTest.move(90, 'pen', 500, 500, { hover: true, buttons: 0, pressure: 0 }); });
  await win.waitForTimeout(80);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(70, 'touch', 300, 360);
    T.move(70, 'touch', 450, 380);
    T.move(70, 'touch', 600, 365);
    T.up(70, 'touch', 600, 365);
  });
  await frames(win);
  assert.equal((await surface(win)).saveText, '无未保存改动', 'no touch ink while pen is hovering');
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(90, 'pen', 320, 700, { pressure: 0.35 });
    T.move(90, 'pen', 430, 720, { pressure: 0.5 });
    T.move(90, 'pen', 540, 705, { pressure: 0.7 });
    T.move(90, 'pen', 650, 725, { pressure: 0.9 });
    T.up(90, 'pen', 650, 725);
    T.cancel(90, 'pen', 650, 725);
  });
  await frames(win);
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 5, 'pen stroke added during hover');
  assert.equal(strokes[4].color, '#111827');
  assert.equal(strokes[4].width, 4);

  mark('S7 nearly-simultaneous two-finger gesture cancels first wet stroke, pans and zooms');
  // Give the viewport scroll headroom so an outward pinch around a lower-page
  // anchor can actually move the scroll position instead of clamping at zero.
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 300; });
  await win.waitForTimeout(320);
  const beforeGesture = await surface(win);
  assert.equal(Math.round(beforeGesture.scrollTop), 300);
  await pickColor(win, '#ea580c');
  await setWidth(win, 4);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(30, 'touch', 600, 500, { width: 22, height: 22 });
    T.move(30, 'touch', 700, 520);
    T.move(30, 'touch', 800, 500);
    T.down(31, 'touch', 1000, 500, { width: 22, height: 22 });
    T.move(30, 'touch', 850, 520);
    T.move(31, 'touch', 975, 520);
  });
  await frames(win, 5);
  await win.waitForTimeout(220);
  // While a gesture is active the UI status bar is deliberately not refreshed.
  // Check the live page geometry instead; after release the status must catch up.
  const duringGeometry = await win.evaluate(() => ({
    pageWidth: document.querySelector('.page-shell[data-page-index="0"]').getBoundingClientRect().width,
    scrollTop: Math.round(document.querySelector('#viewport').scrollTop),
  }));
  assert.ok(duringGeometry.pageWidth > 850 && duringGeometry.pageWidth < 1150, 'pinch distance shrinks the page live: ' + duringGeometry.pageWidth + ' vs ' + beforeGesture.zoom);
  assert.notEqual(duringGeometry.scrollTop, beforeGesture.scrollTop, 'pinch around a point moves the anchored scroll position: ' + beforeGesture.scrollTop + ' -> ' + duringGeometry.scrollTop);
  await win.evaluate(() => { const T = window.__waTest; T.up(30, 'touch', 850, 520); T.up(31, 'touch', 975, 520); });
  await frames(win, 4);
  await win.waitForTimeout(260);
  ui = await surface(win);
  assert.equal(ui.zoom, '122%', 'after release the status reflects the pinch zoom');
  assert.notEqual(ui.scrollTop, beforeGesture.scrollTop, 'anchored view moved with the pinch');
  assert.equal(ui.saveText, '无未保存改动', 'gesture leaves no committed stroke and no dirty state');
  assert.equal(sidecarStrokes(docPath).length, 5, 'file still has five strokes after gesture');
  assert.equal(await win.locator('canvas.ink-live').evaluateAll((els) => els.length) > 0, true);

  mark('S7a pure two-finger pan with unchanged distance pans the anchored view and adds no ink');
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 300; });
  await win.waitForTimeout(300);
  const beforePan = await surface(win);
  assert.equal(beforePan.scrollTop, 300);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(33, 'touch', 600, 570, { width: 22, height: 22 });
    T.down(34, 'touch', 800, 570, { width: 22, height: 22 });
  });
  await frames(win, 2);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.move(33, 'touch', 600, 500);
    T.move(34, 'touch', 800, 500);
  });
  await frames(win, 4);
  await win.waitForTimeout(160);
  await win.evaluate(() => { const T = window.__waTest; T.up(33, 'touch', 600, 500); T.up(34, 'touch', 800, 500); });
  await frames(win, 3);
  await win.waitForTimeout(180);
  const afterPan = await surface(win);
  assert.equal(afterPan.zoom, beforePan.zoom, 'unchanged finger distance keeps zoom unchanged');
  assert.ok(afterPan.scrollTop > beforePan.scrollTop + 25, 'moving both fingers up scrolls the viewport down: ' + beforePan.scrollTop + ' -> ' + afterPan.scrollTop);
  assert.equal(afterPan.saveText, '无未保存改动');
  assert.equal(sidecarStrokes(docPath).length, 5, 'pure pan adds no ink');
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 0; });
  await win.waitForTimeout(300);

  mark('S7b after all fingers lift a single finger draws again');
  const zoomAfterGesture = (await surface(win)).zoom;
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(32, 'touch', 450, 520, { width: 22, height: 22 });
    T.move(32, 'touch', 550, 560);
    T.move(32, 'touch', 700, 530);
    T.move(32, 'touch', 850, 560);
    T.up(32, 'touch', 850, 560);
  });
  await frames(win);
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 6, 'single finger draws normally after gesture');
  assert.equal(strokes[5].color, '#ea580c');
  assert.equal(strokes[5].width, 4);
  assert.equal((await surface(win)).zoom, zoomAfterGesture);

  mark('S8 two independent finger writers draw concurrently, each with its own captured colour/width');
  await pickColor(win, '#dc2626');
  await setWidth(win, 6);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(40, 'touch', 340, 400, { width: 20, height: 20 });
    T.move(40, 'touch', 480, 420);
    T.move(40, 'touch', 620, 430);
  });
  await frames(win, 2);
  await win.waitForTimeout(430);
  await pickColor(win, '#2563eb');
  await setWidth(win, 8);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(41, 'touch', 340, 680, { width: 20, height: 20 });
    T.move(41, 'touch', 480, 700);
    T.move(41, 'touch', 620, 710);
    T.move(40, 'touch', 800, 450);
    T.move(41, 'touch', 800, 730);
    T.move(40, 'touch', 1000, 470);
    T.move(41, 'touch', 1000, 750);
    T.up(40, 'touch', 1000, 470);
    T.up(41, 'touch', 1000, 750);
  });
  await frames(win);
  await win.waitForTimeout(200);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动', 'both concurrent writers mutated the store');
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 8, 'both finger strokes committed without loss');
  let a = strokes[6];
  let b = strokes[7];
  assert.equal(a.color, '#dc2626');
  assert.equal(b.color, '#2563eb');
  assert.equal(a.width, 6);
  assert.equal(b.width, 8);
  assert.ok(a.points.length >= 5 && b.points.length >= 5);
  assert.ok(Math.max(...a.points.map((p) => p[1])) - Math.min(...a.points.map((p) => p[1])) > 25, 'first writer kept its own multi-point stream');
  assert.ok(Math.max(...b.points.map((p) => p[1])) - Math.min(...b.points.map((p) => p[1])) > 25, 'second writer kept its own multi-point stream');
  const c1 = a.points[Math.floor(a.points.length / 2)];
  const c2 = b.points[Math.floor(b.points.length / 2)];
  assert.ok(c1[1] < c2[1] - 100, 'strokes remain separate lines in logical page coordinates');

  mark('S9 two concurrent pen pointers keep independent live strokes and captured styles');
  await pickColor(win, '#7c3aed');
  await setWidth(win, 5);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(50, 'pen', 380, 520, { pressure: 0.5 });
    T.move(50, 'pen', 500, 540, { pressure: 0.6 });
    T.move(50, 'pen', 650, 530, { pressure: 0.7 });
  });
  await frames(win, 2);
  await win.waitForTimeout(130);
  await pickColor(win, '#16a34a');
  await setWidth(win, 3);
  await win.evaluate(() => {
    const T = window.__waTest;
    T.down(51, 'pen', 380, 830, { pressure: 0.4 });
    T.move(51, 'pen', 500, 850, { pressure: 0.5 });
    T.move(51, 'pen', 650, 835, { pressure: 0.6 });
    T.move(50, 'pen', 800, 550, { pressure: 0.8 });
    T.move(51, 'pen', 800, 850, { pressure: 0.7 });
    T.up(50, 'pen', 800, 550);
    T.up(51, 'pen', 800, 850);
    T.cancel(50, 'pen', 800, 550);
    T.cancel(51, 'pen', 800, 850);
  });
  await frames(win);
  await win.waitForTimeout(180);
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 10, 'both concurrent pen strokes committed');
  const p1 = strokes[8];
  const p2 = strokes[9];
  assert.equal(p1.color, '#7c3aed'); assert.equal(p1.width, 5);
  assert.equal(p2.color, '#16a34a'); assert.equal(p2.width, 3);
  assert.ok(p1.points.length >= 4 && p2.points.length >= 4);
  assert.ok(p1.points.some((p) => p[2] > 0.75));
  const mid1 = p1.points[Math.floor(p1.points.length / 2)];
  const mid2 = p2.points[Math.floor(p2.points.length / 2)];
  assert.ok(mid1[1] < mid2[1] - 100, 'purple pen stroke is the upper line in logical page coordinates');

  mark('S10 eraser removes a whole historical stroke and undo/redo history keeps working');
  await win.locator('button[data-action="tool-eraser"]').click();
  const eraseStroke = p2;
  const erasePoints = eraseStroke.points.map((p) => [p[0], p[1]]);
  const clientPoints = [];
  for (const point of erasePoints) clientPoints.push(await logicalToClient(win, point));
  assert.ok(clientPoints.every((p) => p.y > 300 && p.y < 940), 'target stroke points are in the visible viewport');
  await drawMouse(win, clientPoints.map((p) => [Math.round(p.x), Math.round(p.y)]));
  await frames(win, 2);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动', 'eraser mutation is dirty');
  await save(win);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 9, 'exactly one stroke erased');
  assert.ok(!strokes.some((s) => s.color === '#16a34a'), 'green stroke removed');
  assert.ok(strokes.some((s) => s.color === '#7c3aed' && s.width === 5), 'neighbouring purple stroke untouched');
  await win.locator('button[data-action="undo"]').click();
  await frames(win, 2);
  assert.equal((await surface(win)).saveText, '未保存改动');
  assert.ok(await sampleStrokePoint(win, eraseStroke) > 20, 'undo brings the erased stroke back on canvas');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-touch-final.png') });
  await win.locator('button[data-action="redo"]').click();
  await frames(win, 2);
  assert.equal(await sampleStrokePoint(win, eraseStroke), 0, 'redo erases it again');
  assert.equal((await surface(win)).saveText, '无未保存改动', 'redo returns to saved erased state');

  mark('final settings, doc integrity, logs and clean close');
  const settings = JSON.parse(fs.readFileSync(path.join(work.dataDir, 'settings.json'), 'utf8'));
  assert.equal(settings.onlyPen, false);
  assert.equal(settings.fingerDraw, true);
  assert.equal(sidecarStrokes(docPath).length, 9);
  assert.equal(sha256(docPath), originalHash, 'docx bytes untouched');
  const summary = sidecarStrokes(docPath).map((s) => s.tool + ':' + s.color + '@' + s.width + 'x' + s.points.length);
  console.log('  strokes=' + JSON.stringify(summary));
  await closeWindowAndWait(app, win);
  ctx = null;
  assert.ok(!logs.some((l) => l.startsWith('[pageerror]')), 'no pageerror: ' + logs.join(' | '));
  console.log('E2E TOUCH PASS — finger draw, palm ignore, highlighter, laser, pressure pen, finger-draw/only-pen gates, pen hover priority, two-finger pan+zoom cancelling wet ink, concurrent finger strokes, concurrent pen strokes, whole-stroke eraser undo/redo. workdir=' + work.dir);
} catch (error) {
  console.error('E2E TOUCH FAILED at phase: ' + phase);
  console.error(error?.stack || error);
  if (ctx) {
    try { await ctx.win.screenshot({ path: path.join(RESULTS, 'e2e-touch-failure.png') }); } catch {}
    try { console.error('SURFACE', JSON.stringify(await surface(ctx.win))); } catch {}
    try { console.error('TOUCHES', JSON.stringify(await ctx.win.evaluate(() => ({ lasers: document.querySelectorAll('.laser-dot').length, modal: document.querySelector('#modalRoot')?.innerText })))); } catch {}
    try { console.error('SIDECAR', JSON.stringify(sidecarStrokes(docPath).map((s) => ({ color: s.color, width: s.width, tool: s.tool, n: s.points.length })))); } catch {}
    console.error('LOGS', ctx.logs.join('\n'));
    await ctx.app.close().catch(() => {});
  }
  process.exitCode = 1;
}
