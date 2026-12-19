import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeWorkdir, launch, openDoc, save, closeWindowAndWait, waitModal, clickModal,
  surface, sampleStrokePoint, pickColor, setWidth, drawMouse, sidecarStrokes, sha256,
} from './e2e-helpers.mjs';

const work = makeWorkdir('wa-dialogs-');
const docPath = work.docPath;
const sidecarPath = docPath + '.annotations.json';
let ctx = null;
let phase = 'seed annotation file';
function mark(name) { phase = name; console.log('  ... ' + name); }

async function clickOpenAndWaitForDialog(app, win) {
  await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, docPath);
  await win.locator('button[data-action="open"]').click();
  await win.waitForSelector('#modalRoot .modal-card', { state: 'visible', timeout: 15000 });
  return await win.locator('#modalRoot .modal-card').innerText();
}
async function waitDocLoaded(win) {
  await win.waitForFunction(() => {
    const overlay = document.querySelector('#loadingOverlay');
    const name = document.querySelector('#statusFilename')?.textContent;
    return Boolean(name) && name !== '未打开文档' && overlay?.classList.contains('hidden') && document.querySelectorAll('canvas.ink-live').length > 0;
  }, undefined, { timeout: 30000 });
  await win.waitForTimeout(500);
}

try {
  ctx = await launch(work.dataDir);
  let { app, win, logs } = ctx;
  await openDoc(app, win, docPath);
  await pickColor(win, '#dc2626');
  await setWidth(win, 6);
  await drawMouse(win, [[300, 330], [450, 360], [620, 340], [800, 380]]);
  await save(win);
  const originalStrokes = sidecarStrokes(docPath);
  assert.equal(originalStrokes.length, 1);
  const keepStroke = originalStrokes[0];
  assert.ok(await sampleStrokePoint(win, keepStroke) > 20);
  await closeWindowAndWait(app, win);
  ctx = null;
  const originalSidecar = fs.readFileSync(sidecarPath, 'utf8');
  const mismatchText = originalSidecar.replace(/"docHash"\s*:\s*"[^"]+"/, '"docHash": "' + '0'.repeat(64) + '"');
  assert.notEqual(mismatchText, originalSidecar);
  fs.writeFileSync(sidecarPath, mismatchText, 'utf8');
  const modifiedSidecarHash = sha256(sidecarPath);

  mark('changed document fingerprint: ignore annotations');
  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  let text = await clickOpenAndWaitForDialog(app, win);
  assert.match(text, /文档已变更/);
  assert.match(text, /文档已变更，批注可能错位/);
  assert.deepEqual(await win.locator('#modalRoot [data-modal-value]').evaluateAll((els) => els.map((el) => el.getAttribute('data-modal-value'))), ['ignore', 'load']);
  await clickModal(win, 'ignore');
  await waitDocLoaded(win);
  assert.equal(await sampleStrokePoint(win, keepStroke), 0, 'ignoring annotations starts with an empty annotation layer');
  let ui = await surface(win);
  assert.equal(ui.pageCount, 6);
  assert.equal(ui.saveText, '无未保存改动');
  assert.equal(sidecarStrokes(docPath).length, 1, 'original sidecar still holds the old annotation data');
  assert.equal(sha256(sidecarPath), modifiedSidecarHash, 'opening with ignore does not overwrite the sidecar');
  await closeWindowAndWait(app, win);
  ctx = null;
  assert.ok(!logs.some((l) => l.startsWith('[pageerror]')));

  mark('changed document fingerprint: still load overlays the old annotations');
  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  text = await clickOpenAndWaitForDialog(app, win);
  assert.match(text, /文档已变更，批注可能错位/);
  await clickModal(win, 'load');
  await waitDocLoaded(win);
  assert.ok(await sampleStrokePoint(win, keepStroke) > 20, 'old annotations overlay the changed document after explicit consent');
  ui = await surface(win);
  assert.equal(ui.pageCount, 6);
  assert.equal(ui.saveText, '无未保存改动');
  assert.equal(sha256(sidecarPath), modifiedSidecarHash, 'load does not rewrite the sidecar either');
  await closeWindowAndWait(app, win);
  ctx = null;

  mark('corrupt annotation file: cancel leaves the document closed, continue opens blank');
  const corrupt = '{ this is not valid annotation json';
  fs.writeFileSync(sidecarPath, corrupt, 'utf8');
  ctx = await launch(work.dataDir);
  ({ app, win, logs } = ctx);
  text = await clickOpenAndWaitForDialog(app, win);
  assert.match(text, /批注文件无法读取/);
  assert.match(text, /无法解析该文档的同名批注文件/);
  assert.deepEqual(await win.locator('#modalRoot [data-modal-value]').evaluateAll((els) => els.map((el) => el.getAttribute('data-modal-value'))), ['cancel', 'continue']);
  await clickModal(win, 'cancel');
  await win.waitForTimeout(400);
  ui = await surface(win);
  assert.equal(ui.statusFile, '未打开文档');
  assert.equal(ui.pageCount, 0);
  assert.equal(fs.readFileSync(sidecarPath, 'utf8'), corrupt, 'cancel leaves the corrupt file untouched');
  text = await clickOpenAndWaitForDialog(app, win);
  assert.match(text, /批注文件无法读取/);
  await clickModal(win, 'continue');
  await waitDocLoaded(win);
  ui = await surface(win);
  assert.equal(ui.pageCount, 6);
  assert.equal(ui.saveText, '无未保存改动');
  assert.equal(await sampleStrokePoint(win, keepStroke), 0, 'continue opens with a blank annotation layer');
  assert.equal(fs.readFileSync(sidecarPath, 'utf8'), corrupt, 'continue does not overwrite the corrupt sidecar before a save');
  await closeWindowAndWait(app, win);
  ctx = null;
  assert.ok(!logs.some((l) => l.startsWith('[pageerror]')));
  console.log('E2E DIALOGS PASS — SHA-256 mismatch prompt (ignore and still-load), corrupt-sidecar prompt (cancel and continue), no implicit overwrite. workdir=' + work.dir);
} catch (error) {
  console.error('E2E DIALOGS FAILED at phase: ' + phase);
  console.error(error?.stack || error);
  if (ctx) {
    try { console.error('SURFACE', JSON.stringify(await surface(ctx.win))); } catch {}
    try { console.error('MODAL', await ctx.win.locator('#modalRoot').innerText()); } catch {}
    console.error('LOGS', ctx.logs.join('\n'));
    await ctx.app.close().catch(() => {});
  }
  process.exitCode = 1;
}
