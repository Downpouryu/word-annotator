import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE = path.join(ROOT, 'fixtures', '教学示例.docx');
export const RESULTS = path.join(ROOT, 'test-results');

export function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function makeWorkdir(prefix = 'wa-e2e-') {
  fs.mkdirSync(RESULTS, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const docPath = path.join(dir, '教学示例.docx');
  fs.copyFileSync(FIXTURE, docPath);
  return { dir, dataDir: path.join(dir, 'data'), docPath };
}

export async function launch(dataDir) {
  const logs = [];
  const app = await electron.launch({
    executablePath: electronPath,
    args: ['.'],
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'test', WORD_ANNOTATOR_DATA_DIR: dataDir },
    timeout: 60000,
  });
  app.process().stderr?.on('data', (chunk) => logs.push('[stderr] ' + String(chunk).trim()));
  const win = await app.firstWindow({ timeout: 30000 });
  win.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') logs.push('[console.' + message.type() + '] ' + message.text());
  });
  win.on('pageerror', (error) => logs.push('[pageerror] ' + error.message));
  await win.waitForSelector('#toolbar button[data-action="open"]');
  await win.waitForTimeout(350);
  return { app, win, logs };
}

export async function stubOpenDialog(app, docPath) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, docPath);
}

export async function openDoc(app, win, docPath) {
  await stubOpenDialog(app, docPath);
  await win.locator('button[data-action="open"]').click();
  await win.waitForFunction(() => {
    const name = document.querySelector('#statusFilename')?.textContent;
    const overlay = document.querySelector('#loadingOverlay');
    return Boolean(name) && name !== '未打开文档' && document.querySelector('#statusFilename')?.getAttribute('title') && overlay?.classList.contains('hidden') && document.querySelectorAll('canvas.ink-live').length > 0;
  }, undefined, { timeout: 30000 });
  await win.waitForTimeout(500);
}

export async function save(win) {
  const saveButton = win.locator('button[data-action="save"]');
  if (await saveButton.isDisabled()) throw new Error('Save button is disabled');
  await saveButton.click();
  await win.waitForFunction(() => document.querySelector('#statusSaveText')?.textContent === '无未保存改动', undefined, { timeout: 10000 });
  await win.waitForTimeout(100);
}

export function readSidecar(docPath) {
  return JSON.parse(fs.readFileSync(docPath + '.annotations.json', 'utf8'));
}

export function sidecarStrokes(docPath) {
  const file = readSidecar(docPath);
  return file.pages.flatMap((page) => page.strokes.map((stroke) => ({ ...stroke, pageIndex: page.pageIndex })));
}

export async function clickModal(win, value) {
  await win.locator('#modalRoot [data-modal-value="' + value + '"]').click();
  await win.waitForFunction(() => document.querySelector('#modalRoot')?.classList.contains('hidden'), undefined, { timeout: 5000 });
  await win.waitForTimeout(80);
}

export async function waitModal(win) {
  await win.waitForSelector('#modalRoot .modal-card', { state: 'visible', timeout: 8000 });
  return await win.locator('#modalRoot .modal-card').innerText();
}

export async function closeWindowAndWait(app, win) {
  const closed = win.waitForEvent('close', { timeout: 12000 });
  const appClosed = app.waitForEvent('close', { timeout: 15000 });
  await win.locator('#winClose').click();
  await closed;
  await appClosed;
}

export async function sampleLayerAlpha(win, pageIndex, logicalX, logicalY, layer = 'ink-base') {
  return await win.evaluate(({ index, x, y, layer }) => {
    const shell = document.querySelector('.page-shell[data-page-index="' + index + '"]');
    const canvas = shell?.querySelector('canvas.' + layer) ?? document.querySelector('canvas.' + layer + '[data-page-index="' + index + '"]');
    if (!shell || !canvas) return -1;
    const lw = Number(shell.dataset.logicalWidth);
    const lh = Number(shell.dataset.logicalHeight);
    const px = Math.round((x / lw) * canvas.width);
    const py = Math.round((y / lh) * canvas.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return -2;
    const sx = Math.max(0, px - 2);
    const sy = Math.max(0, py - 2);
    const data = ctx.getImageData(sx, sy, 5, 5).data;
    let max = 0;
    for (let i = 3; i < data.length; i += 4) max = Math.max(max, data[i]);
    return max;
  }, { index: pageIndex, x: logicalX, y: logicalY, layer });
}

export async function sampleAlpha(win, pageIndex, logicalX, logicalY) {
  return await sampleLayerAlpha(win, pageIndex, logicalX, logicalY, 'ink-base');
}

/** Sample alpha at a stroke point using its stored logical coordinates. */
export async function sampleStrokePoint(win, stroke) {
  const point = stroke.points[Math.floor(stroke.points.length / 2)];
  return await sampleAlpha(win, stroke.pageIndex, point[0], point[1]);
}

export async function drawMouse(win, points) {
  await win.mouse.move(points[0][0], points[0][1]);
  await win.mouse.down();
  for (let i = 1; i < points.length; i++) {
    await win.mouse.move(points[i][0], points[i][1], { steps: 5 });
  }
  // A fixed sleep raced the renderer's delivery of the real mouse-up under load:
  // the input could still be queued when the caller checked the store. Wait for
  // the window-level pointerup that bubbles after the controller commits.
  await win.evaluate(() => {
    window.__e2eDrawMouseUp = false;
    window.addEventListener('pointerup', () => { window.__e2eDrawMouseUp = true; }, { once: true });
  });
  await win.mouse.up();
  await win.waitForFunction(() => window.__e2eDrawMouseUp === true, null, { timeout: 3000 });
  await win.waitForTimeout(40);
}

export async function setWidth(win, width) {
  await win.locator('#widthSlider').evaluate((element, value) => {
    const slider = element;
    slider.value = String(value);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, width);
  await win.waitForTimeout(40);
}

export async function pickColor(win, color) {
  await win.locator('[data-color="' + color + '"]').click();
  await win.waitForTimeout(40);
}

export async function surface(win) {
  return await win.evaluate(() => ({
    title: document.title,
    statusFile: document.querySelector('#statusFilename')?.textContent,
    statusPage: document.querySelector('#statusPage')?.textContent,
    statusZoom: document.querySelector('#statusZoom')?.textContent,
    saveText: document.querySelector('#statusSaveText')?.textContent,
    dirty: document.querySelector('#statusSave')?.classList.contains('is-dirty'),
    theme: document.documentElement.dataset.theme,
    fullscreen: document.documentElement.dataset.fullscreen,
    zoom: document.querySelector('#zoomValue')?.textContent,
    widthLabel: document.querySelector('#widthValue')?.textContent,
    modalHidden: document.querySelector('#modalRoot')?.classList.contains('hidden'),
    disabled: {
      save: document.querySelector('button[data-action="save"]')?.disabled,
      undo: document.querySelector('button[data-action="undo"]')?.disabled,
      redo: document.querySelector('button[data-action="redo"]')?.disabled,
      clear: document.querySelector('button[data-action="clear"]')?.disabled,
      zoomOut: document.querySelector('button[data-action="zoom-out"]')?.disabled,
      zoomIn: document.querySelector('button[data-action="zoom-in"]')?.disabled,
    },
    scrollTop: Math.round(document.querySelector('#viewport')?.scrollTop ?? -1),
    scrollLeft: Math.round(document.querySelector('#viewport')?.scrollLeft ?? -1),
    pageCount: document.querySelectorAll('.page-shell').length,
    loadedPages: Array.from(document.querySelectorAll('canvas.ink-live')).map((c) => Number(c.dataset.pageIndex)).sort((a, b) => a - b),
  }));
}
