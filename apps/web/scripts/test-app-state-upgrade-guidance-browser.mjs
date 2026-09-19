#!/usr/bin/env node
// SYNTHETIC auth/HTTP/clipboard failure; REAL retained React panels + native IDB.
// No Next/GoTrue/PostgreSQL or physical-device acceptance is claimed here.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { resolve, dirname, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let evidence;
if (process.env.APP_STATE_UPGRADE_EVIDENCE) {
  // Refuse both lexical and symlink paths into the repository.
  const target = resolve(process.env.APP_STATE_UPGRADE_EVIDENCE);
  const outside = path => { const part = relative(root, path); return part.startsWith('..' + '/') || isAbsolute(part); };
  assert.ok(outside(target), 'APP_STATE_UPGRADE_EVIDENCE must be outside the repo');
  await mkdir(target, { recursive:true }); evidence = await realpath(target);
  assert.ok(outside(evidence), 'Evidence realpath must be outside the repo');
}
const K = 'project-priority-v2', M = 'milestones';
let principal = randomUUID(), originalPrincipal, requests = [];
const item = (key, name) => key === K
  ? { id:'proj-qinglvjian', title:name, status:'active', importanceManual:50, urgencyManual:35, stakeholders:[], note:'完整备注' }
  : { id:'first', name, date:'2027-02-03', status:'upcoming', note:'完整备注' };
const built = await build({ stdin:{ contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import ProjectPriorityMatrix from './apps/web/components/ProjectPriorityMatrix.jsx';
import MilestoneView from './apps/web/components/MilestoneView.jsx';
const params = new URLSearchParams(location.search);
const Panel = params.get('panel') === 'matrix' ? ProjectPriorityMatrix : MilestoneView;
createRoot(document.getElementById('root')).render(<Panel accountScoped durable={params.get('durable') === 'true'} />);
`, resolveDir:root, loader:'jsx' }, bundle:true, write:false, outfile:'fixture.js', format:'iife', platform:'browser', jsx:'automatic',
  loader:{'.js':'jsx'}, define:{'process.env.NODE_ENV':'"development"','process.env.NEXT_PUBLIC_APP_STATE_DURABLE':'"off"','process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED':'"off"'},
  plugins:[{name:'synthetic-auth',setup(builder) {
    builder.onResolve({filter:/supabase\/client(?:\.js)?$/},()=>({path:'auth',namespace:'synthetic'}));
    builder.onLoad({filter:/.*/,namespace:'synthetic'},()=>({loader:'js',contents:`
const callbacks = new Set();
window.syntheticAuth = id => { for (const callback of callbacks) callback('SIGNED_IN', {user:{id}}); };
export const getBrowserSupabase = () => ({auth:{
  getUser:async()=> (await fetch('/synthetic/auth')).json(),
  onAuthStateChange(callback) { callbacks.add(callback); return {data:{subscription:{unsubscribe(){callbacks.delete(callback);}}}}; }
}});`}));
  }}],
});
const server = createServer(async (req,res) => {
  const url = new URL(req.url,'http://synthetic.local');
  const send = (status,body,headers={}) => { res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...headers});res.end(JSON.stringify(body)); };
  if (url.pathname === '/synthetic/auth') return send(200,{data:{user:{id:principal}}});
  if (url.pathname === '/fixture.js' || url.pathname === '/fixture.css') {
    const css = url.pathname.endsWith('.css');res.writeHead(200,{'Content-Type':css?'text/css':'text/javascript'});
    return res.end(built.outputFiles.find(f=>f.path.endsWith(css?'.css':'.js'))?.text || '');
  }
  if (url.pathname === '/favicon.ico') {res.writeHead(204);return res.end();}
  if (url.pathname === '/api/app-state') {
    const key=url.searchParams.get('key');
    if (req.headers['x-pa-expected-principal'] !== principal) return send(409,{error:'principal_changed'});
    const headers={'X-PA-Principal':principal};
    if (req.method === 'GET') {
      const revision = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      return send(200,{key,value:[item(key,principal===originalPrincipal?'云端原候选':'账号 B 内容')],state_revision:revision,updated_at:'2026-09-18T00:00:00Z'},
        {...headers,'X-PA-State-Protocol':'cas-v2',ETag:`"${revision}"`});
    }
    let body='';for await (const chunk of req) body+=chunk;
    requests.push({key,body,principal,operationId:req.headers['x-pa-operation-id'],expected:req.headers['if-match']});
    return send(409,{error:'upgrade_required',required_protocol:'cas-v2'},headers);
  }
  res.writeHead(200,{'Content-Type':'text/html'});
  res.end(`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Upgrade guidance — synthetic auth/HTTP</title><link rel="stylesheet" href="/fixture.css"><style>:root{--primary:#5dafb8;--text:#e8e6e1;--border:#334455;--font-display:system-ui}*{box-sizing:border-box}body{margin:0;background:#0c1521;color:#e8e6e1;font-family:system-ui}button,input,select,textarea{font:inherit}</style><header>SYNTHETIC auth/HTTP · real retained panels/native IndexedDB</header><div id="root"></div><script src="/fixture.js"></script></html>`);
});
let browser;
const reports=[];
async function rows(page,key,id) {
  return page.evaluate(async ({key,id})=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('osborn_pa_app_state_outbox_v1:'+id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try {return await new Promise((resolve,reject)=>{const r=db.transaction('operations').objectStore('operations').getAll();r.onsuccess=()=>resolve(r.result.filter(op=>op.key===key));r.onerror=()=>reject(r.error);});}
    finally {db.close();}
  },{key,id});
}
async function ready(page,kind) {
  await page.waitForFunction(kind=>[...document.querySelectorAll('[data-app-state-private] button')].some(b=>
    b.textContent.trim()===(kind==='matrix'?'添加':'新建') && !b.disabled &&
    !b.closest('[hidden], [inert]') && b.checkVisibility()),kind);
}
async function switchAccount(page,kind,id,{hasCandidate=false}={}) {
  const old=await page.locator('[data-app-state-private]').elementHandle();
  assert.ok(old,'A verified private boundary exists before switching');
  try {
    const before=await page.evaluate(()=>copied.length);
    const immediate=await page.evaluate(({old,id})=>{
      const copy=[...old.querySelectorAll('button')].find(b=>b.textContent.trim()==='复制此候选');
      syntheticAuth(id);
      // Observe the synchronous auth callback, before React can commit removal.
      const hidden=!old.isConnected || (old.hidden && old.inert && !old.checkVisibility());
      copy?.click(); // Even a retained programmatic callback has lost authority.
      return {hidden,hadCandidate:!!copy,copies:copied.length};
    },{old,id});
    assert.equal(immediate.hidden,true,'Revoked private DOM is immediately hidden and inert');
    if(hasCandidate)assert.equal(immediate.hadCandidate,true,'Exercise the retained copy callback');
    assert.equal(immediate.copies,before,'Revoked callback cannot write the clipboard');
    await page.waitForFunction(old=>!old.isConnected,old);
    await ready(page,kind); // A new visible boundary must also finish its read.
    assert.equal(await page.evaluate(()=>copied.length),before);
  } finally {await old.dispose();}
}
async function add(page,kind,name) {
  if(kind==='matrix') {await page.getByPlaceholder('输入项目名称').fill(name);await page.getByRole('button',{name:'添加',exact:true}).click();}
  else {await page.getByRole('button',{name:'新建',exact:true}).click();await page.getByPlaceholder('里程碑名称').fill(name);await page.getByLabel('目标日期',{exact:true}).fill('2027-02-03');await page.getByPlaceholder('可选备注').fill('保留全部字段');await page.getByRole('button',{name:'保存',exact:true}).click();}
}
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  browser=await chromium.launch({headless:true});
  const origin=`http://127.0.0.1:${server.address().port}`;
  for (const durable of [false,true]) for (const kind of ['matrix','milestone']) {
    principal=randomUUID();originalPrincipal=principal;requests=[];
    const key=kind==='matrix'?K:M, errors=[];
    const context=await browser.newContext({viewport:{width:1440,height:1100}});
    try {
      await context.addInitScript(({principal,key,durable,local})=>{
        window.copied=[];window.failCopy=true;
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(value){if(window.failCopy)throw Error('synthetic denied');window.copied.push(value);}}});
        if(!durable) {
          localStorage.setItem(`pa:app-state:v1:${principal}:${key}`,JSON.stringify([local]));
          const set=Storage.prototype.setItem;
          Storage.prototype.setItem=function(k,v){if(k.startsWith('pa:app-state:'))throw new DOMException('Synthetic quota','QuotaExceededError');return set.call(this,k,v);};
        }
      },{principal,key,durable,local:{...item(key,'仅本页合并候选'),id:'local-only'}});
      const page=await context.newPage();page.on('pageerror',error=>errors.push(error.name));
      await page.goto(`${origin}/?panel=${kind}&durable=${durable}`);await ready(page,kind);
      if(durable) await add(page,kind,'本机第一候选');
      await page.getByText('云端保存被拒绝',{exact:false}).first().waitFor();
      if(durable) {
        await page.getByRole('region',{name:'升级受阻候选',exact:true}).getByRole('radio').first().check();
      }
      const candidate=()=>page.getByRole('region',{name:durable?'所选本机已提交候选':'当前页面未确认候选',exact:true});
      if(!durable) assert.match(await candidate().innerText(),/仅本页合并候选/);
      assert.match(await candidate().innerText(),/云端原候选/);
      const copy=candidate().getByRole('button',{name:'复制此候选',exact:true});
      await copy.focus();await page.keyboard.press('Enter');await candidate().getByText('复制失败',{exact:false}).waitFor();
      assert.equal(await page.evaluate(()=>copied.length),0);
      await page.evaluate(()=>{failCopy=false;});await copy.focus();await page.keyboard.press('Enter');
      await page.waitForFunction(()=>copied.length===1);
      const first=JSON.parse(await page.evaluate(()=>copied.at(-1)));
      const originalRows=durable?await rows(page,key,principal):null;
      if(durable) {
        assert.equal(originalRows.length,1);const row=originalRows[0];assert.equal(row.status,'blocked');assert.equal(row.reason,'UPGRADE_REQUIRED');assert.equal(row.receipt,null);
        assert.deepEqual(first,row.value);assert.equal(row.operationId,requests[0].operationId);assert.equal(row.body,requests[0].body);assert.equal(`"${row.expectedRevision}"`,requests[0].expected);
      } else assert.equal(first.length,2);
      await add(page,kind,'后来编辑候选');
      if(durable) await page.getByRole('region',{name:'升级受阻候选',exact:true}).getByRole('radio').nth(1).check();
      await candidate().getByText('后来编辑候选',{exact:true}).waitFor();
      await candidate().getByRole('button',{name:'复制此候选',exact:true}).click();
      await page.waitForFunction(()=>copied.length===2);
      assert.ok(JSON.parse(await page.evaluate(()=>copied.at(-1))).some(x=>(x.title||x.name)==='后来编辑候选'));
      assert.equal(requests.length,1,'No automatic PUT after rejected head');
      for (const width of [1440,390,320,768,1024]) {
        await page.setViewportSize({width,height:1100});
        await candidate().scrollIntoViewIfNeeded();
        const layout=await candidate().evaluate(element=>({left:element.getBoundingClientRect().left,right:element.getBoundingClientRect().right,width:innerWidth,scroll:element.scrollWidth,client:element.clientWidth}));
        assert.ok(layout.left>=0 && layout.right<=layout.width+1 && layout.scroll<=layout.client+1,`Candidate fits ${width}`);
        await candidate().getByRole('button',{name:'复制此候选',exact:true}).focus();
        assert.equal(await candidate().getByRole('button',{name:'复制此候选',exact:true}).evaluate(e=>e===document.activeElement),true);
        if(evidence)await page.screenshot({path:join(evidence,`${durable?'durable':'scoped'}-${kind}-${width}.png`),fullPage:true});
      }
      if(durable) {
        await page.getByRole('button',{name:'处理历史',exact:true}).click();
        const dialog=page.getByRole('dialog',{name:'处理历史',exact:true});
        await dialog.getByText('需要兼容版本',{exact:false}).waitFor();
        await dialog.getByRole('radio').first().check();await dialog.getByRole('button',{name:'复制此候选',exact:true}).click();
        assert.deepEqual(JSON.parse(await page.evaluate(()=>copied.at(-1))),first);
        await page.keyboard.press('Escape');
        const current=await rows(page,key,principal);assert.deepEqual(current[0],originalRows[0],'Original blocked operation remains unchanged');
      } else if(kind==='matrix') {
        await page.getByRole('button',{name:'Landscape',exact:true}).first().click();
        await candidate().getByText('后来编辑候选',{exact:true}).waitFor();
        await page.getByRole('button',{name:/返回/}).first().click();
      }
      // Preserve an unfinished editor while the rejected candidate remains visible.
      if(kind==='milestone')await page.getByRole('button',{name:'新建',exact:true}).click();
      const input=page.getByPlaceholder(kind==='matrix'?'输入项目名称':'里程碑名称');await input.fill('未完成输入');assert.equal(await input.inputValue(),'未完成输入');
      const before=await page.evaluate(()=>copied.length),oldPrincipal=principal;
      principal=randomUUID();await switchAccount(page,kind,principal,{hasCandidate:true});
      await page.getByText('账号 B 内容',{exact:true}).first().waitFor({state:'visible'});
      assert.equal(await page.getByText('后来编辑候选',{exact:true}).count(),0);
      assert.equal(await page.getByText('仅本页合并候选',{exact:true}).count(),0);
      assert.equal(await page.getByText('云端原候选',{exact:true}).count(),0);
      assert.equal(await page.locator('input').evaluateAll(inputs=>inputs.some(input=>input.value==='未完成输入')),false);
      assert.equal(await page.evaluate(()=>copied.length),before);
      principal=oldPrincipal;await switchAccount(page,kind,principal);
      await page.getByText('云端原候选',{exact:true}).first().waitFor({state:'visible'});
      assert.equal(await page.getByText('账号 B 内容',{exact:true}).count(),0);
      if(durable) {await page.getByText('云端保存被拒绝',{exact:false}).first().waitFor();assert.equal(requests.length,1);}
      assert.deepEqual(errors,[]);reports.push({kind,durable,widths:[1440,390,320,768,1024],nativeIndexedDB:durable,syntheticAuthHTTP:true});
    } finally {await context.close();}
  }
  console.log(JSON.stringify({fixture:'R42 upgrade guidance',reports,physicalDeviceAcceptance:false}));
} finally {
  await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
