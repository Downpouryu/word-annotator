import assert from 'node:assert/strict';
import path from 'node:path';
import { makeWorkdir, launch, openDoc, surface, closeWindowAndWait, RESULTS } from './e2e-helpers.mjs';
const work = makeWorkdir('wa-fullscreen-');
let ctx=null;
try {
  ctx=await launch(work.dataDir); const {app,win,logs}=ctx;
  await openDoc(app,win,work.docPath);
  const before=await surface(win);
  await win.locator('button[data-action="fullscreen"]').click();
  await win.waitForFunction(() => document.documentElement.dataset.fullscreen === 'true', undefined, {timeout:8000});
  await win.waitForTimeout(500);
  const fsState=await win.evaluate(() => ({
    data: document.documentElement.dataset.fullscreen,
    label: document.querySelector('button[data-action="fullscreen"]')?.innerText,
    titlebarDisplay: getComputedStyle(document.querySelector('#titlebar')).display,
    titlebarRect: (()=>{const r=document.querySelector('#titlebar').getBoundingClientRect(); return {w:r.width,h:r.height,top:r.top};})(),
    viewport: {w:window.innerWidth,h:window.innerHeight},
    guard: Array.from(document.querySelectorAll('.edge-guard')).map(el=>getComputedStyle(el).pointerEvents),
  }));
  console.log('fullscreen state', JSON.stringify(fsState));
  assert.equal(fsState.data,'true'); assert.match(fsState.label,/退出全屏/); assert.equal(fsState.titlebarDisplay,'none');
  await win.screenshot({path:path.join(RESULTS,'e2e-fullscreen.png')});
  await win.locator('button[data-action="fullscreen"]').click();
  await win.waitForFunction(() => document.documentElement.dataset.fullscreen === 'false', undefined, {timeout:8000});
  await win.waitForTimeout(500);
  const back=await win.evaluate(() => ({data: document.documentElement.dataset.fullscreen, label: document.querySelector('button[data-action="fullscreen"]')?.innerText, titlebarDisplay:getComputedStyle(document.querySelector('#titlebar')).display, vw:window.innerWidth, vh:window.innerHeight}));
  console.log('restored state', JSON.stringify(back));
  assert.equal(back.data,'false'); assert.match(back.label,/全屏/); assert.notEqual(back.titlebarDisplay,'none');
  await closeWindowAndWait(app,win); ctx=null;
  assert.ok(!logs.some(l=>l.startsWith('[pageerror]')), logs.join('\n'));
  console.log('E2E WINDOW PASS — fullscreen enter/exit, titlebar hide/restore and button label.');
} catch(e){ console.error(e); if(ctx){try{await ctx.win.screenshot({path:path.join(RESULTS,'e2e-fullscreen-failure.png')});}catch{} console.error(ctx.logs.join('\n')); await ctx.app.close().catch(()=>{});} process.exitCode=1; }
