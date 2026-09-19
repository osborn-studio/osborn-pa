#!/usr/bin/env node
// Actual retained React GUI + audited outbox + native Chromium IDB.
// HTTP and auth are SYNTHETIC. This is not Next/GoTrue/PostgreSQL acceptance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const evidence = process.env.APP_STATE_DURABLE_GUI_EVIDENCE;
const K = 'project-priority-v2', M = 'milestones';
const states = new Map(), receipts = new Map(), requests = [], errors = [], expectedResourceResponses = [], reports = [];
const checkpoints = [];
let heldRead;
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
window.addEventListener('pageshow', event => {
  const records = JSON.parse(sessionStorage.getItem('synthetic-page-restores') || '[]');
  records.push({persisted:event.persisted, navigation:performance.getEntriesByType('navigation')[0]?.type});
  sessionStorage.setItem('synthetic-page-restores', JSON.stringify(records));
});
createRoot(document.getElementById('root')).render(<Panel accountScoped={false} />);
`, resolveDir:root, loader:'jsx' }, bundle:true, write:false, outfile:'fixture.js', format:'iife', platform:'browser', jsx:'automatic',
  loader:{ '.js':'jsx' }, define:{ 'process.env.NODE_ENV':'"development"', 'process.env.NEXT_PUBLIC_APP_STATE_DURABLE':'"on"', 'process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED':'"off"' },
  plugins:[{ name:'synthetic-auth-only', setup(build) {
    build.onResolve({ filter:/supabase\/client(?:\.js)?$/ }, () => ({ path:'synthetic-auth', namespace:'fixture' }));
    build.onLoad({ filter:/.*/, namespace:'fixture' }, () => ({ contents:syntheticAuth, loader:'js' }));
  } }, { name:'observe-rendered-durable-state', setup(build) {
    // Read-only observation of the real hook after React commits. No controller,
    // outbox, timers, leases or submit callbacks are replaced.
    build.onResolve({ filter:/use-durable-app-state(?:\.js)?$/ }, args => args.namespace === 'gui-observer'
      ? undefined : { path:'durable-hook', namespace:'gui-observer' });
    build.onLoad({ filter:/.*/, namespace:'gui-observer' }, () => ({ resolveDir:root, loader:'js', contents:`
import {useLayoutEffect} from 'react';
import {useDurableAppState as realHook} from './apps/web/lib/use-durable-app-state.js';
export function useDurableAppState(account, key) {
  const result = realHook(account, key);
  useLayoutEffect(() => {
    const snapshots = window.guiSnapshots ??= {};
    snapshots[key] = result.state;
    return () => { if (snapshots[key] === result.state) delete snapshots[key]; };
  }, [key, result.state]);
  return result;
}` }));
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
    if (req.method === 'GET') {
      const data = structuredClone(current(key));
      const record = { method:'GET', key, principal, revision:data.state_revision, delivered:false };
      requests.push(record);
      const gate = heldRead;
      if (gate && gate.key === key && gate.principal === principal) {
        heldRead = undefined; gate.arrive(); await gate.released;
      }
      if (networkFailure) send(503,{error:'synthetic_offline'});
      else { send(200,data,headers(data)); record.delivered = true; }
      return;
    }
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
let context, profile, activePage, activeScenario;
const puts = key => requests.filter(r => r.method === 'PUT' && r.principal === principal && r.key === key);
const text = (page, value) => page.getByText(value,{exact:false}).first();
async function waitText(page, value) { await text(page,value).waitFor(); }
async function ready(page, kind) {
  await page.getByRole('button',{name:kind === 'matrix' ? '添加' : '新建',exact:true}).waitFor();
  await page.waitForFunction(kind => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === (kind === 'matrix' ? '添加' : '新建'));
    return button && !button.disabled;
  },kind);
}
async function add(page,kind,name,status='upcoming') {
  if (kind === 'matrix') { await page.getByPlaceholder('输入项目名称').fill(name); await page.getByRole('button',{name:'添加',exact:true}).click(); }
  else {
    await page.getByRole('button',{name:'新建',exact:true}).click(); await page.getByPlaceholder('里程碑名称').fill(name);
    await page.getByLabel('目标日期',{exact:true}).fill('2027-02-03'); await page.getByPlaceholder('可选备注').fill('完整保留的备注');
    await page.getByLabel('状态',{exact:true}).selectOption(status);
    await page.getByRole('button',{name:'保存',exact:true}).click();
  }
}
function holdNextRead(key) {
  assert.equal(heldRead,undefined);
  const gate = {key,principal};
  gate.arrived = new Promise(resolve => { gate.arrive = resolve; });
  gate.released = new Promise(resolve => { gate.release = resolve; });
  heldRead = gate;
  return gate;
}
async function readArrived(gate) {
  let timer;
  try { await Promise.race([gate.arrived,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('Synthetic GET checkpoint not reached')),10_000);
  })]); } finally { clearTimeout(timer); }
}
async function currentCloud(page,key) {
  const revision=current(key).state_revision;
  await page.waitForFunction(({key,revision})=>{
    const state=window.guiSnapshots?.[key];
    return state?.ready && !state.busy && state.cloudFresh && state.cloud?.state_revision===revision;
  },{key,revision});
  const {metadata}=await localSnapshot(page,key);
  assert.equal(metadata.cloud.state_revision,revision);
  await page.waitForFunction(({key,generation})=>window.guiSnapshots?.[key]?.generation===generation,{key,generation:metadata.generation});
}
async function beginDrag(page) {
  await page.getByLabel('项目重要性紧急性矩阵',{exact:true}).scrollIntoViewIfNeeded();
  const box=await page.getByRole('button',{name:'移动项目 青绿间改名',exact:true}).boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x+box.width-8,box.y+box.height-6);await page.mouse.down();
  await page.mouse.move(box.x+box.width+28,box.y+box.height+24,{steps:8});
}
async function committed(page,key,before,operationId) {
  const handle = await page.waitForFunction(({key,before,operationId}) => {
    const state = window.guiSnapshots?.[key];
    const id = state?.lastCommittedOperationId;
    return !state?.busy && !state?.recovery && id && !before.includes(id)
      && (!operationId || id === operationId) && state.operations.some(row => row.operationId === id) && id;
  },{key,before,operationId});
  const id = await handle.jsonValue(); await handle.dispose();
  const rows = await localRows(page,key);
  assert.deepEqual(rows.filter(row=>!before.includes(row.operationId)).map(row=>row.operationId),[id], 'Exactly this action committed');
  return id;
}
async function acknowledged(page,key,operationId) {
  assert.ok(operationId,'Success requires an identified local operation');
  // A crashed page can leave the audited core's full 30s lease. Acceptance
  // requires eventual ACK with the same ID, not an artificially shortened lease.
  await page.waitForFunction(({key,operationId}) => {
    const state = window.guiSnapshots?.[key];
    const row = state?.operations.find(row=>row.operationId === operationId);
    return !state?.busy && !state?.recovery && state?.status === 'acknowledged' && state.cloudFresh
      && row?.status === 'acknowledged' && row.receipt?.operation_id === operationId
      && state.cloud?.state_revision === row.receipt.state_revision;
  },{key,operationId},{timeout:45_000});
  const {rows,metadata} = await localSnapshot(page,key);
  const row = rows.find(row=>row.operationId === operationId);
  assert.equal(row.status,'acknowledged'); assert.equal(row.receipt.operation_id,operationId);
  assert.deepEqual(metadata.cloud.value,row.value);
  assert.equal(metadata.cloud.state_revision,row.receipt.state_revision);
  const putIndex = requests.findLastIndex(r=>r.method === 'PUT' && r.principal === principal && r.key === key && r.operation === operationId);
  assert.ok(putIndex >= 0);
  assert.ok(requests.slice(putIndex+1).some(r=>r.method === 'GET' && r.principal === principal && r.key === key
    && r.delivered && r.revision === row.receipt.state_revision),'Own PUT followed by corresponding current-cloud GET');
  await text(page,'云端已确认，已读取当前云端').waitFor({ timeout:45_000 });
  return row;
}
async function successful(page,key,action,operationId) {
  const before = (await localRows(page,key)).map(row=>row.operationId);
  await action();
  const id = await committed(page,key,before,operationId);
  return acknowledged(page,key,id);
}
async function localAction(page,key,action) {
  const before=(await localRows(page,key)).map(row=>row.operationId);
  await action();return committed(page,key,before);
}
async function localRows(page,key) {
  return (await localSnapshot(page,key)).rows;
}
async function localSnapshot(page,key) {
  return page.evaluate(async ({principal,key}) => {
    const db = await new Promise((resolve,reject) => {const request=indexedDB.open('osborn_pa_app_state_outbox_v1:'+principal);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    try {return await new Promise((resolve,reject)=>{
      const tx=db.transaction(['operations','metadata']);
      const rows=tx.objectStore('operations').index('key').getAll(key), metadata=tx.objectStore('metadata').get(key);
      tx.oncomplete=()=>resolve({rows:rows.result,metadata:metadata.result});
      tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);
    });}
    finally {db.close();}
  },{principal,key});
}
async function sentinels(page, seed=false) {
  return page.evaluate(async seed => {
    if(seed) {localStorage.setItem('tidecal:project-priority-v2','synthetic-old-matrix');localStorage.setItem('humaner_milestones','synthetic-old-milestones');}
    const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('synthetic-old-global',1);req.onupgradeneeded=()=>req.result.createObjectStore('old');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
    if(seed) await new Promise((resolve,reject)=>{const tx=db.transaction('old','readwrite');tx.objectStore('old').put('untouched','sentinel');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
    const value=await new Promise(resolve=>{const req=db.transaction('old').objectStore('old').get('sentinel');req.onsuccess=()=>resolve(req.result);});db.close();
    return [localStorage.getItem('tidecal:project-priority-v2'),localStorage.getItem('humaner_milestones'),value];
  },seed);
}
async function screenshot(page,label) { if(evidence) {await mkdir(evidence,{recursive:true});await page.screenshot({path:join(evidence,label+'.png'),fullPage:true});} }
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const origin=`http://127.0.0.1:${server.address().port}`;
  for(const width of [1440,390]) for(const kind of ['matrix','milestone']) {
    const key=kind==='matrix'?K:M; principal=randomUUID();networkFailure=false;authFailure=false;
    profile=await mkdtemp(join(tmpdir(),'pa-durable-gui-'));
    context=await chromium.launchPersistentContext(profile,{headless:true,viewport:{width,height:1000}});
    const page=context.pages()[0]??await context.newPage();
    page.on('pageerror',error=>errors.push({kind,width,type:'pageerror',message:error.message}));
    page.on('console',message=>{
      if(message.type()!=='error') return;
      const expected=message.text().startsWith('Failed to load resource') && message.text().match(/status of (409|412|503)\b/);
      if(expected) expectedResourceResponses.push({kind,width,status:Number(expected[1])});
      else errors.push({kind,width,type:'console',message:message.text()});
    });
    const url=`${origin}/?panel=${kind}`; activePage=page; activeScenario={width,kind,key};
    await page.goto(url);await ready(page,kind);assert.equal(puts(key).length,0);assert.deepEqual(await localRows(page,key),[]);
    const sentinel=await sentinels(page,true);
    await successful(page,key,()=>add(page,kind,'首次提交'));await page.reload();await ready(page,kind);await waitText(page,'首次提交');
    // Native abort: the request may succeed, but transaction does not commit.
    await page.evaluate(()=>{const original=IDBObjectStore.prototype.add;let once=true;IDBObjectStore.prototype.add=function(...args){const request=original.apply(this,args);if(this.name==='operations'&&once){once=false;window.abortedSubmission=structuredClone(args[0]);this.transaction.abort();}return request;};});
    const before=(await localRows(page,key)).length;await add(page,kind,'事务失败后保留','active');await waitText(page,'本机保存失败');
    assert.equal((await localRows(page,key)).length,before);
    assert.equal(await page.getByPlaceholder(kind==='matrix'?'输入项目名称':'里程碑名称').inputValue(),'事务失败后保留');
    const captured=await page.evaluate(()=>window.abortedSubmission);
    const retryBefore=(await localRows(page,key)).map(row=>row.operationId);
    if(kind==='milestone') {
      const modal=page.getByRole('dialog',{name:'新建里程碑',exact:true});
      assert.equal(await modal.getByLabel('目标日期',{exact:true}).inputValue(),'2027-02-03');
      assert.equal(await modal.getByPlaceholder('可选备注').inputValue(),'完整保留的备注');
      assert.equal(await modal.getByLabel('状态',{exact:true}).inputValue(),'active');
      for(const field of await modal.locator('input,select').all()) assert.equal(await field.isDisabled(),true);
      // Real pointer hit-testing: retry must be inside the covering dialog.
      const retry=modal.getByRole('button',{name:'重试本机保存（原提交）',exact:true});
      await retry.focus();await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.textContent),'取消');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.textContent),'重试本机保存（原提交）');
      await retry.click();
      await modal.waitFor({state:'hidden'});
    } else await page.getByRole('button',{name:'重试本机保存',exact:true}).click();
    await acknowledged(page,key,await committed(page,key,retryBefore,captured.operationId));
    const retried=(await localRows(page,key)).find(row=>row.operationId===captured.operationId);
    assert.ok(retried);assert.deepEqual(retried.value,captured.value);
    assert.equal(retried.observedGeneration,captured.observedGeneration);assert.equal(retried.expectedRevision,captured.expectedRevision);
    // Already-verified page can commit during synthetic service failure.
    networkFailure=true;
    const failedPut=page.waitForResponse(response=>response.url().includes('/api/app-state?key='+key) && response.request().method()==='PUT' && response.status()===503);
    const pendingId=await localAction(page,key,()=>add(page,kind,'网络中断候选'));
    await waitText(page,'本机已保存');await failedPut;
    await page.reload();await waitText(page,'网络中断候选');
    assert.ok((await localRows(page,key)).some(row=>row.value.some(item=>(item.title||item.name)==='网络中断候选')));
    const retryIds=puts(key).filter(r=>r.body.includes('网络中断候选')).map(r=>r.operation);assert.equal(new Set(retryIds).size,1);
    assert.equal((await localRows(page,key)).find(row=>!['acknowledged','resolved'].includes(row.status)).operationId,pendingId);
    networkFailure=false;await page.getByRole('button',{name:'重新核查',exact:true}).click();await acknowledged(page,key,pendingId);
    assert.equal((await localRows(page,key)).find(row=>row.operationId===pendingId).status,'acknowledged');
    assert.equal(new Set(puts(key).filter(r=>r.body.includes('网络中断候选')).map(r=>r.operation)).size,1);
    // Preserve a typed form across same-account SIGNED_IN; auth is fetched again.
    if(kind==='milestone') await page.getByRole('button',{name:'新建',exact:true}).click();
    const draft=page.getByPlaceholder(kind==='matrix'?'输入项目名称':'里程碑名称');await draft.fill('未提交草稿');
    const previousAuth=subscriptions;
    const verifiedAgain=page.waitForResponse(response=>response.url().endsWith('/synthetic/auth') && response.status()===200);
    await page.evaluate(id=>syntheticAuth.emit('SIGNED_IN',id),principal);await verifiedAgain;
    assert.ok(subscriptions>previousAuth);assert.equal(await draft.inputValue(),'未提交草稿');
    if(kind==='milestone') await page.getByRole('button',{name:'取消',exact:true}).click();else await draft.fill('');
    // Two complete local candidates, both affected by an explicit decision.
    remote(key,[]);
    const firstConflict=await localAction(page,key,()=>add(page,kind,'冲突候选一'));
    await waitText(page,'需要处理冲突');
    assert.equal((await localRows(page,key)).find(row=>row.operationId===firstConflict).reason,'STATE_CONFLICT');
    await localAction(page,key,()=>add(page,kind,'冲突候选二'));
    await page.getByRole('button',{name:'处理冲突',exact:true}).click();await waitText(page,'本次影响全部 2 份本机候选');
    let dialog=page.getByRole('dialog',{name:'处理冲突',exact:true});
    assert.equal(await dialog.getByRole('radio').count(),2);assert.equal(await dialog.getByRole('radio',{checked:true}).count(),0);
    await dialog.getByText('空列表（0 项）',{exact:true}).waitFor();await screenshot(page,`${width}-${kind}-conflict`);
    await page.keyboard.press('Escape');await page.getByRole('button',{name:'处理冲突',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'处理冲突');
    await page.keyboard.press('Enter');await waitText(page,'本次影响全部 2 份本机候选');
    await dialog.getByRole('button',{name:'采用云端',exact:true}).click();await dialog.waitFor({state:'hidden'});
    assert.deepEqual(current(key).value,[]);await page.reload();await ready(page,kind);
    await page.getByRole('button',{name:'处理历史',exact:true}).click();await waitText(page,'采用云端 · 影响 2 份候选');
    await screenshot(page,`${width}-${kind}-history`);await page.keyboard.press('Escape');
    // Local decision uses the displayed cloud revision, even if remote changes later.
    remote(key,[kind==='matrix'?{id:'remote',title:'云端新增',status:'active',importanceManual:50,urgencyManual:30,stakeholders:[]}:{id:'remote',name:'云端新增',date:'2027-01-01',status:'active',note:''}]);
    await localAction(page,key,()=>add(page,kind,'保留本机选择'));await waitText(page,'需要处理冲突');await page.getByRole('button',{name:'处理冲突',exact:true}).click();
    await waitText(page,'本次影响全部 1 份本机候选');dialog=page.getByRole('dialog',{name:'处理冲突',exact:true});await dialog.getByRole('radio').check();
    const displayedRevision=current(key).state_revision;remote(key,[]);
    await dialog.getByRole('button',{name:'保留本机并重新提交',exact:true}).click();await dialog.waitFor({state:'hidden'});await waitText(page,'需要处理冲突');
    const replacement=(await localRows(page,key)).at(-1);assert.equal(replacement.expectedRevision,displayedRevision);assert.equal(replacement.status,'conflict');
    await page.getByRole('button',{name:'处理历史',exact:true}).click();await waitText(page,'保留本机并重新提交 · 影响 1 份候选');await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'处理冲突',exact:true}).click();await waitText(page,'本次影响全部 1 份本机候选');await page.getByRole('button',{name:'采用云端',exact:true}).click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    if(kind==='milestone') {
      await successful(page,key,()=>add(page,kind,'最后一项'));
      await successful(page,key,()=>page.getByTitle('切换状态',{exact:true}).click());
      await page.getByRole('button',{name:'🔥 进行中',exact:true}).click();await waitText(page,'最后一项');
      await page.getByRole('button',{name:'全部',exact:true}).click();await successful(page,key,()=>page.getByTitle('删除',{exact:true}).click());
      assert.deepEqual(current(key).value,[]);await page.reload();await ready(page,kind);await waitText(page,'还没有里程碑');
    } else {
      // Retained table, numeric/date editor, selection, splitter, drag and Landscape.
      remote(key,[{id:'proj-qinglvjian',title:'青绿间',status:'active',importanceManual:50,urgencyManual:35,stakeholders:[],nextReviewAt:''}]);
      await page.getByRole('button',{name:'重新核查',exact:true}).click();await currentCloud(page,key);await waitText(page,'青绿间');
      await page.getByRole('button',{name:'改名项目 青绿间',exact:true}).first().click();
      await successful(page,key,async()=>{await page.getByRole('textbox',{name:'改名项目 青绿间',exact:true}).fill('青绿间改名');await page.keyboard.press('Enter');});
      await successful(page,key,async()=>{await page.getByLabel('青绿间改名 重要性',{exact:true}).fill('75');await page.keyboard.press('Tab');});
      // Deterministic before-blur checkpoint: a dirty date still shows the
      // previous operation's ACK. A Tab is not proof of blur in native date UI.
      const dateBefore=(await localRows(page,key)).map(row=>row.operationId);
      await page.getByLabel('青绿间改名 下次复盘',{exact:true}).fill('2027-03-04');
      await text(page,'云端已确认，已读取当前云端').waitFor(); // the old acceptance predicate
      assert.deepEqual((await localRows(page,key)).map(row=>row.operationId),dateBefore);
      assert.equal(current(key).value[0].nextReviewAt,'');
      checkpoints.push({width,kind,checkpoint:'prior ACK accepted dirty date before commit',newOperations:0});
      const readGate=holdNextRead(key);
      try {
        // Enter is the component's explicit commit event on every platform.
        await page.keyboard.press('Enter');
        const dateId=await committed(page,key,dateBefore);
        await readArrived(readGate);
        const dateRow=(await localRows(page,key)).find(row=>row.operationId===dateId);
        assert.equal(dateRow.status,'acknowledged');
        assert.equal(dateRow.value[0].nextReviewAt,'2027-03-04');
        assert.notEqual((await localSnapshot(page,key)).metadata.cloud.state_revision,dateRow.receipt.state_revision);
        let completed=false;
        const ownAck=acknowledged(page,key,dateId).then(row=>{completed=true;return row;});
        try {
          // Observe a browser event checkpoint, not a timing delay. No own read
          // can settle while its synthetic response is explicitly held.
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
          assert.equal(completed,false);
          checkpoints.push({width,kind,checkpoint:'own receipt committed; own current read still held'});
        } finally { readGate.release();await ownAck; }
      } finally { readGate.release(); }
      await page.getByRole('button',{name:'按重要性从高到低排序',exact:true}).click();
      const count=(await localRows(page,key)).length;
      const dragged=await successful(page,key,async()=>{await beginDrag(page);await page.mouse.up();});
      assert.equal((await localRows(page,key)).length,count+1);
      assert.equal(dragged.value[0].nextReviewAt,'2027-03-04');
      assert.notDeepEqual([dragged.value[0].importanceManual,dragged.value[0].urgencyManual],[75,35]);
      if(width===1440) {const splitter=page.getByRole('button',{name:'调整表格和坐标系宽度'});await splitter.focus();await page.keyboard.press('ArrowRight');}
      await page.getByRole('button',{name:'Landscape',exact:true}).click();await page.getByText('青绿间 Landscape',{exact:true}).waitFor();await ready(page,'milestone');
      assert.equal(await page.evaluate(()=>syntheticAuth.count()),1);await screenshot(page,`${width}-${kind}-landscape`);
      await page.getByRole('button',{name:'返回要事矩阵',exact:false}).click();await successful(page,key,()=>page.getByRole('button',{name:'归档 青绿间改名',exact:true}).click());
      // Separate genuine stale-drag case. Leave its candidate unresolved; never
      // rebase/resolve a failed drag just to make the successful case pass.
      remote(key,current(key).value.map(item=>({...item,status:'active'})));
      await page.getByRole('button',{name:'重新核查',exact:true}).click();await currentCloud(page,key);
      const staleBefore=await localSnapshot(page,key), putCount=puts(key).length;
      remote(key,current(key).value.map(item=>({...item,urgencyManual:90})));
      const staleGate=holdNextRead(key);
      try {
        await page.getByRole('button',{name:'重新核查',exact:true}).click();await readArrived(staleGate);
        await beginDrag(page);
        staleGate.release();await currentCloud(page,key);
        assert.ok((await localSnapshot(page,key)).metadata.generation>staleBefore.metadata.generation);
        await page.mouse.up();
        const staleId=await committed(page,key,staleBefore.rows.map(row=>row.operationId));
        await waitText(page,'需要处理冲突');
        const stale=(await localRows(page,key)).find(row=>row.operationId===staleId);
        assert.equal(stale.status,'conflict');assert.equal(stale.reason,'LOCAL_GENERATION_CONFLICT');
        assert.equal(stale.observedGeneration,staleBefore.metadata.generation);
        assert.equal(stale.expectedRevision,staleBefore.metadata.cloud.state_revision);
        assert.equal(stale.attempts,0);assert.equal(stale.resolution,undefined);assert.equal(puts(key).length,putCount);
        assert.equal(stale.value[0].nextReviewAt,'2027-03-04');
        assert.notDeepEqual(stale.value,current(key).value);
        await page.reload();await ready(page,kind);await waitText(page,'需要处理冲突');
        assert.deepEqual((await localRows(page,key)).find(row=>row.operationId===staleId),stale);
        assert.equal(puts(key).length,putCount);
        checkpoints.push({width,kind,checkpoint:'read during drag preserves stale candidate without PUT'});
      } finally { staleGate.release(); }
    }
    assert.deepEqual(await sentinels(page),sentinel);
    await screenshot(page,`${width}-${kind}-retained`);
    // A -> B -> A: callback itself must remove authority, before any SDK await.
    const oldPrincipal=principal;principal=randomUUID();
    await page.evaluate(id=>syntheticAuth.emit('SIGNED_IN',id),principal);await ready(page,kind);assert.equal(await page.evaluate(()=>syntheticAuth.count()),1);
    principal=oldPrincipal;await page.evaluate(id=>syntheticAuth.emit('SIGNED_IN',id),principal);await ready(page,kind);
    // Live getUser mismatch/null WITHOUT any auth SDK event must revoke DOM.
    principal=randomUUID();await page.getByRole('button',{name:'重新核查',exact:true}).click();
    await waitText(page,'无法验证登录身份');
    assert.equal(await page.locator('[data-app-state-private]:visible').count(),0);
    principal=oldPrincipal;await page.getByRole('button',{name:'重试身份验证',exact:true}).click();await ready(page,kind);
    authNull=true;await page.getByRole('button',{name:'重新核查',exact:true}).click();await waitText(page,'请先登录');
    assert.equal(await page.locator('[data-app-state-private]:visible').count(),0);
    authNull=false;await page.getByRole('button',{name:'重试身份验证',exact:true}).click();await ready(page,kind);
    // Offline cold auth never renders business actions. Local DB is untouched.
    const storedCount=(await localRows(page,key)).length;authFailure=true;await page.reload();await waitText(page,'无法验证登录身份');
    assert.equal(await page.getByRole('button',{name:kind==='matrix'?'添加':'新建',exact:true}).count(),0);
    authFailure=false;await page.getByRole('button',{name:'重试身份验证',exact:true}).click();await ready(page,kind);assert.equal((await localRows(page,key)).length,storedCount);
    // Real navigation only. A synthetic PageTransitionEvent is never BFcache proof.
    await page.goto(origin+'/away');await page.goBack();await ready(page,kind);
    const restores=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('synthetic-page-restores')||'[]'));
    reports.push({width,panel:kind,nativeIDB:true,syntheticHTTPAuth:true,bfcache:restores.some(r=>r.persisted)?'real persisted restore recorded':'NOT ACCEPTED: environment did not restore a persisted page',restores});
    await context.close();context=null;await rm(profile,{recursive:true,force:true});profile=null;
  }
  assert.deepEqual(errors,[],'Unexpected console/page errors');
  const result={fixture:'actual retained GUI; synthetic HTTP/auth; native Chromium IDB',reports,checkpoints,errors,expectedResourceResponses,actualNextGoTruePostgreSQL:'NOT RUN — parent gate',oldCodeCompatibility:'inherited separate unchanged PR15 resolution harness'};
  if(evidence) await writeFile(join(evidence,'report.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));
} catch(error) {
  // Only status labels and operation metadata; never bodies, tokens or principals.
  let diagnostic={scenario:activeScenario,checkpoints,errors,expectedResourceResponses};
  if(activePage && !activePage.isClosed()) {
    try {
      const {rows,metadata}=await localSnapshot(activePage,activeScenario.key);
      const rendered=await activePage.evaluate(key=>{
        const state=window.guiSnapshots?.[key];
        return {generation:state?.generation,status:state?.status,cloudFresh:state?.cloudFresh};
      },activeScenario.key);
      const ids=new Map(rows.map((row,index)=>[row.operationId,`submission-${index+1}`]));
      diagnostic={...diagnostic,metadataGeneration:metadata?.generation,rendered,
        statusText:await activePage.locator('[role="status"], [role="alert"]').allTextContents(),
        operations:rows.map(row=>({submission:ids.get(row.operationId),status:row.status,attempts:row.attempts,
          reason:row.reason,responseStatus:row.responseStatus,leaseRemainingMs:Math.max(0,row.leaseUntil-Date.now()),
          observedGeneration:row.observedGeneration,items:row.value.length,resolved:!!row.resolution})),
        requests:requests.filter(r=>r.principal===principal).map(r=>({method:r.method,key:r.key,submission:ids.get(r.operation),delivered:r.delivered}))};
      await screenshot(activePage,`${activeScenario.width}-${activeScenario.kind}-failure`);
    } catch { diagnostic.inspection='unavailable'; }
  }
  if(evidence) {await mkdir(evidence,{recursive:true});await writeFile(join(evidence,'failure.json'),JSON.stringify(diagnostic,null,2));}
  console.error(JSON.stringify(diagnostic,null,2));throw error;
} finally {
  if(context) await context.close();if(profile) await rm(profile,{recursive:true,force:true});
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
