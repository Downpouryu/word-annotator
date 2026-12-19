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

async function collapsedState(win) {
  return await win.evaluate(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const toolbar = document.querySelector('#toolbar');
    const app = document.querySelector('#app');
    const viewport = document.querySelector('#viewport');
    const statusbar = document.querySelector('#statusbar');
    const buttons = Array.from(toolbar.querySelectorAll('button'));
    const visible = buttons.filter((el) => el.getClientRects().length > 0);
    const expand = toolbar.querySelector('button[data-action="toolbar-expand"]');
    const er = expand.getBoundingClientRect();
    const hit = document.elementFromPoint((er.left + er.right) / 2, (er.top + er.bottom) / 2);
    return {
      innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      collapsed: toolbar.classList.contains('toolbar-collapsed'), dataset: toolbar.dataset.collapsed,
      position: app.dataset.toolbarPosition, toolbarParent: toolbar.parentElement?.id || '', toolbarPrevious: toolbar.previousElementSibling?.id || '',
      toolbar: rect(toolbar), header: rect(document.querySelector('#appHeader')), viewport: rect(viewport), statusbar: rect(statusbar), titlebar: rect(document.querySelector('#titlebar')),
      titlebarDisplay: getComputedStyle(document.querySelector('#titlebar')).display,
      totalButtons: buttons.length,
      visibleButtons: visible.map((el) => ({ action: el.dataset.action, label: el.innerText.trim(), icon: Boolean(el.querySelector('svg')), ariaExpanded: el.getAttribute('aria-expanded'), title: el.title, rect: rect(el) })),
      visibleCustom: Array.from(toolbar.querySelectorAll('.custom-color')).filter((el) => el.getClientRects().length > 0).length,
      visibleGroups: Array.from(toolbar.querySelectorAll('.tb-group')).filter((el) => el.getClientRects().length > 0).length,
      expandCenterAction: hit?.closest('button')?.dataset.action || '',
      statusVisible: statusbar.getClientRects().length > 0 && getComputedStyle(statusbar).display !== 'none' && rect(statusbar).height > 30,
      statusFile: document.querySelector('#statusFilename')?.textContent || '', statusPage: document.querySelector('#statusPage')?.textContent || '', statusZoom: document.querySelector('#statusZoom')?.textContent || '',
      htmlOverflow: getComputedStyle(document.documentElement).overflow, bodyOverflow: getComputedStyle(document.body).overflow, appOverflow: getComputedStyle(app).overflow, viewportOverflowY: getComputedStyle(viewport).overflowY,
      docHeights: [document.documentElement.scrollHeight, document.documentElement.clientHeight], appHeights: [app.scrollHeight, app.clientHeight], viewportScrollable: viewport.scrollHeight >= viewport.clientHeight,
    };
  });
}

function assertCollapsed(state, position, label, withDoc = true) {
  assert.equal(state.collapsed, true, label + ': toolbar has collapsed class');
  assert.equal(state.dataset, 'true');
  assert.equal(state.position, position);
  assert.equal(state.visibleButtons.length, 1, label + ': only one toolbar button remains visible: ' + JSON.stringify(state.visibleButtons));
  const expand = state.visibleButtons[0];
  assert.equal(expand.action, 'toolbar-expand');
  assert.equal(expand.label, '展开');
  assert.equal(expand.icon, true, label + ': expand has an icon');
  assert.equal(expand.ariaExpanded, 'false', label + ': the visible 展开 button advertises collapsed content');
  assert.ok(expand.rect.width >= 56 && expand.rect.height >= 56, label + ': expand touch target >=56x56, got ' + JSON.stringify(expand.rect));
  assert.equal(state.expandCenterAction, 'toolbar-expand', label + ': expand center is the hit-test target');
  assert.equal(state.visibleCustom, 0, label + ': custom colour input hidden');
  assert.equal(state.visibleGroups, 0, label + ': all full-toolbar groups hidden');
  assert.ok(state.toolbar.height <= 40.01 && state.toolbar.height >= 39.99, label + ': handle strip height is 40px, got ' + state.toolbar.height);
  assert.equal(state.statusVisible, true, label + ': statusbar remains visible');
  if (withDoc) {
    assert.ok(state.statusFile && state.statusFile !== '未打开文档', label + ': filename stays shown: ' + state.statusFile);
    assert.match(state.statusPage, /^第 \d+ \/ \d+ 页$/);
    assert.match(state.statusZoom, /^缩放 \d+%$/);
  }
  assert.equal(state.htmlOverflow, 'hidden');
  assert.equal(state.bodyOverflow, 'hidden');
  assert.equal(state.appOverflow, 'hidden');
  assert.ok(state.docHeights[0] <= state.innerHeight + 1, label + ': document never gets a second outer scroll range');
  if (position === 'top') {
    assert.equal(state.toolbarParent, 'appHeader');
    assert.ok(state.toolbar.bottom <= state.viewport.top + 0.8 && state.header.bottom <= state.viewport.top + 0.8, label + ': top handle occupies header above viewport');
    assert.ok(state.viewport.bottom <= state.statusbar.top + 1, label + ': viewport meets statusbar');
    assert.ok(Math.abs(state.statusbar.bottom - state.innerHeight) <= 1.1);
  } else {
    assert.equal(state.toolbarParent, 'app');
    assert.equal(state.toolbarPrevious, 'statusbar');
    assert.ok(state.header.bottom <= state.viewport.top + 1 && state.viewport.bottom <= state.statusbar.top + 1, label + ': viewport flows into statusbar');
    assert.ok(state.statusbar.bottom <= state.toolbar.top + 0.8, label + ': statusbar immediately above bottom handle');
    assert.ok(state.toolbar.bottom <= state.innerHeight - 15.95 && state.toolbar.bottom >= state.innerHeight - 17, label + ': 16px bottom safe inset stays reserved, measured ' + (state.innerHeight - state.toolbar.bottom));
  }
}

async function expandToolbar(win) {
  await win.locator('button[data-action="toolbar-expand"]').click();
  await win.waitForFunction(() => !document.querySelector('#toolbar').classList.contains('toolbar-collapsed'));
  await win.waitForTimeout(120);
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

  mark('top toolbar collapses to a 40px handle with one >=56px 展开 control; viewport expands; expand restores the same buttons');
  await win.locator('button[data-action="toolbar-collapse"]').click();
  await win.waitForFunction(() => document.querySelector('#toolbar').classList.contains('toolbar-collapsed') && document.querySelector('#toolbar').dataset.collapsed === 'true');
  await win.waitForTimeout(120);
  const topCollapsed = await collapsedState(win);
  console.log('  TOP_COLLAPSED', JSON.stringify({ toolbar: topCollapsed.toolbar, viewport: topCollapsed.viewport, expand: topCollapsed.visibleButtons[0]?.rect, label: topCollapsed.visibleButtons[0]?.label }));
  assertCollapsed(topCollapsed, 'top', 'top collapsed');
  assert.ok(topCollapsed.visibleButtons[0].rect.top >= topCollapsed.titlebar.bottom - 0.1, 'expanded-control touch target stays below the titlebar');
  assert.ok(Math.abs((topCollapsed.viewport.height - topLayout.viewport.height) - (topLayout.toolbar.height - 40)) <= 1.01, 'viewport gains exactly the full toolbar height minus the 40px handle: ' + topLayout.viewport.height + ' -> ' + topCollapsed.viewport.height);
  assert.equal(topCollapsed.statusFile, '教学示例.docx', 'status filename survives collapse');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-collapsed-top.png') });
  assert.equal(JSON.parse(fs.readFileSync(path.join(work.dataDir, 'settings.json'), 'utf8')).toolbarCollapsed, undefined, 'collapse is not persisted in settings');
  await expandToolbar(win);
  const topExpandedAgain = await layout(win);
  assertTop(topExpandedAgain, 'top expanded again');
  assert.deepEqual(topExpandedAgain.items.map((item) => item.key), topLayout.items.map((item) => item.key), 'top expand restores every visible control in original order');
  assert.ok(Math.abs(topExpandedAgain.viewport.height - topLayout.viewport.height) <= 0.8, 'top expand gives the original viewport height back');
  await checkTargets(win, 'top expanded again');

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
  // Fullscreen is orthogonal to the transient collapse state: test bottom first.
  await win.locator('button[data-action="toolbar-collapse"]').click();
  await win.waitForFunction(() => document.querySelector('#toolbar').classList.contains('toolbar-collapsed'));
  await win.waitForTimeout(120);
  const fullBottomCollapsed = await collapsedState(win);
  assertCollapsed(fullBottomCollapsed, 'bottom', 'bottom fullscreen collapsed');
  assert.equal(fullBottomCollapsed.titlebarDisplay, 'none');
  assert.ok(Math.abs((fullBottomCollapsed.viewport.height - fullLayout.viewport.height) - (fullLayout.toolbar.height - 40)) <= 1.01, 'fullscreen viewport gains full toolbar minus handle');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'annotations remain aligned while fullscreen and collapsed');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-collapsed-bottom-fullscreen.png') });
  await expandToolbar(win);
  fullLayout = await layout(win);
  assertBottom(fullLayout, 'bottom fullscreen expanded again');
  assert.equal(fullLayout.titlebarDisplay, 'none');
  assert.equal(await win.evaluate(() => document.documentElement.dataset.fullscreen), 'true');
  await win.locator('button[data-action="toolbar-position"]').click();
  await win.waitForFunction(() => document.getElementById('app').dataset.toolbarPosition === 'top');
  await win.waitForTimeout(250);
  fullLayout = await layout(win);
  assertTop(fullLayout, 'top toggled during fullscreen');
  assert.equal(fullLayout.titlebarDisplay, 'none');
  assert.equal(await win.evaluate(() => document.documentElement.dataset.fullscreen), 'true', 'position toggle does not exit fullscreen');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-top-fullscreen.png') });
  await win.locator('button[data-action="toolbar-collapse"]').click();
  await win.waitForFunction(() => document.querySelector('#toolbar').classList.contains('toolbar-collapsed'));
  await win.waitForTimeout(120);
  const fullTopCollapsed = await collapsedState(win);
  assertCollapsed(fullTopCollapsed, 'top', 'top fullscreen collapsed');
  assert.equal(fullTopCollapsed.titlebarDisplay, 'none');
  assert.ok(Math.abs((fullTopCollapsed.viewport.height - fullLayout.viewport.height) - (fullLayout.toolbar.height - 40)) <= 1.01, 'top-fullscreen viewport gains full toolbar minus handle');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-collapsed-top-fullscreen.png') });
  await expandToolbar(win);
  fullLayout = await layout(win);
  assertTop(fullLayout, 'top fullscreen expanded again');
  assert.equal(fullLayout.titlebarDisplay, 'none');
  assert.equal(await win.evaluate(() => document.documentElement.dataset.fullscreen), 'true');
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

  mark('bottom handle: collapse keeps 16px inset, viewport expands; write/save/undo/redo/zoom/scroll/clear stay aligned; expand restores');
  await win.locator('button[data-action="toolbar-collapse"]').click();
  await win.waitForFunction(() => document.querySelector('#toolbar').classList.contains('toolbar-collapsed') && document.querySelector('#toolbar').dataset.collapsed === 'true');
  await win.waitForTimeout(120);
  const bottomCollapsed = await collapsedState(win);
  console.log('  BOTTOM_COLLAPSED', JSON.stringify({ toolbar: bottomCollapsed.toolbar, viewport: bottomCollapsed.viewport, expand: bottomCollapsed.visibleButtons[0]?.rect }));
  assertCollapsed(bottomCollapsed, 'bottom', 'bottom collapsed');
  assert.equal(bottomCollapsed.titlebarDisplay, 'flex');
  assert.ok(Math.abs((bottomCollapsed.viewport.height - restored.viewport.height) - (restored.toolbar.height - 40)) <= 1.01, 'bottom viewport gains full toolbar minus handle: ' + restored.viewport.height + ' -> ' + bottomCollapsed.viewport.height);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'existing ink stays aligned in collapsed bottom layout');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-collapsed-bottom.png') });

  await drawCurve(win, 250, 310);
  await win.waitForTimeout(100);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'collapsed drawing keeps old strokes visible');
  assert.equal((await surface(win)).saveText, '未保存改动', 'new collapsed-mode stroke is dirty');
  await win.evaluate(() => document.querySelector('button[data-action="save"]').click());
  await win.waitForFunction(() => document.querySelector('#statusSaveText')?.textContent === '无未保存改动', undefined, { timeout: 10000 });
  await win.waitForTimeout(100);
  let collapsedSaved = sidecarStrokes(work.docPath);
  assert.equal(collapsedSaved.length, 3, 'save works for a stroke drawn while collapsed; sidecar keeps all three');
  const s3 = collapsedSaved[2];
  assert.ok(s3.points.length > 10, 'collapsed-mode stroke stored its samples');
  assert.ok(await sampleStrokePoint(win, s3) > 20, 'collapsed-mode stroke is visible at its saved page coordinates');
  assert.equal((await collapsedState(win)).collapsed, true, 'saving does not expand the toolbar');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-collapsed-bottom-drawn.png') });

  const clickHidden = (action) => win.evaluate((act) => document.querySelector('button[data-action="' + act + '"]').click(), action);
  await clickHidden('undo'); await win.waitForTimeout(220);
  assert.equal(await sampleStrokePoint(win, s3), 0, 'undo removes only the new collapsed-mode stroke');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20, 'undo keeps the two older strokes');
  assert.equal((await surface(win)).saveText, '未保存改动');
  await clickHidden('redo'); await win.waitForTimeout(220);
  assert.ok(await sampleStrokePoint(win, s3) > 20, 'redo restores the collapsed-mode stroke');
  assert.equal((await surface(win)).saveText, '无未保存改动');
  assert.equal((await collapsedState(win)).collapsed, true, 'history actions keep the collapsed handle');

  await clickHidden('zoom-out'); await win.waitForTimeout(420);
  assert.equal((await surface(win)).zoom, '185%', 'zoom action remains functional while toolbar is collapsed');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'all three strokes stay page-aligned after collapsed zoom-out');
  assertCollapsed(await collapsedState(win), 'bottom', 'bottom collapsed at 185%');
  await clickHidden('zoom-in'); await win.waitForTimeout(420);
  assert.equal((await surface(win)).zoom, '195%');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'all three strokes stay aligned after zoom is restored');

  const scrollBefore = (await surface(win)).scrollTop;
  const geomBefore = await collapsedState(win);
  await win.mouse.move(800, Math.round(geomBefore.viewport.top + 260));
  await win.mouse.wheel(0, 420); await win.waitForTimeout(300);
  const geomAfter = await collapsedState(win);
  const scrollAfter = await surface(win);
  assert.ok(scrollAfter.scrollTop > scrollBefore + 180, 'wheel scrolls only the enlarged document viewport while collapsed: ' + scrollBefore + ' -> ' + scrollAfter.scrollTop);
  assert.equal(scrollAfter.zoom, '195%', 'wheel does not zoom');
  for (const key of ['header', 'viewport', 'statusbar', 'toolbar']) assert.deepEqual(geomAfter[key], geomBefore[key], 'collapsed scroll leaves ' + key + ' geometry unchanged');
  assertCollapsed(geomAfter, 'bottom', 'bottom collapsed after scroll');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'scrolled strokes are still present');
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 0; }); await win.waitForTimeout(180);

  await clickHidden('clear'); await waitModal(win);
  assert.equal((await collapsedState(win)).collapsed, true, 'confirmation modal opens over the collapsed layout');
  await clickModal(win, 'cancel'); await win.waitForTimeout(100);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'cancel keeps all ink with toolbar still collapsed');
  await clickHidden('clear'); await waitModal(win); await clickModal(win, 'confirm'); await win.waitForTimeout(220);
  assert.equal(await sampleStrokePoint(win, s1), 0); assert.equal(await sampleStrokePoint(win, s2), 0); assert.equal(await sampleStrokePoint(win, s3), 0);
  assert.equal((await surface(win)).saveText, '未保存改动');
  assert.equal((await collapsedState(win)).collapsed, true, 'clearing does not expand the toolbar');
  await clickHidden('undo'); await win.waitForTimeout(220);
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'undo restores all cleared ink while collapsed');
  assert.equal((await surface(win)).saveText, '无未保存改动', 'undo clear returns to the saved three-stroke state');
  assert.equal((await collapsedState(win)).collapsed, true);

  await expandToolbar(win);
  const bottomExpandedAgain = await layout(win);
  assertBottom(bottomExpandedAgain, 'bottom expanded again after collapsed operations');
  assert.equal(bottomExpandedAgain.label, '工具栏置顶');
  assert.deepEqual(bottomExpandedAgain.items.map((item) => item.key), restored.items.map((item) => item.key), 'bottom expand restores every control in original order (recent-colour slots are already populated from s1/s2)');
  assert.ok(Math.abs(bottomExpandedAgain.viewport.height - restored.viewport.height) <= 0.8, 'bottom expand returns to original viewport height');
  await checkTargets(win, 'bottom expanded again');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'expanding does not move any of the three saved strokes');
  assert.equal(sidecarStrokes(work.docPath).length, 3, 'sidecar remains the saved three-stroke version after non-save operations');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-expanded-bottom-after-collapse.png') });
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
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'restart restores all three annotations in bottom layout');
  assert.equal((await collapsedState(win)).collapsed, false, 'restart defaults to expanded, never the transient collapsed handle');
  await win.locator('button[data-action="toolbar-position"]').click();
  await win.waitForFunction(() => document.getElementById('app').dataset.toolbarPosition === 'top');
  await waitForSettings(work.dataDir, 'top');
  await win.waitForTimeout(200);
  assertTop(await layout(win), 'toggled back to top after restart');
  assert.ok(await sampleStrokePoint(win, s1) > 20 && await sampleStrokePoint(win, s2) > 20 && await sampleStrokePoint(win, s3) > 20, 'annotations intact after restoring top');
  await closeWindowAndWait(app, win); ctx = null;
  assert.ok(!logs.some((entry) => entry.startsWith('[pageerror]')), logs.join(' | '));

  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  await win.waitForTimeout(350);
  const finalTop = await layout(win);
  assertTop(finalTop, 'top persisted after second restart');
  assert.equal(finalTop.label, '工具栏置底');
  assert.equal((await collapsedState(win)).collapsed, false, 'second restart is expanded by default');
  // Close while collapsed to prove this transient state is never restored after restart.
  await win.locator('button[data-action="toolbar-collapse"]').click();
  await win.waitForFunction(() => document.querySelector('#toolbar').classList.contains('toolbar-collapsed'));
  await win.waitForTimeout(120);
  assertCollapsed(await collapsedState(win), 'top', 'top collapsed just before clean close', false);
  await closeWindowAndWait(app, win); ctx = null;
  assert.ok(!logs.some((entry) => entry.startsWith('[pageerror]')), logs.join(' | '));

  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  await win.waitForTimeout(350);
  const afterCollapsedRestart = await collapsedState(win);
  assert.equal(afterCollapsedRestart.collapsed, false, 'relaunch after closing collapsed always returns expanded');
  assert.equal(afterCollapsedRestart.dataset, 'false');
  assert.ok(afterCollapsedRestart.toolbar.height > 80 && afterCollapsedRestart.visibleGroups > 0, 'relaunch renders the full toolbar, not the handle');
  assert.ok(afterCollapsedRestart.visibleButtons.length >= 28 && afterCollapsedRestart.visibleButtons.some((button) => button.action === 'toolbar-collapse'), 'relaunch exposes full controls including 收起');
  assert.ok(!afterCollapsedRestart.visibleButtons.some((button) => button.action === 'toolbar-expand'), '展开 is hidden while the toolbar is fully open');
  assertTop(await layout(win), 'top persisted after closing collapsed');
  const settingsAfterRestart = JSON.parse(fs.readFileSync(path.join(work.dataDir, 'settings.json'), 'utf8'));
  assert.equal(settingsAfterRestart.toolbarPosition, 'top');
  assert.equal(settingsAfterRestart.toolbarCollapsed, undefined, 'no collapse setting is ever written');
  await closeWindowAndWait(app, win); ctx = null;
  assert.ok(!logs.some((entry) => entry.startsWith('[pageerror]')), logs.join(' | '));
  console.log('E2E TOOLBAR POSITION PASS — top/bottom position and transient collapse, same-node order/wrap, 40px handle with single >=56px 展开 target, 16px bottom inset, expanded viewport, collapsed draw/save/undo/redo/zoom/scroll/clear, fullscreen both docks, centered modal, restart persistence of position only, restart default expanded. workdir=' + work.dir);
} catch (error) {
  console.error('E2E TOOLBAR POSITION FAILED at ' + phase, error);
  if (ctx) {
    try { await ctx.win.screenshot({ path: path.join(RESULTS, 'e2e-toolbar-position-failure.png') }); } catch { /* ignore */ }
    console.error(ctx.logs.join(' | '));
    await ctx.app.close().catch(() => {});
  }
  process.exitCode = 1;
}
