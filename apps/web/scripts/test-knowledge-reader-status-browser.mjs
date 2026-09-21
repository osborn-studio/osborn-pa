import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

// Real Chromium + durable IndexedDB + synthetic HTTP receipt server. No account,
// real data, external site, or production API. SQL invariants tested separately.
const temp=await mkdtemp(join(tmpdir(),'pa-reader-status-'));
const seen=[], receipts=new Map(); let loseResponse=true, state=null, holdResponse=false, releaseResponse;
async function waitFor(predicate){for(let n=0;n<200;n++){if(predicate())return;await new Promise(r=>setTimeout(r,10));}throw new Error('Timed out waiting for synthetic request');}
await build({stdin:{contents:`import outbox from ${JSON.stringify(resolve('apps/web/lib/local/outbox.js'))};
import {getDb} from ${JSON.stringify(resolve('apps/web/lib/local/db.js'))};
window.fixture={outbox,getDb};`,resolveDir:resolve('apps/web'),loader:'js'},bundle:true,outfile:join(temp,'app.js')});
const server=createServer(async(req,res)=>{
 if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
 if(req.url==='/api/knowledge-read'){
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);seen.push(body);
  if(!body.event_uuid){res.writeHead(400);res.end('{}');return;}
  if(!receipts.has(body.event_uuid)){state=body.status;receipts.set(body.event_uuid,{ok:true,id:body.id,status:body.status});}
  if(loseResponse){loseResponse=false;res.destroy();return;}
  const finish=()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(receipts.get(body.event_uuid)));};
  if(holdResponse){holdResponse=false;releaseResponse=finish;return;}finish();return;
 }
 res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><p>Reader status recovery fixture</p><script src="/app.js"></script></body></html>');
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
  seen.length=0;receipts.clear();state=null;holdResponse=true;releaseResponse=null;
  const peer=await context.newPage();await peer.goto(url);await peer.waitForFunction(()=>window.fixture);
  await page.evaluate(async()=>{await fixture.outbox.enqueue({entity:'knowledge',op:'patch',ref_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',dedupeBucket:'read',request:{url:'/api/knowledge-read',method:'PATCH',body:{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',status:'read',event_uuid:crypto.randomUUID()}}});window.firstReplay=fixture.outbox.replay({ignoreBackoff:true});});
  await waitFor(()=>releaseResponse);
  await peer.evaluate(async()=>{await fixture.outbox.enqueue({entity:'knowledge',op:'patch',ref_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',dedupeBucket:'read',request:{url:'/api/knowledge-read',method:'PATCH',body:{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',status:'unread',event_uuid:crypto.randomUUID()}}});window.peerReplay=fixture.outbox.replay({ignoreBackoff:true});});
  await new Promise(r=>setTimeout(r,100));assert.equal(seen.length,1,'peer waits for first tab lock');releaseResponse();
  await Promise.all([page.evaluate(()=>window.firstReplay),peer.evaluate(()=>window.peerReplay)]);
  assert.equal(state,'unread');assert.deepEqual(seen.map(x=>x.status),['read','unread']);
  console.log(`PASS Chromium ${width}: two-tab causal delivery uses shared browser lock`);
  await context.close();
 }
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));await rm(temp,{recursive:true,force:true});}
