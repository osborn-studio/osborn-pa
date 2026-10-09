import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import {fixtureScopePrelude} from './lib/fixture-scope.mjs'; // per-user local storage (design §3.7)

// Real Chromium + durable IndexedDB + synthetic HTTP receipt server. No account,
// real data, external site, or production API. SQL invariants tested separately.
const temp=await mkdtemp(join(tmpdir(),'pa-reader-status-'));
const seen=[], receipts=new Map(); let loseResponse=true, state=null, holdResponse=false, releaseResponse, scheduleCalls=0;
async function waitFor(predicate){for(let n=0;n<200;n++){if(predicate())return;await new Promise(r=>setTimeout(r,10));}throw new Error('Timed out waiting for synthetic request');}
await build({stdin:{contents:`${fixtureScopePrelude()}import outbox from ${JSON.stringify(resolve('apps/web/lib/local/outbox.js'))};
import {getDb} from ${JSON.stringify(resolve('apps/web/lib/local/db.js'))};
import React from 'react';import {createRoot} from 'react-dom/client';
import KnowledgePage from ${JSON.stringify(resolve('apps/web/app/knowledge/page.js'))};
window.fixture={outbox,getDb};
if(location.pathname==='/retained')createRoot(document.getElementById('root')).render(React.createElement(KnowledgePage));`,resolveDir:resolve('apps/web'),loader:'jsx'},bundle:true,loader:{'.js':'jsx'},jsx:'automatic',define:{'process.env.NEXT_PUBLIC_INBOX_TOKEN':'"synthetic"','process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_BRAIN_MACHINE_ENABLED':'"off"'},outfile:join(temp,'app.js')});
const server=createServer(async(req,res)=>{
 if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
 if(req.url?.startsWith('/api/knowledge-list')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({articles:[{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',title:'保存失败测试文章',tags:[],read_at:'2026-09-21',starred_at:null}],total:1,pages:1,filters:{tags:[],folders:[]}}));return;}
 if(req.url?.startsWith('/api/workspaces')){res.setHeader('Content-Type','application/json');res.end('{"workspaces":[]}');return;}
 if(req.url==='/api/schedule'){scheduleCalls++;res.setHeader('Content-Type','application/json');res.end('{"ok":true}');return;}
 if(req.url==='/api/knowledge-read'){
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);seen.push(body);
  if(!body.event_uuid){res.writeHead(400);res.end('{}');return;}
  if(!receipts.has(body.event_uuid)){state=body.status;receipts.set(body.event_uuid,{ok:true,id:body.id,status:body.status});}
  if(loseResponse){loseResponse=false;res.destroy();return;}
  const finish=()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(receipts.get(body.event_uuid)));};
  if(holdResponse){holdResponse=false;releaseResponse=finish;return;}finish();return;
 }
 res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
});
let browser;
try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await chromium.launch({headless:true});
 for(const width of [390,1440]){
  const context=await browser.newContext({viewport:{width,height:900}});const page=await context.newPage();
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  const url=`http://127.0.0.1:${server.address().port}`;await page.goto(url);await page.waitForFunction(()=>window.fixture);
  loseResponse=true;seen.length=0;receipts.clear();state=null;
  // A pre-upgrade persisted row has no UUID. Replay must persist one before send.
  await page.evaluate(async()=>{await fixture.getDb().table('outbox').add({entity:'knowledge',op:'patch',ref_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',dedupe_key:'knowledge:patch:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:read',status:'pending',attempts:0,last_attempt_at:null,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),request:{url:'/api/knowledge-read',method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',status:'read'})}});await fixture.outbox.replay({ignoreBackoff:true});});
  assert.equal(state,'read');assert.ok(seen[0].event_uuid);const first=seen[0].event_uuid;
  const persisted=await page.evaluate(async()=>JSON.parse((await fixture.getDb().table('outbox').toArray())[0].request.body));assert.equal(persisted.event_uuid,first);
  await page.reload();await page.waitForFunction(()=>window.fixture);
  await page.evaluate(async()=>{await fixture.outbox.enqueue({entity:'knowledge',op:'patch',ref_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',dedupeBucket:'read',request:{url:'/api/knowledge-read',method:'PATCH',headers:{'Content-Type':'application/json'},body:{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',status:'unread',event_uuid:crypto.randomUUID()}}});await fixture.outbox.replay({ignoreBackoff:true});});
  assert.equal(state,'unread');assert.equal(seen[1].event_uuid,first,'ambiguous command is replayed with original ID after reload');
  assert.equal(seen.at(-1).status,'unread');assert.notEqual(seen.at(-1).event_uuid,first);
  assert.equal(receipts.size,2,'two logical intents, not duplicate activity');
  const rows=await page.evaluate(()=>fixture.getDb().table('outbox').toArray());assert.equal(rows.length,2);assert.ok(rows.every(r=>r.status==='synced'));
  // A delayed delivery returns the old receipt without reverting the newer state.
  await page.evaluate(body=>fetch('/api/knowledge-read',{method:'PATCH',body:JSON.stringify(body)}),seen[0]);assert.equal(state,'unread');
  console.log(`PASS Chromium ${width}: persisted legacy upgrade, lost response, reload, ordered opposite intent, receipt replay`);
  // Two actual tabs: recovery in the second must not reset a live first attempt.
  await page.evaluate(()=>fixture.getDb().table('outbox').clear());
  seen.length=0;receipts.clear();state=null;holdResponse=true;releaseResponse=null;scheduleCalls=0;
  const peer=await context.newPage();await peer.goto(url);await peer.waitForFunction(()=>window.fixture);
  await page.evaluate(async()=>{await fixture.outbox.enqueue({entity:'knowledge',op:'patch',ref_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',dedupeBucket:'read',request:{url:'/api/knowledge-read',method:'PATCH',body:{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',status:'read',event_uuid:crypto.randomUUID()}}});window.firstReplay=fixture.outbox.replay({ignoreBackoff:true});});
  await waitFor(()=>releaseResponse);
  await peer.evaluate(async()=>{await fixture.outbox.enqueue({entity:'knowledge',op:'patch',ref_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',dedupeBucket:'read',request:{url:'/api/knowledge-read',method:'PATCH',body:{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',status:'unread',event_uuid:crypto.randomUUID()}}});await fixture.outbox.enqueue({entity:'schedule',op:'patch',ref_id:'synthetic-schedule',request:{url:'/api/schedule',method:'PATCH',body:{title:'Synthetic'}}});window.peerReplay=fixture.outbox.replay({ignoreBackoff:true});});
  await peer.evaluate(()=>window.peerReplay);assert.equal(scheduleCalls,1,'schedule sync proceeds while reader lock is held');assert.equal(seen.length,1,'peer skips busy reader lock without duplicating live attempt');releaseResponse();
  await page.evaluate(()=>window.firstReplay);await peer.evaluate(()=>fixture.outbox.replay({ignoreBackoff:true}));
  assert.equal(state,'unread');assert.deepEqual(seen.map(x=>x.status),['read','unread']);
  console.log(`PASS Chromium ${width}: busy reader lock skips promptly, schedule sync proceeds, later reader replay preserves order`);
  await page.evaluate(()=>fixture.getDb().table('outbox').clear());
  seen.length=0;receipts.clear();state=null;loseResponse=false;
  await page.goto(url+'/retained');await page.waitForFunction(()=>window.fixture);
  await page.getByText('保存失败测试文章',{exact:true}).waitFor();
  await page.evaluate(()=>{fixture.originalEnqueue=fixture.outbox.enqueue;fixture.outbox.enqueue=async()=>null;});
  await page.getByTitle('收藏',{exact:true}).click();
  await page.getByRole('alert').filter({hasText:'保存失败'}).waitFor();
  assert.equal(await page.getByTitle('取消收藏',{exact:true}).count(),0,'failed durable save must not optimistically claim starred');
  assert.equal(seen.length,0,'nothing sent after failed persistence');
  await page.evaluate(()=>{fixture.outbox.enqueue=fixture.originalEnqueue;});
  await page.getByTitle('收藏',{exact:true}).click();
  await page.getByTitle('取消收藏',{exact:true}).waitFor();await waitFor(()=>state==='star');
  assert.equal(await page.getByRole('alert').count(),0,'successful durable retry clears error');
  console.log(`PASS Chromium ${width}: retained page shows failed persistence, preserves original state, and retries successfully`);
  await context.close();
 }
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));await rm(temp,{recursive:true,force:true});}
