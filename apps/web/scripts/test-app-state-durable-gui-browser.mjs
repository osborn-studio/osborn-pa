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
async function acknowledged(page) {
  // A crashed page can leave the audited core's full 30s lease. Acceptance
  // requires eventual ACK with the same ID, not an artificially shortened lease.
  await text(page,'云端已确认，已读取当前云端').waitFor({ timeout:45_000 });
}
async function localRows(page,key) {
  return page.evaluate(async ({principal,key}) => {
    const db = await new Promise((resolve,reject) => {const request=indexedDB.open('osborn_pa_app_state_outbox_v1:'+principal);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    try {return await new Promise((resolve,reject)=>{const tx=db.transaction('operations');const req=tx.objectStore('operations').index('key').getAll(key);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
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
    await add(page,kind,'首次提交');await acknowledged(page);await page.reload();await ready(page,kind);await waitText(page,'首次提交');
    // Native abort: the request may succeed, but transaction does not commit.
    await page.evaluate(()=>{const original=IDBObjectStore.prototype.add;let once=true;IDBObjectStore.prototype.add=function(...args){const request=original.apply(this,args);if(this.name==='operations'&&once){once=false;window.abortedSubmission=structuredClone(args[0]);this.transaction.abort();}return request;};});
    const before=(await localRows(page,key)).length;await add(page,kind,'事务失败后保留','active');await waitText(page,'本机保存失败');
    assert.equal((await localRows(page,key)).length,before);
    assert.equal(await page.getByPlaceholder(kind==='matrix'?'输入项目名称':'里程碑名称').inputValue(),'事务失败后保留');
    const captured=await page.evaluate(()=>window.abortedSubmission);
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
    await acknowledged(page);
    const retried=(await localRows(page,key)).find(row=>row.operationId===captured.operationId);
    assert.ok(retried);assert.deepEqual(retried.value,captured.value);
    assert.equal(retried.observedGeneration,captured.observedGeneration);assert.equal(retried.expectedRevision,captured.expectedRevision);
    // Already-verified page can commit during synthetic service failure.
    networkFailure=true;
    const failedPut=page.waitForResponse(response=>response.url().includes('/api/app-state?key='+key) && response.request().method()==='PUT' && response.status()===503);
    await add(page,kind,'网络中断候选');await waitText(page,'本机已保存');await failedPut;
    await page.reload();await waitText(page,'网络中断候选');
    assert.ok((await localRows(page,key)).some(row=>row.value.some(item=>(item.title||item.name)==='网络中断候选')));
    const retryIds=puts(key).filter(r=>r.body.includes('网络中断候选')).map(r=>r.operation);assert.equal(new Set(retryIds).size,1);
    const pendingId=(await localRows(page,key)).find(row=>!['acknowledged','resolved'].includes(row.status)).operationId;
    networkFailure=false;await page.getByRole('button',{name:'重新核查',exact:true}).click();await acknowledged(page);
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
    remote(key,[]);await add(page,kind,'冲突候选一');await waitText(page,'需要处理冲突');await add(page,kind,'冲突候选二');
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
    await add(page,kind,'保留本机选择');await waitText(page,'需要处理冲突');await page.getByRole('button',{name:'处理冲突',exact:true}).click();
    await waitText(page,'本次影响全部 1 份本机候选');dialog=page.getByRole('dialog',{name:'处理冲突',exact:true});await dialog.getByRole('radio').check();
    const displayedRevision=current(key).state_revision;remote(key,[]);
    await dialog.getByRole('button',{name:'保留本机并重新提交',exact:true}).click();await dialog.waitFor({state:'hidden'});await waitText(page,'需要处理冲突');
    const replacement=(await localRows(page,key)).at(-1);assert.equal(replacement.expectedRevision,displayedRevision);assert.equal(replacement.status,'conflict');
    await page.getByRole('button',{name:'处理历史',exact:true}).click();await waitText(page,'保留本机并重新提交 · 影响 1 份候选');await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'处理冲突',exact:true}).click();await waitText(page,'本次影响全部 1 份本机候选');await page.getByRole('button',{name:'采用云端',exact:true}).click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    if(kind==='milestone') {
      await add(page,kind,'最后一项');await acknowledged(page);
      await page.getByTitle('切换状态',{exact:true}).click();await acknowledged(page);
      await page.getByRole('button',{name:'🔥 进行中',exact:true}).click();await waitText(page,'最后一项');
      await page.getByRole('button',{name:'全部',exact:true}).click();await page.getByTitle('删除',{exact:true}).click();await acknowledged(page);
      assert.deepEqual(current(key).value,[]);await page.reload();await ready(page,kind);await waitText(page,'还没有里程碑');
    } else {
      // Retained table, numeric/date editor, selection, splitter, drag and Landscape.
      remote(key,[{id:'proj-qinglvjian',title:'青绿间',status:'active',importanceManual:50,urgencyManual:35,stakeholders:[],nextReviewAt:''}]);
      await page.getByRole('button',{name:'重新核查',exact:true}).click();await waitText(page,'青绿间');
      await page.getByRole('button',{name:'改名项目 青绿间',exact:true}).first().click();
      await page.getByRole('textbox',{name:'改名项目 青绿间',exact:true}).fill('青绿间改名');await page.keyboard.press('Enter');await acknowledged(page);
      await page.getByLabel('青绿间改名 重要性',{exact:true}).fill('75');await page.keyboard.press('Tab');await acknowledged(page);
      await page.getByLabel('青绿间改名 下次复盘',{exact:true}).fill('2027-03-04');await page.keyboard.press('Tab');await acknowledged(page);
      await page.getByRole('button',{name:'按重要性从高到低排序',exact:true}).click();
      const canvas=page.getByLabel('项目重要性紧急性矩阵',{exact:true});await canvas.scrollIntoViewIfNeeded();
      const chip=page.getByRole('button',{name:'移动项目 青绿间改名',exact:true});const box=await chip.boundingBox();
      const count=(await localRows(page,key)).length;await page.mouse.move(box.x+box.width-8,box.y+box.height-6);await page.mouse.down();await page.mouse.move(box.x+box.width+28,box.y+box.height+24,{steps:8});await page.mouse.up();await acknowledged(page);
      assert.equal((await localRows(page,key)).length,count+1);
      if(width===1440) {const splitter=page.getByRole('button',{name:'调整表格和坐标系宽度'});await splitter.focus();await page.keyboard.press('ArrowRight');}
      await page.getByRole('button',{name:'Landscape',exact:true}).click();await page.getByText('青绿间 Landscape',{exact:true}).waitFor();await ready(page,'milestone');
      assert.equal(await page.evaluate(()=>syntheticAuth.count()),1);await screenshot(page,`${width}-${kind}-landscape`);
      await page.getByRole('button',{name:'返回要事矩阵',exact:false}).click();await page.getByRole('button',{name:'归档 青绿间改名',exact:true}).click();await acknowledged(page);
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
  const result={fixture:'actual retained GUI; synthetic HTTP/auth; native Chromium IDB',reports,errors,expectedResourceResponses,actualNextGoTruePostgreSQL:'NOT RUN — parent gate',oldCodeCompatibility:'inherited separate unchanged PR15 resolution harness'};
  if(evidence) await writeFile(join(evidence,'report.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));
} catch(error) {
  // Only status labels and operation metadata; never bodies, tokens or principals.
  let diagnostic={scenario:activeScenario,errors,expectedResourceResponses};
  if(activePage && !activePage.isClosed()) {
    try {
      const rows=await localRows(activePage,activeScenario.key);
      const ids=new Map(rows.map((row,index)=>[row.operationId,`submission-${index+1}`]));
      diagnostic={...diagnostic,statusText:await activePage.locator('[role="status"], [role="alert"]').allTextContents(),
        operations:rows.map(row=>({submission:ids.get(row.operationId),status:row.status,attempts:row.attempts,
          reason:row.reason,responseStatus:row.responseStatus,leaseRemainingMs:Math.max(0,row.leaseUntil-Date.now()),
          observedGeneration:row.observedGeneration,items:row.value.length,resolved:!!row.resolution})),
        requests:requests.filter(r=>r.principal===principal).map(r=>({method:r.method,key:r.key,submission:ids.get(r.operation)}))};
      await screenshot(activePage,`${activeScenario.width}-${activeScenario.kind}-failure`);
    } catch { diagnostic.inspection='unavailable'; }
  }
  if(evidence) {await mkdir(evidence,{recursive:true});await writeFile(join(evidence,'failure.json'),JSON.stringify(diagnostic,null,2));}
  console.error(JSON.stringify(diagnostic,null,2));throw error;
} finally {
  if(context) await context.close();if(profile) await rm(profile,{recursive:true,force:true});
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
