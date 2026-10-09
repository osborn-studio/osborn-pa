import { createServer } from 'node:http';
import { mkdtemp,readFile,rm,mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve,join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import {fixtureScopePrelude} from './lib/fixture-scope.mjs'; // per-user local storage (design §3.7)
import assert from 'node:assert/strict';
// Real retained ReadingPanel and production hook, synthetic endpoints, isolated browser.
// No user profile, application credentials, live providers or application database.
const temp=await mkdtemp(join(tmpdir(),'pa-digest-browser-'));
const pins={item_id:'item',revision_id:'revision',body_hash:'hash',capture_epoch:1};
const retainedId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const saved=new Map(),calls=[];let held=null,holdNext=false;
await build({stdin:{contents:`${fixtureScopePrelude()}import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import KnowledgePage from ${JSON.stringify(resolve('apps/web/app/knowledge/page.js'))};
import ReadingPanel from ${JSON.stringify(resolve('apps/web/components/knowledge/ReadingPanel.jsx'))};
import {useDigestReader} from ${JSON.stringify(resolve('apps/web/components/knowledge/useDigestReader.js'))};
function Fixture(){const [id,setId]=useState('A'),[epoch,setEpoch]=useState(1),[account,setAccount]=useState('owner');
 const digest=useDigestReader(id,{'X-Synthetic-Account':account},{...${JSON.stringify(pins)},capture_epoch:epoch},'Original body',account);
 return <><nav style={{position:"fixed",bottom:0,left:0,right:0,zIndex:200,background:"#222",padding:8}}><button onClick={()=>setId('A')}>Article A</button><button onClick={()=>setId('B')}>Article B</button><button onClick={()=>setId(null)}>Close reader</button><button onClick={()=>setEpoch(e=>e+1)}>New epoch</button><button onClick={()=>{setEpoch(1);setAccount(a=>a==='owner'?'other':'owner')}}>Switch account</button></nav>{id&&<ReadingPanel article={{id,title:'Article '+id,created_at:'2026-09-21T00:00:00Z',read_at:'read'}} content="Original body" isMobile={innerWidth<700} ttsState="idle" onToggleRead={()=>{}} onClose={()=>setId(null)} digest={{oneLiner:'Legacy digest'}} digestReader={digest}/>}</>}
createRoot(document.getElementById('root')).render(location.pathname==='/retained'?<KnowledgePage/>:<Fixture/>);`,resolveDir:resolve('apps/web'),loader:'jsx'},bundle:true,loader:{'.js':'jsx'},jsx:'automatic',define:{'process.env.NEXT_PUBLIC_INBOX_TOKEN':'"synthetic"','process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_BRAIN_MACHINE_ENABLED':'"off"'},outfile:join(temp,'app.js')});
const server=createServer(async(req,res)=>{
 if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
 if(req.url==='/api/knowledge-digest-article'){
  let text='';for await(const c of req)text+=c;const input=JSON.parse(text),account=req.headers['x-synthetic-account'];calls.push({...input,account});
  const key=(account||'owner')+input.id;
  if(input.action==='generate')saved.set(key,{id:key,...pins,digest:{oneLiner:'Current digest '+key,summary:'Summary',keyPoints:['One','Two','Three'],outline:['Start'],takeaway:'Takeaway'}});
  const payload={ok:true,artifact:saved.get(key)||null,source_revision:pins,generation_enabled:true};
  const finish=()=>{res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(payload));};
  if(holdNext){holdNext=false;held=finish;}else finish();return;
 }
 if(req.url?.startsWith('/api/knowledge-list')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({articles:[{id:retainedId,title:'Retained page article',tags:[],read_at:'2026-09-21',created_at:'2026-09-21T00:00:00Z'}],total:1,pages:1,filters:{tags:[],folders:[]}}));return;}
 if(req.url?.startsWith('/api/knowledge-content')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:retainedId,user_id:'owner',title:'Retained page article',content:'Original body',source_revision:pins,tags:[],translations:[],digest:{oneLiner:'Legacy digest'}}));return;}
 if(req.url?.startsWith('/api/workspaces')){res.setHeader('Content-Type','application/json');res.end('{"workspaces":[]}');return;}
 res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--bg-0:#151719;--text:#eee;--primary:#4ecdc4}body{background:#151719;color:#eee;font-family:system-ui;margin:0}button{cursor:pointer}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
});
let browser;
const waitHeld=async()=>{for(let n=0;n<200;n++){if(held)return;await new Promise(r=>setTimeout(r,10));}throw new Error('No held request');};
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});
 for(const width of [390,1440]){
  saved.clear();calls.length=0;
  const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage();
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  // Reader redesign: on phones "我的记录" is a bottom sheet, collapsed when an article opens.
  const openRecord=async()=>{if(width<700)await page.getByRole('button',{name:/^我的记录/}).dispatchEvent('click');};  // the harness's own fixed control bar overlaps the sheet
  await page.goto(`http://127.0.0.1:${server.address().port}`);await openRecord();
  await page.getByText('当前版本暂无摘要',{exact:false}).waitFor();assert.equal(calls.filter(c=>c.action==='generate').length,0);
  await page.getByRole('button',{name:'生成当前版本摘要'}).click();await page.getByText('Current digest ownerA',{exact:true}).waitFor();
  await page.getByText('旧版摘要 · 未版本化',{exact:true}).waitFor();await page.getByText('Original body',{exact:true}).waitFor();
  await page.reload();await openRecord();await page.getByText('Current digest ownerA',{exact:true}).waitFor();assert.equal(calls.filter(c=>c.action==='generate').length,1,'reload makes no paid request');
  await page.getByRole('button',{name:'重新加载摘要'}).click();await page.getByText('Current digest ownerA',{exact:true}).waitFor();
  holdNext=true;await page.getByRole('button',{name:'重新加载摘要'}).click();await waitHeld();
  await page.getByRole('button',{name:'Article B',exact:true}).click();held();held=null;
  await page.getByText('当前版本暂无摘要',{exact:false}).waitFor();assert.equal(await page.getByText('Current digest ownerA',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Article A',exact:true}).click();await page.getByText('Current digest ownerA',{exact:true}).waitFor();
  holdNext=true;await page.getByRole('button',{name:'重新加载摘要'}).click();await waitHeld();await page.getByRole('button',{name:'Close reader'}).click();held();held=null;
  assert.equal(await page.getByText('Current digest ownerA',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Article A',exact:true}).click();await openRecord();await page.getByText('Current digest ownerA',{exact:true}).waitFor();
  await page.getByRole('button',{name:'New epoch'}).click();await page.getByText('正文版本已变化，请重新加载文章',{exact:false}).waitFor();
  await page.getByRole('button',{name:'Switch account'}).click();await page.getByText('当前版本暂无摘要',{exact:false}).waitFor();
  assert.equal(await page.getByText('Current digest ownerA',{exact:true}).count(),0,'no account cache leak');
  if(process.env.KNOWLEDGE_UI_EVIDENCE){await mkdir(process.env.KNOWLEDGE_UI_EVIDENCE,{recursive:true});await page.screenshot({path:join(process.env.KNOWLEDGE_UI_EVIDENCE,`digest-${width}.png`),fullPage:true});}
  console.log(`PASS Chromium ${width}: retained reader generation, cached reload, original/legacy preservation, delayed article/close, epoch rejection and account isolation`);
  // Exercise actual page -> content response -> account-bound hook composition.
  await page.goto(`http://127.0.0.1:${server.address().port}/retained`);
  await page.getByText('Retained page article',{exact:true}).click();await openRecord();
  await page.getByText('当前版本暂无摘要',{exact:false}).waitFor();
  await page.getByRole('button',{name:'生成当前版本摘要'}).click();
  await page.getByText('Current digest owner'+retainedId,{exact:true}).waitFor();
  await page.getByText('Original body',{exact:true}).waitFor();
  assert.ok(calls.some(c=>c.action==='generate'&&c.id===retainedId));
  if(process.env.KNOWLEDGE_UI_EVIDENCE)await page.screenshot({path:join(process.env.KNOWLEDGE_UI_EVIDENCE,`digest-page-${width}.png`),fullPage:true});
  console.log(`PASS Chromium ${width}: actual retained KnowledgePage content identity, source pins, explicit generation and original preservation`);
  await context.close();
 }
}finally{held?.();await browser?.close();await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
