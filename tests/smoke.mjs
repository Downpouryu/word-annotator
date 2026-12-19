import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-smoke-'));
fs.mkdirSync(path.join(root, 'test-results'), { recursive: true });
const logs = [];
let app;
try {
  app = await electron.launch({
    executablePath: electronPath,
    args: ['.'],
    cwd: root,
    env: { ...process.env, NODE_ENV: 'test', WORD_ANNOTATOR_DATA_DIR: dataDir },
    timeout: 60000,
  });
  app.process().stderr?.on('data', (chunk) => logs.push('[stderr] ' + chunk.toString()));
  app.process().stdout?.on('data', (chunk) => logs.push('[stdout] ' + chunk.toString()));
  const win = await app.firstWindow({ timeout: 30000 });
  win.on('console', (message) => logs.push('[console.' + message.type() + '] ' + message.text()));
  win.on('pageerror', (error) => logs.push('[pageerror] ' + error.message + '\n' + error.stack));
  await win.waitForLoadState('domcontentloaded');
  await win.waitForTimeout(1500);
  console.log('title=', await win.title());
  console.log('url=', win.url());
  console.log('viewport=', await win.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })));
  console.log('api=', await win.evaluate(() => typeof window.wordApp));
  console.log('toolbarButtons=', await win.locator('#toolbar button').count());
  console.log('minSizes=', await win.evaluate(() => {
    const els = Array.from(document.querySelectorAll('#toolbar button, #toolbar .custom-color, .title-btn')).filter((el) => el.getClientRects().length);
    return els.map((el) => { const r = el.getBoundingClientRect(); return { text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 20), w: Math.round(r.width), h: Math.round(r.height) }; }).filter((x) => x.h < 56 || x.w < 56);
  }));
  await win.screenshot({ path: path.join(root, 'test-results', 'smoke-empty.png') });
  console.log('dataDir=', dataDir, fs.readdirSync(dataDir));
  console.log(logs.join('\n'));
} catch (error) {
  console.error('SMOKE FAILED', error);
  console.error(logs.join('\n'));
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
}
