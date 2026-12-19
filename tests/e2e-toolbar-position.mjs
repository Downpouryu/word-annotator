import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RESULTS, makeWorkdir, sha256, launch, openDoc, save, sidecarStrokes, pickColor, setWidth, drawMouse,
  sampleStrokePoint, closeWindowAndWait, waitModal, clickModal, surface,
} from './e2e-helpers.mjs';

const work = makeWorkdir('wa-toolbarpos-');
let ctx = null;
let phase = 'start';
function mark(name) { phase = name; console.log('  ... ' + name); }

async function waitForSettings(dataDir, expected) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).toolbarPosition === expected) return;
    } catch { /* settings are written asynchronously after the click */ }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('settings.json did not persist toolbarPosition=' + expected);
}

async function layout(win) {
  return await win.evaluate(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const q = (selector) => document.querySelector(selector);
    const app = q('#app');
    const toolbar = q('#toolbar');
    const button = q('#toolbar button[data-action="toolbar-position"]');
    const tr = toolbar.getBoundingClientRect();
    const items = Array.from(toolbar.querySelectorAll('button')).map((el, index) => {
      const r = el.getBoundingClientRect();
      return {
        index, key: el.dataset.action || ('swatch:' + el.dataset.color) || ('button:' + index),
        x: r.left - tr.left, y: r.top - tr.top, width: r.width, height: r.height,
      };
    }).filter((item) => item.width > 0 && item.height > 0);
    return {
      innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      position: app.dataset.toolbarPosition,
      toolbarParent: toolbar.parentElement?.id || '',
      toolbarPrevious: toolbar.previousElementSibling?.id || '',
      toolbarInsideHeader: q('#appHeader').contains(toolbar),
      toolbarInsideViewport: q('#viewport').contains(toolbar),
      titlebarDisplay: getComputedStyle(q('#titlebar')).display,
      titlebar: rect(q('#titlebar')), header: rect(q('#appHeader')), toolbar: rect(toolbar), viewport: rect(q('#viewport')), statusbar: rect(q('#statusbar')),
      label: button?.innerText.trim() || '', title: button?.title || '', ariaLabel: button?.getAttribute('aria-label') || '',
      buttonIcon: button?.querySelector('svg') !== null,
      buttonRect: button ? rect(button) : null,
      toolbarWidth: tr.width, toolbarHeight: tr.height, items,
      scrollHeight: toolbar.scrollHeight, clientHeight: toolbar.clientHeight, scrollWidth: toolbar.scrollWidth, clientWidth: toolbar.clientWidth,
    };
  });
}

function assertTop(state, label) {
  assert.equal(state.position, 'top', label + ': app data-toolbar-position');
  assert.equal(state.toolbarParent, 'appHeader', label + ': top toolbar stays in header');
  assert.equal(state.toolbarInsideHeader, true);
  assert.equal(state.toolbarInsideViewport, false);
  assert.ok(state.titlebar.bottom <= state.toolbar.top + 0.6, label + ': titlebar above toolbar');
  assert.ok(state.toolbar.bottom <= state.viewport.top + 0.8, label + ': toolbar above document viewport');
  assert.ok(state.viewport.bottom <= state.statusbar.top + 0.8, label + ': original viewport above statusbar');
  assert.ok(Math.abs(state.statusbar.bottom - state.innerHeight) <= 1.1, label + ': top layout reaches window bottom');
  assert.match(state.label, /工具栏置底/);
  assert.equal(state.ariaLabel, state.label);
  assert.match(state.title, /移动到窗口底部/);
  assert.equal(state.buttonIcon, true, label + ': position button has an icon');
  assert.ok(state.buttonRect.width >= 56 && state.buttonRect.height >= 56, label + ': position button touch target >=56x56');
}

function assertBottom(state, label) {
  assert.equal(state.position, 'bottom', label + ': app data-toolbar-position');
  assert.equal(state.toolbarParent, 'app', label + ': bottom toolbar is a shell child outside header');
  assert.equal(state.toolbarPrevious, 'statusbar', label + ': statusbar immediately precedes toolbar');
  assert.equal(state.toolbarInsideHeader, false);
  assert.equal(state.toolbarInsideViewport, false, label + ': document scroller does not contain toolbar');
  assert.ok(state.header.bottom <= state.viewport.top + 0.8, label + ': top header above viewport');
  assert.ok(state.viewport.bottom <= state.statusbar.top + 0.8, label + ': viewport above statusbar');
  assert.ok(state.statusbar.bottom <= state.toolbar.top + 0.8, label + ': statusbar above toolbar');
  assert.ok(state.toolbar.bottom <= state.innerHeight - 15.95, label + ': at least 16px bottom safe inset, gap=' + (state.innerHeight - state.toolbar.bottom));
  assert.ok(state.toolbar.bottom >= state.innerHeight - 17, label + ': inset is the reserved 16px strip');
  assert.match(state.label, /工具栏置顶/);
  assert.equal(state.ariaLabel, state.label);
  assert.match(state.title, /移回窗口顶部/);
  assert.equal(state.buttonIcon, true, label + ': position button keeps an icon');
  assert.ok(state.buttonRect.width >= 56 && state.buttonRect.height >= 56, label + ': bottom position button touch target >=56x56');
  // scrollHeight includes the 1px inset highlight rounding on the bottom bar.
  assert.ok(state.scrollWidth <= state.clientWidth + 1 && state.scrollHeight <= state.clientHeight + 2, label + ': toolbar content fits without clipping: ' + JSON.stringify({ sw: state.scrollWidth, cw: state.clientWidth, sh: state.scrollHeight, ch: state.clientHeight }));
}

async function drawingPoint(win) {
  return await win.evaluate(() => {
    const vp = document.querySelector('#viewport').getBoundingClientRect();
    const canvas = document.querySelector('canvas.ink-live[data-page-index="0"]').getBoundingClientRect();
    return { x: Math.max(vp.left, canvas.left) + 300, y: Math.max(vp.top, canvas.top) + 160 };
  });
}

async function drawCurve(win, shiftX = 0, shiftY = 0) {
  const origin = await drawingPoint(win);
  const p = { x: origin.x + shiftX, y: origin.y + shiftY };
  await drawMouse(win, [[p.x, p.y], [p.x + 35, p.y + 17], [p.x + 70, p.y + 24], [p.x + 105, p.y + 10], [p.x + 150, p.y - 12], [p.x + 195, p.y + 3]]);
  await win.waitForTimeout(130);
}

async function checkTargets(win, label) {
  const result = await win.evaluate(() => {
    const toolbar = document.querySelector('#toolbar');
    const els = Array.from(toolbar.querySelectorAll('button, .custom-color')).filter((el) => el.getClientRects().length > 0);
    return {
      count: toolbar.querySelectorAll('button').length,
      tooSmall: els.map((el) => { const r = el.getBoundingClientRect(); return { name: el.dataset.action || el.dataset.color || el.id || el.className, width: r.width, height: r.height }; }).filter((r) => r.width < 55.95 || r.height < 55.95),
      blocked: Array.from(toolbar.querySelectorAll('button')).filter((el) => el.getClientRects().length > 0).map((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return { name: el.dataset.action || el.dataset.color, hit: Boolean(hit && hit.closest('#toolbar')) };
      }).filter((r) => !r.hit),
    };
  });
  assert.equal(result.tooSmall.length, 0, label + ': every toolbar button is at least56x56: ' + JSON.stringify(result.tooSmall));
  assert.equal(result.blocked.length, 0, label + ': every toolbar button center is hit-testable: ' + JSON.stringify(result.blocked));
  assert.ok(result.count >= 27, label + ': 26 original toolbar buttons + position switch (recent-colour slots may add one more): ' + result.count);
}

try {
  const originalHash = sha256(work.docPath);
  ctx = await launch(work.dataDir);
  let { app, win, logs } = ctx;
  mark('default top layout and original button order, with all touch targets >=56x56');
  const topInitial = await layout(win);
  assertTop(topInitial, 'initial');
  await checkTargets(win, 'top');
  assert.equal(topInitial.label, '工具栏置底');
  await openDoc(app, win, work.docPath);
  await pickColor(win, '#dc2626'); await setWidth(win, 6); await win.locator('button[data-action="tool-pen"]').click();
  await drawCurve(win);
  await save(win);
  let strokes = sidecarStrokes(work.docPath);
  assert.equal(strokes.length, 1);
  const s1 = strokes[0];
  assert.ok(await sampleStrokePoint(win, s1) > 20, 'top stroke visible before moving toolbar');
  const topLayout = await layout(win);
  assertTop(topLayout, 'with document');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-top.png') });

  mark('one real click moves the same toolbar node below statusbar; labels/icons/order/wrap stay consistent');
  await win.evaluate(() => { window.__waToolbarNode = document.querySelector('#toolbar'); window.__waPositionButton = document.querySelector('button[data-action="toolbar-position"]'); });
  await win.locator('button[data-action="toolbar-position"]').click();
  await win.waitForFunction(() => document.querySelector('#app').dataset.toolbarPosition === 'bottom');
  await waitForSettings(work.dataDir, 'bottom');
  const bottomLayout = await layout(win);
  console.log('  BOTTOM_LAYOUT', JSON.stringify({ header: bottomLayout.header, toolbar: bottomLayout.toolbar, viewport: bottomLayout.viewport, statusbar: bottomLayout.statusbar, innerHeight: bottomLayout.innerHeight, gap: bottomLayout.innerHeight - bottomLayout.toolbar.bottom, label: bottomLayout.label }));
  assertBottom(bottomLayout, 'after first click');
  assert.equal(await win.evaluate(() => window.__waToolbarNode === document.querySelector('#toolbar') && window.__waPositionButton === document.querySelector('button[data-action="toolbar-position"]')), true, 'the same toolbar element and button node moved together');
  assert.equal(bottomLayout.toolbarHeight, topLayout.toolbarHeight, 'toolbar height/wrapping unchanged after moving');
  assert.equal(bottomLayout.toolbarWidth, topLayout.toolbarWidth, 'toolbar width unchanged after moving');
  assert.deepEqual(bottomLayout.items.map((item) => item.key), topLayout.items.map((item) => item.key), 'all toolbar buttons retain identical DOM order');
  assert.equal(bottomLayout.items.length, topLayout.items.length);
  for (let i = 0; i < topLayout.items.length; i++) {
    const a = topLayout.items[i], b = bottomLayout.items[i];
    assert.ok(Math.abs(a.x - b.x) < 0.02 && Math.abs(a.y - b.y) < 0.02 && Math.abs(a.width - b.width) < 0.02 && Math.abs(a.height - b.height) < 0.02, 'toolbar item ' + a.key + ' keeps identical position/size: ' + JSON.stringify([a, b]));
  }
  await checkTargets(win, 'bottom');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-bottom.png') });

  mark('switching preserves committed pixels, sidecar, clean state; bottom pen draws and saves');
  assert.ok(await sampleStrokePoint(win, s1) > 20, 'existing annotation still rendered after moving toolbar');
  assert.equal(sidecarStrokes(work.docPath).length, 1);
  assert.equal((await surface(win)).saveText, '无未保存改动');
  await pickColor(win, '#2563eb'); await setWidth(win, 6); await win.locator('button[data-action="tool-pen"]').click();
  // Draw below the red top-layout stroke so undo/clear pixel samples do not overlap it.
  await drawCurve(win, 35, 155);
  let ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动'); assert.equal(ui.disabled.undo, false);
  await save(win);
  strokes = sidecarStrokes(work.docPath);
  assert.equal(strokes.length, 2, 'bottom stroke saved alongside the top stroke');
  const s2 = strokes[1];
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'both annotations visible after bottom save');

  mark('bottom undo/redo and zoom in/out keep saved ink aligned');
  await win.locator('button[data-action="undo"]').click(); await win.waitForTimeout(180);
  assert.equal(await sampleStrokePoint(win, s2), 0, 'undo removes only the bottom stroke');
  assert.ok(await sampleStrokePoint(win, s1) > 20, 'undo keeps the top stroke');
  assert.equal((await surface(win)).saveText, '未保存改动');
  await win.locator('button[data-action="redo"]').click(); await win.waitForTimeout(180);
  assert.ok(await sampleStrokePoint(win, s2) > 20, 'redo restores the bottom stroke');
  assert.equal((await surface(win)).saveText, '无未保存改动');
  const zoomBefore = (await surface(win)).zoom;
  await win.locator('button[data-action="zoom-out"]').click();
  await win.waitForFunction((old) => document.querySelector('#zoomValue')?.textContent !== old, zoomBefore, { timeout: 5000 });
  await win.waitForTimeout(350);
  assert.equal((await surface(win)).zoom, '185%');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'ink stays aligned at185% with bottom toolbar');
  assertBottom(await layout(win), 'bottom after zoom-out');
  await win.locator('button[data-action="zoom-in"]').click();
  await win.waitForFunction((old) => document.querySelector('#zoomValue')?.textContent === old, zoomBefore, { timeout: 5000 });
  await win.waitForTimeout(350);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'ink stays aligned after zoom back');
  assertBottom(await layout(win), 'bottom after zoom-in');

  mark('bottom wheel scroll moves only the document viewport; bars stay fixed and clickable');
  const beforeScroll = await layout(win);
  const scrollBeforeWheel = (await surface(win)).scrollTop;
  await win.mouse.move(800, Math.round(beforeScroll.viewport.top + 260));
  await win.mouse.wheel(0, 420);
  await win.waitForTimeout(280);
  const afterScroll = await surface(win);
  assert.ok(afterScroll.scrollTop > scrollBeforeWheel + 180, 'document scrolled inside viewport: ' + scrollBeforeWheel + ' -> ' + afterScroll.scrollTop);
  assert.equal(afterScroll.zoom, zoomBefore, 'scrolling does not change zoom');
  const afterScrollLayout = await layout(win);
  for (const key of ['toolbar', 'statusbar', 'viewport', 'header']) {
    assert.ok(Math.abs(afterScrollLayout[key].top - beforeScroll[key].top) < 0.02 && Math.abs(afterScrollLayout[key].bottom - beforeScroll[key].bottom) < 0.02, key + ' does not move when document scrolls');
  }
  assertBottom(afterScrollLayout, 'scrolled bottom');
  await checkTargets(win, 'bottom scrolled');
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 0; });
  await win.waitForTimeout(160);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'annotations aligned again at top scroll');

  mark('bottom mode switch works; clear dialog stays centered above bars; cancel/confirm/undo behave');
  await win.locator('button[data-action="mode-browse"]').click(); await win.waitForTimeout(80);
  assert.equal(await win.locator('button[data-action="mode-browse"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await win.evaluate(() => document.body.dataset.cursor), 'browse');
  await win.locator('button[data-action="mode-draw"]').click(); await win.waitForTimeout(80);
  assert.equal(await win.locator('button[data-action="mode-draw"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await win.evaluate(() => document.body.dataset.cursor), 'pen');
  await win.locator('button[data-action="clear"]').click();
  await waitModal(win);
  const modal = await win.evaluate(() => { const r = document.querySelector('#modalRoot .modal-card').getBoundingClientRect(); return { cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2, innerW: window.innerWidth, innerH: window.innerHeight, toolbarTop: document.querySelector('#toolbar').getBoundingClientRect().top }; });
  assert.ok(Math.abs(modal.cx - modal.innerW / 2) <= 1 && Math.abs(modal.cy - modal.innerH / 2) <= 1, 'modal stays centered over the whole window: ' + JSON.stringify(modal));
  await clickModal(win, 'cancel'); await win.waitForTimeout(100);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'cancel clear keeps ink');
  await win.locator('button[data-action="clear"]').click(); await waitModal(win); await clickModal(win, 'confirm'); await win.waitForTimeout(180);
  assert.equal(await sampleStrokePoint(win, s1), 0); assert.equal(await sampleStrokePoint(win, s2), 0);
  assert.equal((await surface(win)).saveText, '未保存改动');
  await win.locator('button[data-action="undo"]').click(); await win.waitForTimeout(200);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'undo restores cleared ink in bottom mode');
  assert.equal((await surface(win)).saveText, '无未保存改动', 'undo clear returns to saved state');

  mark('fullscreen is independent: bottom persists, both positions can be toggled while fullscreen, exit returns bottom');
  await win.locator('button[data-action="fullscreen"]').click();
  await win.waitForFunction(() => document.documentElement.dataset.fullscreen === 'true', undefined, { timeout: 8000 });
  await win.waitForTimeout(650);
  let fullLayout = await layout(win);
  console.log('  FULLSCREEN_BOTTOM', JSON.stringify({ inner: [fullLayout.innerWidth, fullLayout.innerHeight], gap: fullLayout.innerHeight - fullLayout.toolbar.bottom, titlebarDisplay: fullLayout.titlebarDisplay }));
  assert.equal(fullLayout.titlebarDisplay, 'none');
  assert.ok(fullLayout.innerWidth >= 1800 && fullLayout.innerHeight >= 1000, 'entered real fullscreen');
  assertBottom(fullLayout, 'bottom in fullscreen');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'annotations remain in fullscreen bottom mode');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-bottom-fullscreen.png') });
  await win.locator('button[data-action="toolbar-position"]').click();
  await win.waitForFunction(() => document.getElementById('app').dataset.toolbarPosition === 'top');
  await win.waitForTimeout(250);
  fullLayout = await layout(win);
  assertTop(fullLayout, 'top toggled during fullscreen');
  assert.equal(fullLayout.titlebarDisplay, 'none');
  assert.equal(await win.evaluate(() => document.documentElement.dataset.fullscreen), 'true', 'position toggle does not exit fullscreen');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-top-fullscreen.png') });
  await win.locator('button[data-action="toolbar-position"]').click();
  await win.waitForFunction(() => document.getElementById('app').dataset.toolbarPosition === 'bottom');
  await win.waitForTimeout(250);
  fullLayout = await layout(win);
  assertBottom(fullLayout, 'bottom restored during fullscreen');
  assert.equal(await win.evaluate(() => document.documentElement.dataset.fullscreen), 'true');
  await win.locator('button[data-action="fullscreen"]').click();
  await win.waitForFunction(() => document.documentElement.dataset.fullscreen === 'false', undefined, { timeout: 8000 });
  await win.waitForTimeout(650);
  const restored = await layout(win);
  assertBottom(restored, 'bottom after leaving fullscreen');
  assert.equal(restored.titlebarDisplay, 'flex');
  assert.ok(restored.innerWidth === 1600 && restored.innerHeight === 1000, 'restored window size');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'annotations still visible after fullscreen roundtrip');
  assert.equal(sha256(work.docPath), originalHash, 'original docx remains untouched');
  assert.equal(sidecarStrokes(work.docPath).length, 2, 'sidecar remains the saved two-stroke version after non-save operations');
  await closeWindowAndWait(app, win); ctx = null;
  assert.ok(!logs.some((entry) => entry.startsWith('[pageerror]')), logs.join(' | '));

  mark('restart restores bottom, sidecar annotations and label; then top choice also survives another restart');
  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  await win.waitForFunction(() => document.getElementById('app').dataset.toolbarPosition === 'bottom', undefined, { timeout: 5000 });
  await win.waitForTimeout(300);
  let relaunched = await layout(win);
  assertBottom(relaunched, 'restored after restart');
  assert.equal(relaunched.label, '工具栏置顶');
  await openDoc(app, win, work.docPath);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'restart restores both annotations in bottom layout');
  await win.locator('button[data-action="toolbar-position"]').click();
  await win.waitForFunction(() => document.getElementById('app').dataset.toolbarPosition === 'top');
  await waitForSettings(work.dataDir, 'top');
  await win.waitForTimeout(200);
  assertTop(await layout(win), 'toggled back to top after restart');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'annotations intact after restoring top');
  await closeWindowAndWait(app, win); ctx = null;
  assert.ok(!logs.some((entry) => entry.startsWith('[pageerror]')), logs.join(' | '));

  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  await win.waitForTimeout(350);
  const finalTop = await layout(win);
  assertTop(finalTop, 'top persisted after second restart');
  assert.equal(finalTop.label, '工具栏置底');
  await closeWindowAndWait(app, win); ctx = null;
  assert.ok(!logs.some((entry) => entry.startsWith('[pageerror]')), logs.join(' | '));
  console.log('E2E TOOLBAR POSITION PASS — default top, live bottom switch with same node/order/wrap, >=16px inset, >=56px targets, bottom draw/save/undo/redo/zoom/scroll/clear/mode/fullscreen, centered modal, restart persistence both ways. workdir=' + work.dir);
} catch (error) {
  console.error('E2E TOOLBAR POSITION FAILED at ' + phase, error);
  if (ctx) {
    try { await ctx.win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-position-failure.png') }); } catch { /* ignore */ }
    console.error(ctx.logs.join(' | '));
    await ctx.app.close().catch(() => {});
  }
  process.exitCode = 1;
}
