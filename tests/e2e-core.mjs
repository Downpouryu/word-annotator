import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ROOT, RESULTS, makeWorkdir, sha256, launch, openDoc, save, readSidecar, sidecarStrokes,
  clickModal, waitModal, closeWindowAndWait, sampleAlpha, sampleStrokePoint, drawMouse,
  setWidth, pickColor, surface,
} from './e2e-helpers.mjs';

const work = makeWorkdir('wa-core-');
const docPath = work.docPath;
const sidecarPath = docPath + '.annotations.json';
const originalHash = sha256(docPath);
let ctx = null;
let phase = 'start';
function mark(name) { phase = name; console.log('  ... ' + name); }

async function logicalAt(win, clientX, clientY) {
  return await win.evaluate(({ cx, cy }) => {
    const shell = document.querySelector('.page-shell[data-page-index="0"]');
    const rect = shell.getBoundingClientRect();
    return {
      x: ((cx - rect.left) / rect.width) * Number(shell.dataset.logicalWidth),
      y: ((cy - rect.top) / rect.height) * Number(shell.dataset.logicalHeight),
    };
  }, { cx: clientX, cy: clientY });
}

async function modalChoice(win, value) {
  await clickModal(win, value);
}

try {
  ctx = await launch(work.dataDir);
  let { app, win, logs } = ctx;
  mark('initial UI, theme and settings');
  let ui = await surface(win);
  assert.equal(ui.theme, 'light');
  assert.equal(ui.statusFile, '未打开文档');
  assert.equal(ui.pageCount, 0);
  await win.locator('button[data-action="theme"]').click();
  await win.waitForTimeout(120);
  assert.equal((await surface(win)).theme, 'dark');
  assert.match(await win.locator('button[data-action="theme"]').innerText(), /浅色主题/);
  await win.locator('button[data-action="theme"]').click();
  await win.waitForTimeout(120);
  assert.equal((await surface(win)).theme, 'light');
  assert.match(await win.locator('button[data-action="theme"]').innerText(), /深色主题/);
  const themeFile = JSON.parse(fs.readFileSync(path.join(work.dataDir, 'settings.json'), 'utf8'));
  assert.equal(themeFile.theme, 'light');

  await win.locator('button[data-action="settings"]').click();
  let modalText = await waitModal(win);
  assert.match(modalText, /触控与防误触设置/);
  assert.equal(await win.locator('#palmThresholdSlider').inputValue(), '30');
  assert.equal((await win.locator('.setting-value').innerText()).trim(), '30 px');
  await win.locator('.threshold-controls button[aria-label*="增大"]').click();
  assert.equal((await win.locator('.setting-value').innerText()).trim(), '35 px');
  await modalChoice(win, 'apply');
  await win.waitForTimeout(160);
  let settingsFile = JSON.parse(fs.readFileSync(path.join(work.dataDir, 'settings.json'), 'utf8'));
  assert.equal(settingsFile.palmThreshold, 35);
  await win.locator('button[data-action="settings"]').click();
  await waitModal(win);
  assert.equal(await win.locator('#palmThresholdSlider').inputValue(), '35');
  await win.locator('.threshold-controls button[aria-label*="减小"]').click();
  await modalChoice(win, 'apply');
  await win.waitForTimeout(160);
  settingsFile = JSON.parse(fs.readFileSync(path.join(work.dataDir, 'settings.json'), 'utf8'));
  assert.equal(settingsFile.palmThreshold, 30);

  mark('open document and render six pages');
  await openDoc(app, win, docPath);
  ui = await surface(win);
  assert.equal(ui.pageCount, 6);
  assert.equal(ui.statusFile, '教学示例.docx');
  assert.equal(ui.statusPage, '第 1 / 6 页');
  assert.equal(ui.statusZoom, '缩放 195%');
  assert.equal(ui.saveText, '无未保存改动');
  assert.equal(ui.disabled.save, false);
  assert.equal(ui.disabled.undo, true);
  assert.equal(ui.disabled.redo, true);
  assert.equal(ui.disabled.clear, true);
  const firstPage = await win.evaluate(() => {
    const shell = document.querySelector('.page-shell[data-page-index="0"]');
    const r = shell.getBoundingClientRect();
    const section = shell.querySelector('section.docx');
    return {
      width: r.width, height: r.height, logicalWidth: Number(shell.dataset.logicalWidth), logicalHeight: Number(shell.dataset.logicalHeight),
      text: shell.innerText, tableCount: shell.querySelectorAll('table').length,
      inlineImageCount: shell.querySelectorAll('img').length,
      sectionDisplay: getComputedStyle(section).display,
      sectionBackground: getComputedStyle(section).backgroundColor,
      sectionWidth: section.getBoundingClientRect().width,
      sectionHeight: section.getBoundingClientRect().height,
    };
  });
  assert.ok(firstPage.width > 1500 && firstPage.width < 1560, 'fit-width zoom applied: ' + firstPage.width);
  assert.ok(Math.abs(firstPage.logicalWidth - 793.7) < 1);
  assert.ok(Math.abs(firstPage.logicalHeight - 1122.5) < 1);
  assert.ok(Math.abs(firstPage.width / firstPage.logicalWidth - 1.95) < 0.005);
  assert.match(firstPage.text, /教学白板批注示例/);
  assert.match(firstPage.text, /文档渲染/);
  assert.ok(firstPage.tableCount >= 1, 'table rendered in page 1');
  assert.equal(firstPage.sectionBackground, 'rgb(255, 255, 255)');
  assert.equal(firstPage.sectionDisplay, 'flex');
  assert.ok(Math.abs(firstPage.sectionWidth - firstPage.width) < 1);
  const loadedBeforeScroll = ui.loadedPages;
  assert.ok(loadedBeforeScroll.includes(0));
  assert.ok(!loadedBeforeScroll.includes(5), 'far pages are virtualized');

  mark('scroll to page 2, virtualized image loads');
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 2320; });
  await win.waitForFunction(() => {
    const shell = document.querySelector('.page-shell[data-page-index="1"]');
    const img = shell?.querySelector('img');
    return Boolean(img) && img.complete && img.naturalWidth > 0;
  }, undefined, { timeout: 15000 });
  await win.waitForTimeout(350);
  const page2 = await win.evaluate(() => {
    const shell = document.querySelector('.page-shell[data-page-index="1"]');
    const img = shell.querySelector('img');
    return { imageCount: shell.querySelectorAll('img').length, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, loaded: Boolean(document.querySelector('canvas.ink-base[data-page-index="1"]')), text: shell.innerText.slice(0, 120) };
  });
  assert.ok(page2.imageCount >= 1);
  assert.ok(page2.naturalWidth > 0 && page2.naturalHeight > 0);
  assert.equal(page2.loaded, true);
  ui = await surface(win);
  assert.ok(ui.loadedPages.includes(1));
  assert.ok(!ui.loadedPages.includes(5));
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 0; });
  await win.waitForTimeout(450);
  assert.ok((await surface(win)).loadedPages.includes(0));

  mark('draw red stroke with selected colour and width');
  await pickColor(win, '#dc2626');
  await setWidth(win, 6);
  assert.equal((await surface(win)).widthLabel, '6 px');
  const redScreen = [[300, 330], [420, 350], [540, 318], [660, 362], [800, 338]];
  await drawMouse(win, redScreen);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动');
  assert.ok(ui.title.startsWith('● '));
  assert.equal(ui.disabled.undo, false);
  assert.equal(ui.disabled.redo, true);
  assert.equal(ui.disabled.clear, false);
  const redLogicalStart = await logicalAt(win, 300, 330);
  assert.ok(await sampleAlpha(win, 0, redLogicalStart.x, redLogicalStart.y) > 30, 'live stroke committed to base ink canvas');
  await save(win);
  ui = await surface(win);
  assert.equal(ui.saveText, '无未保存改动');
  assert.ok(!ui.title.startsWith('● '));
  assert.equal(sha256(docPath), originalHash, 'the .docx is untouched after save');
  const firstFile = readSidecar(docPath);
  assert.equal(firstFile.version, 1);
  assert.equal(firstFile.docHash, originalHash);
  assert.equal(firstFile.pages.length, 1);
  assert.equal(firstFile.pages[0].pageIndex, 0);
  assert.equal(firstFile.pages[0].strokes.length, 1);
  const red = firstFile.pages[0].strokes[0];
  assert.equal(red.color, '#dc2626');
  assert.equal(red.width, 6);
  assert.ok(!red.tool || red.tool === 'pen');
  assert.ok(red.points.length >= 4);
  assert.ok(red.points.every((p) => p.length === 3 && p.every(Number.isFinite)));
  assert.equal('id' in red, false, 'runtime ids are not written');
  assert.ok(red.points[0][0] > 100 && red.points[0][0] < 200);

  mark('second blue stroke, save, undo/redo pixel and dirty restoration');
  await pickColor(win, '#2563eb');
  await setWidth(win, 4);
  await drawMouse(win, [[300, 540], [450, 585], [610, 555], [790, 600], [1010, 565]]);
  assert.equal((await surface(win)).saveText, '未保存改动');
  await save(win);
  let strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 2);
  assert.deepEqual(strokes.map((s) => s.color), ['#dc2626', '#2563eb']);
  assert.deepEqual(strokes.map((s) => s.width), [6, 4]);
  assert.ok(await sampleStrokePoint(win, strokes[0]) > 20);
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20);
  const savedJson = fs.readFileSync(sidecarPath, 'utf8');

  await win.locator('button[data-action="undo"]').click();
  await win.waitForTimeout(160);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动');
  assert.equal(ui.disabled.redo, false);
  assert.ok(await sampleStrokePoint(win, strokes[0]) > 20, 'red remains after undo');
  assert.equal(await sampleStrokePoint(win, strokes[1]), 0, 'blue removed after undo');
  await win.locator('button[data-action="redo"]').click();
  await win.waitForTimeout(160);
  ui = await surface(win);
  assert.equal(ui.saveText, '无未保存改动', 'redo exactly back to the saved token is clean again');
  assert.ok(!ui.title.startsWith('● '));
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20, 'blue restored by redo');
  await win.locator('button[data-action="undo"]').click();
  await win.waitForTimeout(100);
  await win.locator('button[data-action="undo"]').click();
  await win.waitForTimeout(160);
  ui = await surface(win);
  assert.equal(ui.disabled.undo, true);
  assert.equal(ui.saveText, '未保存改动');
  assert.equal(await sampleStrokePoint(win, strokes[0]), 0);
  assert.equal(await sampleStrokePoint(win, strokes[1]), 0);
  await win.locator('button[data-action="redo"]').click();
  await win.waitForTimeout(100);
  await win.locator('button[data-action="redo"]').click();
  await win.waitForTimeout(160);
  ui = await surface(win);
  assert.equal(ui.saveText, '无未保存改动');
  assert.equal(ui.disabled.redo, true);
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20);

  mark('clear dialog: cancel, confirm, undo, redo, and chained new stroke');
  await win.locator('button[data-action="clear"]').click();
  await waitModal(win);
  const clearMessage = await win.locator('#modalRoot .modal-message').innerText();
  assert.equal(clearMessage, '确定清空全部批注？此操作不可撤销');
  assert.match(await win.locator('#modalRoot .modal-card').innerText(), /仍可立即点击工具栏的“撤销”恢复/);
  const modalButtonSizes = await win.locator('#modalRoot .modal-actions button').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }));
  assert.ok(modalButtonSizes.length === 2 && modalButtonSizes.every((r) => r.w >= 56 && r.h >= 56));
  await modalChoice(win, 'cancel');
  assert.equal(await sampleStrokePoint(win, strokes[1]) > 20, true);
  ui = await surface(win);
  assert.equal(ui.saveText, '无未保存改动');
  assert.equal(ui.disabled.clear, false);

  await win.locator('button[data-action="clear"]').click();
  await waitModal(win);
  await modalChoice(win, 'confirm');
  await win.waitForTimeout(180);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动');
  assert.equal(ui.disabled.clear, true);
  assert.equal(ui.disabled.undo, false);
  assert.equal(await sampleStrokePoint(win, strokes[0]), 0);
  assert.equal(await sampleStrokePoint(win, strokes[1]), 0);
  await win.locator('button[data-action="undo"]').click();
  await win.waitForTimeout(180);
  ui = await surface(win);
  assert.equal(ui.saveText, '无未保存改动', 'undoing clear returns exactly to saved content');
  assert.equal(ui.disabled.redo, false);
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20);
  await win.locator('button[data-action="redo"]').click();
  await win.waitForTimeout(180);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动');
  assert.equal(ui.disabled.clear, true);
  assert.equal(await sampleStrokePoint(win, strokes[1]), 0);

  await pickColor(win, '#16a34a');
  await setWidth(win, 8);
  await drawMouse(win, [[340, 400], [480, 470], [620, 430], [760, 500]]);
  await win.waitForTimeout(120);
  assert.equal((await surface(win)).disabled.undo, false);
  await win.locator('button[data-action="undo"]').click();
  await win.waitForTimeout(140);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动', 'back to cleared state, still differs from the saved two-stroke file');
  assert.equal(ui.disabled.clear, true);
  await win.locator('button[data-action="undo"]').click();
  await win.waitForTimeout(160);
  ui = await surface(win);
  assert.equal(ui.saveText, '无未保存改动');
  assert.ok(await sampleStrokePoint(win, strokes[0]) > 20);
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20);
  assert.equal(fs.readFileSync(sidecarPath, 'utf8'), savedJson, 'undo/redo never rewrites the sidecar until Save');
  await save(win);

  mark('zoom in/out keeps annotations aligned and canvas resolution matched');
  const zoomBefore = ui.zoom;
  await win.locator('button[data-action="zoom-out"]').click();
  await win.waitForFunction((old) => document.querySelector('#zoomValue')?.textContent !== old, zoomBefore, { timeout: 5000 });
  await win.waitForTimeout(350);
  let zoomOutUi = await surface(win);
  assert.equal(zoomOutUi.zoom, '185%');
  let canvasInfo = await win.evaluate(() => {
    const shells = Array.from(document.querySelectorAll('.page-shell')).filter((s) => document.querySelector('canvas.ink-base[data-page-index="' + s.dataset.pageIndex + '"]'));
    return shells.map((shell) => {
      const r = shell.getBoundingClientRect();
      const canvas = document.querySelector('canvas.ink-base[data-page-index="' + shell.dataset.pageIndex + '"]');
      const cr = canvas.getBoundingClientRect();
      const live = document.querySelector('canvas.ink-live[data-page-index="' + shell.dataset.pageIndex + '"]');
      return { index: Number(shell.dataset.pageIndex), rectW: r.width, rectH: r.height, backingW: canvas.width, backingH: canvas.height, canvasW: cr.width, canvasH: cr.height, liveW: live.getBoundingClientRect().width, liveH: live.getBoundingClientRect().height, dpr: window.devicePixelRatio, zoomRatio: r.width / Number(shell.dataset.logicalWidth) };
    });
  });
  assert.ok(canvasInfo.some((c) => c.index === 0));
  for (const c of canvasInfo) {
    assert.ok(Math.abs(c.rectW / 793.7 - 1.85) < 0.005, 'page width reflects 185% zoom');
    assert.ok(Math.abs(c.backingW - Math.round(c.rectW * c.dpr)) <= 2, 'backing canvas tracks zoom and DPR');
    assert.ok(Math.abs(c.backingH - Math.round(c.rectH * c.dpr)) <= 2);
    assert.ok(Math.abs(c.canvasW - c.rectW) < 0.6 && Math.abs(c.canvasH - c.rectH) < 0.6, 'ink canvas overlays the page');
    assert.ok(Math.abs(c.liveW - c.rectW) < 0.6 && Math.abs(c.liveH - c.rectH) < 0.6);
  }
  assert.ok(await sampleStrokePoint(win, strokes[0]) > 20, 'red still aligned after zoom out');
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20, 'blue still aligned after zoom out');
  await win.screenshot({ path: path.join(RESULTS, 'e2e-zoomed-out.png') });
  await win.locator('button[data-action="zoom-in"]').click();
  await win.waitForFunction((old) => document.querySelector('#zoomValue')?.textContent !== old, zoomOutUi.zoom, { timeout: 5000 });
  await win.waitForTimeout(350);
  const zoomBackUi = await surface(win);
  assert.equal(zoomBackUi.zoom, zoomBefore);
  assert.ok(await sampleStrokePoint(win, strokes[0]) > 20, 'red still aligned after zoom in');
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20, 'blue still aligned after zoom in');

  mark('wheel scrolling is vertical only; ctrl-wheel never zooms');
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 600; });
  await win.waitForTimeout(150);
  const wheelBefore = await surface(win);
  await win.mouse.move(800, 600);
  await win.mouse.wheel(0, 240);
  await win.waitForTimeout(250);
  const wheelAfter = await surface(win);
  assert.ok(wheelAfter.scrollTop > wheelBefore.scrollTop + 100, 'wheel scrolls the viewport vertically');
  assert.equal(wheelAfter.zoom, wheelBefore.zoom);
  assert.equal(wheelAfter.scrollLeft, 0);
  const syntheticWheel = await win.evaluate(() => {
    const viewport = document.querySelector('#viewport');
    viewport.scrollTop = 500;
    const canvas = document.querySelector('canvas.ink-live[data-page-index="0"]');
    const horizontal = new WheelEvent('wheel', { deltaX: 400, deltaY: -50, bubbles: true, cancelable: true });
    const notCanceledHorizontal = canvas.dispatchEvent(horizontal);
    const afterHorizontal = { top: viewport.scrollTop, left: viewport.scrollLeft };
    const ctrl = new WheelEvent('wheel', { deltaY: -500, ctrlKey: true, bubbles: true, cancelable: true });
    const notCanceledCtrl = canvas.dispatchEvent(ctrl);
    return { notCanceledHorizontal, afterHorizontal, notCanceledCtrl, afterCtrl: { top: viewport.scrollTop, left: viewport.scrollLeft } };
  });
  assert.equal(syntheticWheel.notCanceledHorizontal, false, 'horizontal wheel delta is prevented');
  assert.equal(syntheticWheel.afterHorizontal.left, 0);
  assert.equal(Math.round(syntheticWheel.afterHorizontal.top), 450, 'only the vertical delta scrolls');
  assert.equal(syntheticWheel.notCanceledCtrl, false, 'ctrl-wheel is prevented');
  assert.equal(syntheticWheel.afterCtrl.top, syntheticWheel.afterHorizontal.top);
  assert.equal((await surface(win)).zoom, zoomBefore, 'ctrl-wheel does not change zoom');
  await win.evaluate(() => { document.querySelector('#viewport').scrollTop = 0; });
  await win.waitForTimeout(350);
  await win.screenshot({ path: path.join(RESULTS, 'e2e-core-before-close.png') });
  assert.equal((await surface(win)).saveText, '无未保存改动');

  mark('clean close leaves no prompt');
  await closeWindowAndWait(app, win);
  ctx = null;
  assert.ok(!logs.some((l) => l.startsWith('[pageerror]')), 'no pageerror in first session: ' + logs.join(' | '));
  assert.equal(sha256(docPath), originalHash);
  assert.equal(sidecarStrokes(docPath).length, 2);

  mark('reopen restores saved annotations and a new stroke continues the document');
  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  await openDoc(app, win, docPath);
  ui = await surface(win);
  assert.equal(ui.pageCount, 6);
  assert.equal(ui.saveText, '无未保存改动');
  assert.equal(ui.disabled.undo, true, 'a fresh session starts without history');
  assert.equal(ui.disabled.redo, true);
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 2);
  assert.ok(await sampleStrokePoint(win, strokes[0]) > 20, 'red restored from the sidecar');
  assert.ok(await sampleStrokePoint(win, strokes[1]) > 20, 'blue restored from the sidecar');
  await pickColor(win, '#7c3aed');
  await setWidth(win, 5);
  await drawMouse(win, [[340, 690], [500, 735], [680, 700], [860, 745], [980, 710]]);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动');
  // Sample the middle of a straight span between waypoints. The ink centerline
  // is midpoint-quadratic smoothed, so the exact bend vertex is a control
  // point rather than a guaranteed curve sample; the straight span is robust.
  const thirdPoint = await logicalAt(win, 590, 717);
  assert.ok(await sampleAlpha(win, 0, thirdPoint.x, thirdPoint.y) > 20);
  await win.screenshot({ path: path.join(RESULTS, 'e2e-dirty-before-close.png') });

  mark('dirty close: cancel keeps editing, discard leaves the sidecar untouched');
  await win.locator('#winClose').click();
  let text = await waitModal(win);
  assert.match(text, /有未保存的批注/);
  assert.match(text, /关闭前要保存吗/);
  const choiceValues = await win.locator('#modalRoot [data-modal-value]').evaluateAll((els) => els.map((el) => el.getAttribute('data-modal-value')));
  assert.deepEqual(choiceValues, ['cancel', 'discard', 'save']);
  assert.ok(await win.locator('#modalRoot .modal-actions button').evaluateAll((els) => els.every((el) => { const r = el.getBoundingClientRect(); return r.width >= 56 && r.height >= 56; })));
  await modalChoice(win, 'cancel');
  await win.waitForTimeout(300);
  ui = await surface(win);
  assert.equal(ui.saveText, '未保存改动');
  assert.equal(ui.title.startsWith('● '), true);
  assert.ok(await sampleAlpha(win, 0, thirdPoint.x, thirdPoint.y) > 20, 'stroke remains after cancel');
  await win.locator('#winClose').click();
  await waitModal(win);
  const closed = win.waitForEvent('close', { timeout: 12000 });
  const appClosed = app.waitForEvent('close', { timeout: 15000 });
  await win.locator('#modalRoot [data-modal-value="discard"]').click();
  await closed;
  await appClosed;
  ctx = null;
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 2, 'discard does not save the purple stroke');
  assert.deepEqual(strokes.map((s) => s.color), ['#dc2626', '#2563eb']);
  assert.equal(sha256(docPath), originalHash);

  mark('dirty close: save writes the stroke then exits; reopen shows three strokes');
  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  await openDoc(app, win, docPath);
  assert.equal((await sidecarStrokes(docPath)).length, 2);
  assert.ok(await sampleStrokePoint(win, (await sidecarStrokes(docPath))[1]) > 20);
  await pickColor(win, '#7c3aed');
  await setWidth(win, 5);
  await drawMouse(win, [[340, 690], [500, 735], [680, 700], [860, 745], [980, 710]]);
  assert.equal((await surface(win)).saveText, '未保存改动');
  await win.locator('#winClose').click();
  await waitModal(win);
  const closed2 = win.waitForEvent('close', { timeout: 12000 });
  const appClosed2 = app.waitForEvent('close', { timeout: 15000 });
  await win.locator('#modalRoot [data-modal-value="save"]').click();
  await closed2;
  await appClosed2;
  ctx = null;
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 3, 'save-on-close persisted the third stroke');
  assert.deepEqual(strokes.map((s) => s.color), ['#dc2626', '#2563eb', '#7c3aed']);
  assert.equal(readSidecar(docPath).docHash, originalHash);
  assert.equal(sha256(docPath), originalHash, 'the original document stayed byte-identical through the whole run');
  assert.ok(!fs.existsSync(path.join(work.dir, 'unexpected')));

  mark('final clean reopen shows all three strokes and closes without prompt');
  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  await openDoc(app, win, docPath);
  ui = await surface(win);
  assert.equal(ui.saveText, '无未保存改动');
  strokes = sidecarStrokes(docPath);
  assert.equal(strokes.length, 3);
  for (const stroke of strokes) assert.ok(await sampleStrokePoint(win, stroke) > 20, 'stroke visible after final reopen: ' + stroke.color);
  await win.screenshot({ path: path.join(RESULTS, 'e2e-final-reopened.png') });
  await closeWindowAndWait(app, win);
  ctx = null;
  for (const l of logs) assert.ok(!l.startsWith('[pageerror]'), 'pageerror: ' + l);
  console.log('E2E CORE PASS — 6-page docx, draw/colour/width, save, undo/redo tokens, clear chain, zoom alignment, wheel, clean close, restore, dirty cancel/discard/save-on-close, 3 strokes persisted. workdir=' + work.dir);
} catch (error) {
  console.error('E2E CORE FAILED at phase: ' + phase);
  console.error(error?.stack || error);
  if (ctx) {
    try { await ctx.win.screenshot({ path: path.join(RESULTS, 'e2e-core-failure.png') }); } catch {}
    try { console.error('SURFACE', JSON.stringify(await surface(ctx.win))); } catch {}
    try { console.error('MODAL', await ctx.win.locator('#modalRoot').innerText()); } catch {}
    console.error('LOGS', ctx.logs.join('\n'));
    await ctx.app.close().catch(() => {});
  }
  process.exitCode = 1;
}
