import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { ROOT, RESULTS, sha256 } from './e2e-helpers.mjs';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  });
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(1000, () => req.destroy(new Error('timeout')));
  });
}
function appDataState() {
  const appData = process.env.APPDATA;
  const result = {};
  for (const name of ['WordAnnotator', 'word-annotator']) {
    const candidate = path.join(appData, name);
    result[name] = fs.existsSync(candidate) ? fs.readdirSync(candidate).slice(0, 10) : null;
  }
  return result;
}

const artifact = path.join(ROOT, 'release', 'WordAnnotator.exe');
assert.ok(fs.existsSync(artifact), 'release artifact exists');
const artifactSize = fs.statSync(artifact).size;
const artifactHash = sha256(artifact);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-portable-'));
const exe = path.join(dir, 'WordAnnotator.exe');
fs.copyFileSync(artifact, exe);
const beforeEntries = fs.readdirSync(dir);
assert.deepEqual(beforeEntries, ['WordAnnotator.exe']);
const beforeAppData = appDataState();
const port = await getFreePort();
const env = { ...process.env };
delete env.WORD_ANNOTATOR_DATA_DIR;
delete env.ELECTRON_RUN_AS_NODE;
let output = '';
let child = null;
let browser = null;
let page = null;
let phase = 'launch';
try {
  console.log('  ... launching portable exe from fresh dir: ' + dir + ' port=' + port);
  child = spawn(exe, ['--remote-debugging-port=' + port], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  child.stdout?.on('data', (c) => { output += String(c); });
  child.stderr?.on('data', (c) => { output += String(c); });
  child.on('exit', (code) => { output += '\n[portable launcher exit ' + code + ']'; });
  let version = null;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try { version = await getJson('http://127.0.0.1:' + port + '/json/version'); break; } catch { await sleep(300); }
  }
  assert.ok(version, 'portable app opened its remote debugging port; output=' + output.slice(-2000));
  phase = 'connect';
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
  let pages = [];
  const pageDeadline = Date.now() + 30000;
  while (Date.now() < pageDeadline) {
    pages = browser.contexts().flatMap((c) => c.pages());
    if (pages.length) break;
    await sleep(200);
  }
  assert.ok(pages.length > 0, 'packaged renderer page is present');
  page = pages.find((p) => p.url().includes('index.html')) ?? pages[0];
  await page.waitForSelector('#toolbar button[data-action="open"]', { timeout: 30000 });
  await page.waitForTimeout(1200);
  phase = 'assert packaged UI';
  const ui = await page.evaluate(() => ({
    title: document.title, url: location.href, hasApi: typeof window.wordApp === 'object',
    toolbarButtons: document.querySelectorAll('#toolbar button').length,
    statusFile: document.querySelector('#statusFilename')?.textContent,
    statusSave: document.querySelector('#statusSaveText')?.textContent,
    pageCount: document.querySelectorAll('.page-shell').length,
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    theme: document.documentElement.dataset.theme,
    overflowX: document.documentElement.scrollWidth > window.innerWidth,
  }));
  assert.equal(ui.hasApi, true);
  assert.equal(ui.statusFile, '未打开文档');
  assert.equal(ui.statusSave, '未打开');
  assert.equal(ui.pageCount, 0);
  assert.equal(ui.theme, 'light');
  assert.ok(ui.toolbarButtons >= 25, 'toolbar rendered in packaged build');
  assert.ok(ui.viewport.w >= 1200 && ui.viewport.h >= 700, 'packaged window has usable dimensions: ' + JSON.stringify(ui.viewport));
  assert.equal(ui.overflowX, false);
  console.log('  packaged UI: ' + JSON.stringify(ui));
  await page.screenshot({ path: path.join(RESULTS, 'portable-first-run.png') });
  phase = 'data dir';
  let dataOk = false;
  for (let i = 0; i < 30; i++) {
    if (fs.existsSync(path.join(dir, 'data', 'logs')) && fs.existsSync(path.join(dir, 'data', 'profile')) && fs.existsSync(path.join(dir, 'data', 'crashes'))) { dataOk = true; break; }
    await sleep(200);
  }
  assert.ok(dataOk, 'data/profile, data/logs and data/crashes created beside the exe');
  const logPath = path.join(dir, 'data', 'logs', 'WordAnnotator.log');
  assert.ok(fs.existsSync(logPath), 'log file exists');
  const log = fs.readFileSync(logPath, 'utf8');
  assert.match(log, /app starting version=1\.0\.0 packaged=true/);
  assert.ok(log.includes('dataRoot=' + path.join(dir, 'data')), 'dataRoot points beside the portable exe: ' + log);
  assert.ok(fs.readdirSync(path.join(dir, 'data', 'profile')).length > 0, 'profile has Electron state files');
  const afterEntries = fs.readdirSync(dir).sort();
  console.log('  entries beside exe: ' + JSON.stringify(afterEntries));
  assert.ok(afterEntries.includes('WordAnnotator.exe') && afterEntries.includes('data'));
  const afterAppData = appDataState();
  assert.deepEqual(afterAppData, beforeAppData, 'no %APPDATA% WordAnnotator folder was created or written');
  console.log('  %APPDATA% before=' + JSON.stringify(beforeAppData) + ' after=' + JSON.stringify(afterAppData));
  console.log('  log: ' + log.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 600));
  phase = 'close';
  await page.evaluate(() => { void window.wordApp.requestWindowClose(); }).catch(() => {});
  const exitDeadline = Date.now() + 15000;
  let portClosed = false;
  while (Date.now() < exitDeadline) {
    try { await getJson('http://127.0.0.1:' + port + '/json/version'); } catch { portClosed = true; break; }
    await sleep(250);
  }
  assert.ok(portClosed, 'app closed and its CDP port stopped');
  await browser.close().catch(() => {});
  browser = null;
  console.log('  artifact size=' + artifactSize + ' sha256=' + artifactHash);
  console.log('PORTABLE CHECK PASS — single-exe launch from a fresh writable folder, UI/toolbar rendered, data stored beside exe, no AppData footprint, clean close. workdir=' + dir);
} catch (error) {
  console.error('PORTABLE CHECK FAILED at ' + phase);
  console.error(error?.stack || error);
  console.error('OUTPUT', output.slice(-3000));
  if (page) { try { await page.screenshot({ path: path.join(RESULTS, 'portable-failure.png') }); } catch {} }
  if (child?.pid) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch {} }
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child && !child.killed) { try { child.kill(); } catch {} }
}
