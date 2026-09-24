#!/usr/bin/env node
// Actual retained React GUI + audited outbox + native Chromium IDB.
// HTTP and auth are SYNTHETIC. This is not Next/GoTrue/PostgreSQL acceptance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const K = 'project-priority-v2', M = 'milestones';
const states = new Map(), receipts = new Map(), requests = [], errors = [], expectedResourceResponses = [], reports = [];
let principal = randomUUID(), networkFailure = false, authFailure = false, authNull = false, subscriptions = 0;
const identity = key => `${principal}:${key}`;
const current = key => states.get(identity(key)) ?? { key, value:null, state_revision:null, updated_at:null };
const remote = (key, value) => states.set(identity(key), { key, value, state_revision:randomUUID(), updated_at:new Date().toISOString() });
const syntheticAuth = `
const callbacks = new Set();
window.syntheticAuth = {
  emit(event, id) { for (const callback of callbacks) callback(event, id ? {user:{id}} : null); },
  count: () => callbacks.size,
};
export function getBrowserSupabase() { return {auth:{
  async getUser() { const r = await fetch('/synthetic/auth'); if (!r.ok) throw new Error('synthetic unavailable'); return r.json(); },
  onAuthStateChange(callback) { callbacks.add(callback); return {data:{subscription:{unsubscribe(){callbacks.delete(callback);}}}}; }
}}; }
`;
const built = await build({ stdin:{ contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import ProjectPriorityMatrix from './apps/web/components/ProjectPriorityMatrix.jsx';
import MilestoneView from './apps/web/components/MilestoneView.jsx';
const params = new URLSearchParams(location.search);
const Panel = params.get('panel') === 'milestone' ? MilestoneView : ProjectPriorityMatrix;
import Boundary, {useAppStateAccount} from './apps/web/components/AppStateAccountBoundary.jsx';
function Probe() { window.fixtureCapability = useAppStateAccount(); return null; }
window.lifecycleEvents = [];
// Parent-side ready() installs the probe after the application's lifecycle
// listener. A microtask from an earlier native listener runs before the next
// listener, so probing there would falsely inspect the pre-revocation DOM.
createRoot(document.getElementById('root')).render(<Boundary durable><Probe/><Panel accountScoped={false}/></Boundary>);
`, resolveDir:root, loader:'jsx' }, bundle:true, write:false, outfile:'fixture.js', format:'iife', platform:'browser', jsx:'automatic',
  loader:{ '.js':'jsx' }, define:{ 'process.env.NODE_ENV':'"development"', 'process.env.NEXT_PUBLIC_APP_STATE_DURABLE':'"on"', 'process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED':'"off"' },
  plugins:[{ name:'synthetic-auth-only', setup(build) {
    build.onResolve({ filter:/supabase\/client(?:\.js)?$/ }, () => ({ path:'synthetic-auth', namespace:'fixture' }));
    build.onLoad({ filter:/.*/, namespace:'fixture' }, () => ({ contents:syntheticAuth, loader:'js' }));
  } }],
});
const javascript = built.outputFiles.find(f => f.path.endsWith('.js')).text;
const css = built.outputFiles.find(f => f.path.endsWith('.css'))?.text || '';
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://synthetic.local');
  const send = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store', ...headers }); res.end(JSON.stringify(data)); };
  try {
    if (url.pathname === '/fixture.js') { res.writeHead(200, { 'Content-Type':'text/javascript' }); res.end(javascript); return; }
    if (url.pathname === '/fixture.css') { res.writeHead(200, { 'Content-Type':'text/css' }); res.end(css); return; }
    if (url.pathname === '/synthetic/auth') { subscriptions++; send(authFailure ? 503 : 200, { data:{ user:authNull ? null : { id:principal } }, error:null }); return; }
    if (url.pathname === '/away') { res.writeHead(200, { 'Content-Type':'text/html' }); res.end('<!doctype html><title>BFcache destination</title><p>Separate synthetic page</p>'); return; }
    if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (url.pathname !== '/api/app-state') {
      res.writeHead(200, { 'Content-Type':'text/html' });
      res.end(`<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Retained durable GUI — synthetic HTTP/auth</title><link rel="stylesheet" href="/fixture.css"><style>:root{--primary:#5dafb8;--text:#e8e6e1;--border:#334455;--font-display:system-ui}*{box-sizing:border-box}body{margin:0;background:#0c1521;color:#e8e6e1;font-family:system-ui}button,input,textarea,select{font:inherit}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid #5dafb8!important;outline-offset:2px}header{padding:12px;font-size:12px;color:#9badb7}</style><header>Synthetic HTTP/auth · real retained panels and native IndexedDB</header><div id="root"></div><script src="/fixture.js"></script></html>`); return;
    }
    const key = url.searchParams.get('key'), claimed = req.headers['x-pa-expected-principal'];
    assert.ok([K,M].includes(key)); assert.equal(req.headers['x-pa-state-protocol'],'cas-v2');
    if (claimed !== principal) { send(409, { error:'principal_changed' }); return; }
    const headers = data => ({ 'X-PA-Principal':principal, 'X-PA-State-Protocol':'cas-v2',
      ...(data.state_revision ? { ETag:`"${data.state_revision}"` } : {}),
      ...(data.operation_id ? { 'X-PA-Operation-ID':data.operation_id } : {}) });
    if (req.method === 'GET') { requests.push({ method:'GET', key, principal }); if (networkFailure) send(503,{error:'synthetic_offline'}); else send(200,current(key),headers(current(key))); return; }
    let body = ''; for await (const chunk of req) body += chunk;
    const operation = req.headers['x-pa-operation-id'], expected = req.headers['if-match'] ?? null;
    requests.push({ method:'PUT', key, principal, operation, expected, body });
    if (networkFailure) { send(503,{error:'synthetic_offline'}); return; }
    const receiptKey = `${principal}:${operation}`, signature = JSON.stringify({key,expected,body});
    const receipt = receipts.get(receiptKey);
    if (receipt) { assert.equal(receipt.signature,signature); send(receipt.status,{...receipt.data,replayed:true},headers(receipt.data)); return; }
    const state = current(key);
    if (expected ? expected !== `"${state.state_revision}"` : state.state_revision !== null) {
      const data = {error:'state_conflict',operation_id:operation,replayed:false}; receipts.set(receiptKey,{signature,data,status:412}); send(412,data); return;
    }
    remote(key, JSON.parse(body).value);
    const data = {...current(key),operation_id:operation,replayed:false}; receipts.set(receiptKey,{signature,data,status:200}); send(200,data,headers(data));
  } catch { send(500,{error:'synthetic_fixture_failure'}); }
});
let browser, profile, child;
let childClosed = Promise.resolve();
const wait = async (check, label) => {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); }
  throw Error('Timed out: ' + label);
};
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  profile = await mkdtemp(join(tmpdir(), 'pa-draft-native-'));
  // Owned native Chromium: no Playwright launch defaults or forced focus emulation.
  // Match Playwright's default sandbox policy only on ephemeral Linux CI.
  // All pages here are our loopback synthetic fixture, with a fresh owned profile.
  // Do not import Playwright launch defaults: focus emulation masks real hiding.
  const ciSandboxArgs = process.platform === 'linux' && process.env.CI === 'true' ? ['--no-sandbox'] : [];
  let startupError = null, browserStderr = '';
  child = spawn(chromium.executablePath(), ['--headless=new', ...ciSandboxArgs, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio:['ignore', 'ignore', 'pipe'] });
  // Register before any shutdown: exit can precede stdio close, and installing
  // an exit listener after kill can miss the event entirely.
  childClosed = new Promise(resolve => child.once('close', resolve));
  child.stderr.on('data', data => { browserStderr = (browserStderr + data.toString()).slice(-8192); });
  child.on('error', error => { startupError = error; });
  let port;
  await wait(async () => {
    if (startupError) throw startupError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Owned Chromium exited before DevTools startup: ' + (child.signalCode || child.exitCode) + '\n' + browserStderr);
    }
    try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; return /^\d+$/.test(port); }
    catch { return false; }
  }, 'owned Chromium DevToolsActivePort');
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults:true });
  const context = browser.contexts()[0];
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const ready = async key => {
    await wait(() => page.evaluate(key => window.fixtureCapability?.isCurrent() && window.fixtureCapability.getController(key)?.getSnapshot().ready, key), 'new verified controller ' + key);
    await page.evaluate(() => {
      if (window.lifecycleProbeInstalled) return;
      window.lifecycleProbeInstalled = true;
      for (const name of ['visibilitychange', 'pagehide', 'pageshow']) {
        (name === 'visibilitychange' ? document : window).addEventListener(name, event => {
          window.lifecycleEvents.push({name, trusted:event.isTrusted, persisted:event.persisted,
            visibility:document.visibilityState, hidden:document.querySelector('[data-app-state-private]')?.hidden ?? true,
            inert:document.querySelector('[data-app-state-private]')?.inert ?? true});
        });
      }
    });
  };
  const rows = key => page.evaluate(key => window.fixtureCapability.outbox.snapshot(key), key);
  remote(K, [{id:'proj-qinglvjian',title:'Original',status:'active',importanceManual:50,urgencyManual:35,stakeholders:[]}]);
  remote(M, [{id:'first',name:'Original milestone',date:'2027-01-01',status:'upcoming',note:'old'}]);
  await page.goto(base); await page.bringToFront(); await ready(K);
  const other = await context.newPage(); await other.goto(base + '/away'); await page.bringToFront(); await ready(K);
  async function hideResume(hiddenAction) {
    const epoch = await page.evaluate(() => { window.oldCapability = window.fixtureCapability; return window.oldCapability.epoch; });
    const proofs = subscriptions;
    await other.bringToFront();
    await wait(() => page.evaluate(() => document.visibilityState === 'hidden' && !window.fixtureCapability.isCurrent()), 'native hidden revocation');
    assert.equal(await page.evaluate(() => window.lifecycleEvents.some(e => e.name === 'visibilitychange' && e.trusted && e.visibility === 'hidden' && e.hidden && e.inert)), true);
    if (hiddenAction) await hiddenAction();
    await page.bringToFront(); await ready(K);
    assert.notEqual(await page.evaluate(() => window.fixtureCapability.epoch), epoch);
    assert.equal(await page.evaluate(() => window.oldCapability.isCurrent()), false);
    assert.ok(subscriptions > proofs, 'resume obtains fresh synthetic getUser proof');
  }
  await page.getByPlaceholder('输入项目名称').fill('Unsaved add');
  await hideResume();
  assert.equal(await page.getByPlaceholder('输入项目名称').inputValue(), 'Unsaved add');
  assert.equal((await rows(K)).operations.length, 0);
  await page.getByPlaceholder('输入项目名称').press('Escape');
  for (const index of [0,1]) {
    await page.getByRole('button', {name:'改名项目 Original',exact:true}).nth(index).click();
    assert.equal(await page.locator('textarea').evaluate(node => document.activeElement === node && node.selectionStart === 0 && node.selectionEnd === node.value.length), true);
    await page.locator('textarea').fill('Rename ' + index);
    await hideResume(); assert.equal(await page.locator('textarea').inputValue(), 'Rename ' + index);
    await page.locator('textarea').press('Escape');
  }
  for (const [suffix,value] of [['重要性','83'],['紧急性','71'],['下次复盘','2028-02-03']]) {
    await page.getByLabel('Original ' + suffix, {exact:true}).fill(value);
    await hideResume(); assert.equal(await page.getByLabel('Original ' + suffix, {exact:true}).inputValue(), value);
    assert.equal((await rows(K)).operations.length, 0);
    await page.getByLabel('Original ' + suffix, {exact:true}).press('Escape');
  }
  await page.getByRole('button', {name:'Landscape',exact:true}).click(); await ready(M);
  await page.getByRole('button', {name:'新建',exact:true}).click();
  await page.getByLabel('名称', {exact:true}).fill('Memory milestone');
  await page.getByLabel('目标日期', {exact:true}).fill('2028-03-04');
  await page.getByLabel('状态', {exact:true}).selectOption('active');
  await page.getByLabel('备注', {exact:true}).fill('All fields');
  await hideResume(); await ready(M);
  assert.equal(await page.getByLabel('名称', {exact:true}).inputValue(), 'Memory milestone');
  assert.equal(await page.getByLabel('目标日期', {exact:true}).inputValue(), '2028-03-04');
  assert.equal(await page.getByLabel('状态', {exact:true}).inputValue(), 'active');
  assert.equal(await page.getByLabel('备注', {exact:true}).inputValue(), 'All fields');
  assert.equal((await rows(M)).operations.length, 0);
  assert.equal(requests.filter(request => request.method === 'PUT').length, 0);
  await page.getByRole('button', {name:'取消',exact:true}).click();
  await page.getByRole('button', {name:'返回要事矩阵',exact:false}).click();
  await page.getByPlaceholder('输入项目名称').fill('Do not restore ABA');
  await hideResume(() => page.evaluate(({a,b}) => { window.syntheticAuth.emit('SIGNED_IN',b); window.syntheticAuth.emit('SIGNED_IN',a); }, {a:principal,b:randomUUID()}));
  assert.equal(await page.getByPlaceholder('输入项目名称').inputValue(), '');
  // Actual browser navigation, not dispatchEvent('pagehide'). BFcache is optional.
  await page.getByPlaceholder('输入项目名称').fill('BFcache draft');
  // An asynchronous Playwright binding can be frozen before delivery. Record
  // only non-private lifecycle booleans synchronously; no draft/auth data.
  await page.evaluate(() => window.addEventListener('pagehide', event => sessionStorage.setItem('__nativeDraftPagehide', JSON.stringify({trusted:event.isTrusted,persisted:event.persisted,
    hidden:document.querySelector('[data-app-state-private]')?.hidden ?? true,inert:document.querySelector('[data-app-state-private]')?.inert ?? true}))));
  await page.goto(base + '/away');
  const pagehide = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__nativeDraftPagehide')));
  assert.ok(pagehide, 'native pagehide recorded synchronously');
  assert.equal(pagehide.trusted && pagehide.hidden && pagehide.inert, true);
  await page.goBack({waitUntil:'commit'}); await ready(K);
  const persisted = await page.evaluate(() => window.lifecycleEvents.some(e => e.name === 'pageshow' && e.persisted));
  assert.equal(await page.getByPlaceholder('输入项目名称').inputValue(), persisted ? 'BFcache draft' : '');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({passed:true,nativeVisibility:true,nativePagehide:true,bfcacheRetained:persisted,
    limitation:persisted ? null : 'Browser reloaded history entry; BFcache recovery not claimed', auth:'synthetic',http:'synthetic',indexedDB:'native'}));
} catch (error) { console.error('Native draft recovery failed:', error.stack); process.exitCode = 1; }
finally {
  try {
    await browser?.close();
  } finally {
    let forceKill;
    try {
      if (child && child.exitCode === null && child.signalCode === null) {
        forceKill = setTimeout(() => child.kill('SIGKILL'), 3000);
        forceKill.unref();
        child.kill('SIGTERM');
      }
      // Closing the CDP connection alone does not prove the owned process and
      // its stderr have closed. Never resolve merely because SIGKILL was sent.
      await childClosed;
    } finally {
      clearTimeout(forceKill);
      server.close();
      // Chromium helpers can finish profile writes during shutdown. Retry only
      // Node's bounded transient-removal errors on this run's mkdtemp directory.
      // Exhaustion still rejects and fails CI; no cleanup error is swallowed.
      if (profile) await rm(profile, {recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  }
}
