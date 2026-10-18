import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const dep=resolve('node_modules');
const {build}=await import(pathToFileURL(join(dep,'esbuild/lib/main.js')));
const {chromium}=await import(pathToFileURL(join(dep,'playwright/index.mjs')));
const out=resolve(process.env.KNOWLEDGE_SOURCE_UI_EVIDENCE || 'artifacts/knowledge-reader/source-settings');await mkdir(out,{recursive:true});
const temp=await mkdtemp(join(tmpdir(),'pa-source-ui-'));const principal='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const sources=['wechat','xiaohongshu','xiaoyuzhou'];const policies=sources.map(source=>({source,version:0,enabled:false,ocr_allowed:false,asr_allowed:false,provider:null,monthly_cap_fen:null,spent_fen:0,held_fen:0,frozen:false}));
const snapshot=()=>({principal,month:'2026-09-01',reset_at:'2026-10-01T00:00:00Z',max_cap_fen:10000,providers:Object.fromEntries(sources.map(s=>[s,['fixture-provider']])),policies});
let mode='ok',pending,received=[],notifyPending;const pendingSeen=new Promise(r=>notifyPending=r);
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import ${JSON.stringify(resolve('apps/web/app/globals.css'))};import SourceSettings from ${JSON.stringify(resolve('apps/web/components/knowledge/SourceSettings.jsx'))};const auth={auth:{onAuthStateChange(fn){window.fixtureAuth=fn;return {data:{subscription:{unsubscribe(){}}}}}}};createRoot(document.getElementById('root')).render(<SourceSettings principal=${JSON.stringify(principal)} getAuth={()=>auth}/>);`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,jsx:'automatic',loader:{'.js':'jsx'},nodePaths:[dep],outfile:join(temp,'app.js'),define:{'process.env.NODE_ENV':'"production"'}});
const server=createServer(async(req,res)=>{
 try{
  if(req.url==='/api/knowledge/source-policies'){
   res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');
   if(req.method==='PUT'){
    let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);received.push(body);
    assert.equal(req.headers['x-pa-expected-principal'],principal);
    if(mode==='fail'){res.statusCode=503;res.end(JSON.stringify({error:{code:'TEMPORARILY_UNAVAILABLE'}}));return;}
    if(mode==='conflict'){res.statusCode=409;res.end(JSON.stringify({error:{code:'VERSION_CONFLICT'}}));return;}
    if(mode==='pending'){pending=()=>res.end(JSON.stringify(snapshot()));notifyPending();return;}
    const i=policies.findIndex(x=>x.source===body.source);policies[i]={...policies[i],...body,version:policies[i].version+1};
   }
   res.end(JSON.stringify(snapshot()));return;
  }
  if(req.url==='/app.js'||req.url==='/app.css'){res.setHeader('content-type',req.url.endsWith('.js')?'application/javascript':'text/css');res.end(await readFile(join(temp,req.url.slice(1))));return;}
  res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
 }catch{res.statusCode=500;res.end('fixture failed');}
});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:true});const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));const url=`http://127.0.0.1:${server.address().port}`;const checks=[];
try{
 for(const width of [320,390,768,1440]){
  await page.setViewportSize({width,height:1000});await page.goto(url);await page.getByRole('button',{name:'保存微信配置'}).waitFor();
  assert.equal(await page.locator('form').count(),3);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.ok(await page.getByText('第三方 OCR / ASR 默认关闭。逐来源保存授权与预算；实际处理连接器尚未连接。',{exact:true}).isVisible());
  assert.ok(await page.locator('input[inputmode=decimal]').first().evaluate(input => input.offsetHeight >= 40 && Math.abs(input.offsetWidth - input.closest('fieldset').clientWidth) <= 2));
  await page.screenshot({path:join(out,`sources-${width}.png`),fullPage:true});checks.push(`layout ${width}: three cards, no overflow`);
 }
 await page.setViewportSize({width:390,height:1000});const card=page.locator('form').first();
 await card.getByLabel(/每月额度/).fill('20.50');await card.locator('select').selectOption('fixture-provider');
 await card.getByLabel('允许此来源使用第三方处理').check();await card.getByLabel('OCR 图片识别').check();await card.getByRole('button',{name:'保存微信配置'}).click();
 await page.getByText('配置已保存；实际处理连接器未连接。',{exact:true}).waitFor();assert.equal(received.at(-1).monthly_cap_fen,2050);checks.push('20.50 yuan saved as 2050 fen, no provider activation claim');
 await page.locator('form').first().getByLabel(/每月额度/).fill('0.01');const saved=page.waitForResponse(r=>r.url().endsWith('/api/knowledge/source-policies')&&r.request().method()==='PUT');await page.getByRole('button',{name:'保存微信配置'}).click();await saved;
 assert.equal(received.at(-1).monthly_cap_fen,1);checks.push('0.01 yuan exact conversion');
 mode='fail';await page.getByRole('button',{name:'保存微信配置'}).click();await page.getByRole('alert').waitFor();assert.equal(await page.getByText('配置已保存；实际处理连接器未连接。',{exact:true}).count(),0);checks.push('failed save has no success message');
 mode='ok';await page.getByRole('button',{name:'重新加载'}).click();await page.getByRole('button',{name:'保存微信配置'}).waitFor();
 mode='conflict';await page.getByRole('button',{name:'保存微信配置'}).click();await page.getByText(/配置已在其他窗口修改/).waitFor();checks.push('version conflict requires reload');
 mode='ok';await page.getByRole('button',{name:'重新加载'}).click();await page.getByRole('button',{name:'保存微信配置'}).waitFor();
 mode='pending';await page.getByRole('button',{name:'保存微信配置'}).click();await pendingSeen;
 await page.evaluate(()=>window.fixtureAuth('SIGNED_OUT',null));await page.getByText(/登录身份或访问权限已变化/).waitFor();assert.equal(await page.locator('form').count(),0);pending?.();
 await page.screenshot({path:join(out,'sources-auth-cleared-390.png'),fullPage:true});assert.equal(await page.locator('form').count(),0);checks.push('auth change clears forms and late response cannot restore them');
 assert.deepEqual(errors,[]);await writeFile(join(out,'verification.json'),JSON.stringify({passed:true,source:'actual SourceSettings component',backend:'synthetic HTTP/auth only; separate actual PostgreSQL harness',checks,pageErrors:errors},null,2));console.log(JSON.stringify({passed:true,checks}));
}finally{await browser.close();await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
