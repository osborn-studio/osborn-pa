import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
// Isolated synthetic HTTP server and fresh browser; no production keys or model calls.
const temp=await mkdtemp(join(tmpdir(),'pa-machine-browser-'));
const articles={A:randomUUID(),B:randomUUID()},job=randomUUID(),owner=randomUUID();
const pins=id=>({saved_id:id,item_id:job,revision_id:job,body_hash:createHash('sha256').update('Original body stays here').digest('hex'),capture_epoch:1,workspace_id:null});
let feedback=null,failFeedback=false,held=null,holdNext=false,denied=false,revoked=false;
const calls=[];
const artifact={summary:'Synthetic analysis A\n\n### 内容摘要\n合成正文讨论证据与判断的边界，只有逐字定位的引文能够进入分析。\n\n### 核心观点\n- 保留原文与结论的区别。\n- 证据可定位仍需外部核验。\n- 来源变化应隐藏旧分析。\n\n### 文章脉络\n提出问题 → 定位证据 → 保留边界\n\n### 阅读收获\n可追溯的引用不代表观点已经验证。',model:'deepseek-flash',source_completeness:'unknown',dimensions:['relevance','verifiability','novelty','freshness','explanatory_depth','actionability','corroboration','attention_return'].map(id=>({id,value:1,reason:'Synthetic reason',evidence:{kind:'source',quote:'Original body stays here'}})),claims:[{text:'Synthetic claim',quote:'Original body stays here'}]};
await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import ReadingPanel from ${JSON.stringify(resolve('apps/web/components/knowledge/ReadingPanel.jsx'))};function App(){const [id,setId]=useState(${JSON.stringify(articles.A)}),[body,setBody]=useState('Original body stays here');return <><nav><button onClick={()=>setBody('Changed displayed original')}>Change displayed source</button><button onClick={()=>setId(${JSON.stringify(articles.A)})}>Article A</button><button onClick={()=>setId(${JSON.stringify(articles.B)})}>Article B</button></nav><ReadingPanel article={{id,title:'Synthetic article',created_at:'2026-09-23T00:00:00Z',read_at:'read'}} content="Original body stays here" machineOriginal={body} machineAccount={${JSON.stringify(owner)}} isMobile={innerWidth<700} ttsState="idle" onToggleRead={()=>{}} /></>};createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:resolve('apps/web'),loader:'jsx'},bundle:true,loader:{'.js':'jsx'},jsx:'automatic',define:{'process.env.NEXT_PUBLIC_INBOX_TOKEN':'"synthetic"','process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_BRAIN_MACHINE_ENABLED':'"on"','process.env.NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED':'"off"'},outfile:join(temp,'app.js')});
const server=createServer(async(req,res)=>{
 if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript; charset=utf-8');res.end(await readFile(join(temp,'app.js')));return;}
 if(req.url==='/api/brain-machine'){
  let text='';for await(const chunk of req)text+=chunk;const input=JSON.parse(text);calls.push(input);
  let result;
  if(denied){res.statusCode=403;result={ok:false,code:'scope_denied'};}
  else if(input.action==='load')result={ok:true,pins:pins(input.saved_id),job:input.saved_id===articles.A?{id:job,user_id:owner,state:revoked?'revoked':'published'}:null,artifact:input.saved_id===articles.A&&!revoked?artifact:null,feedback,feedback_delivery:'pending'};
  else if(input.action==='revoke'){revoked=true;result={ok:true,job_id:job,state:'revoked'};}
  else if(input.action==='feedback'){
   if(!feedback)feedback={event_id:input.event_id,revision:1,value:input.value};
   if(failFeedback){failFeedback=false;res.statusCode=503;result={ok:false,code:'machine_unavailable'};}
   else result={ok:true,feedback};
  }else {res.statusCode=400;result={ok:false,code:'invalid_request'};}
  const finish=()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));};
  if(holdNext&&input.action==='load'){holdNext=false;held=finish;}else finish();return;
 }
 res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--bg-0:#151719;--text:#eee;--primary:#4ecdc4}body{background:#151719;color:#eee;font-family:system-ui;margin:0}button{cursor:pointer}nav{position:relative;z-index:500;background:#222}button:focus-visible,summary:focus-visible{outline:2px solid #4ecdc4}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
});
let browser;
const waitHeld=async()=>{for(let i=0;i<200&&!held;i++)await new Promise(r=>setTimeout(r,10));assert.ok(held);};
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});
 for(const width of [320,768,1024,1440]){
  feedback=null;calls.length=0;denied=false;revoked=false;
  const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('Synthetic analysis A',{exact:true}).waitFor().catch(async e=>{console.error({errors,text:await page.locator('body').innerText(),calls});throw e;});
  const digest=page.getByLabel('AI 阅读梗概');assert.equal(await digest.locator('h3').count(),4);assert.equal(await digest.locator('li').count(),3);assert.equal(await digest.locator('img').count(),0);
  await page.getByText('阅读梗概',{exact:true}).click();await page.getByText('阅读梗概',{exact:true}).click();
  // Reader redesign: on phones "我的记录" is a bottom sheet, collapsed when an article opens.
  const openRecord=async()=>{if(width<700)await page.getByRole('button',{name:/^我的记录/}).dispatchEvent('click');};
  await openRecord();
  await page.getByText('AI 分析，未经人工复核；引用与原文逐字核对，观点尚未验证。',{exact:true}).waitFor();
  await page.getByText('八维评分与依据',{exact:true}).click();assert.equal(await page.locator('dt').count(),8);
  await page.getByText('关键判断与原文引用',{exact:true}).click();await page.getByText('Synthetic claim',{exact:true}).waitFor();
  assert.equal(await page.getByRole('region',{name:'云端 AI 分析'}).getByText('Original body stays here',{exact:true}).count(),9);
  assert.equal(await page.getByText('Original body stays here',{exact:true}).count(),10);
  failFeedback=true;await page.getByRole('button',{name:'有帮助',exact:true}).click();
  // The Reader label row (item 9) can show its own alert in this fixture; wait for the analysis one.
  await page.getByRole('alert').filter({hasNotText:'标注读取失败'}).waitFor();
  await page.getByRole('button',{name:'有帮助',exact:true}).click();await page.getByText('你的反馈：有帮助。已保存到 PA；等待 Brain 回执。',{exact:true}).waitFor();
  const decisions=calls.filter(c=>c.action==='feedback');assert.equal(decisions.length,2);assert.deepEqual(decisions[0],decisions[1],'lost response retries exact event, revision and decision');
  await page.reload();await page.getByText('Synthetic analysis A',{exact:true}).waitFor();await openRecord();await page.getByText('你的反馈：有帮助。已保存到 PA；等待 Brain 回执。',{exact:true}).waitFor();
  assert.equal(calls.filter(c=>c.action==='feedback').length,2,'reload never invents a decision');
  holdNext=true;await page.getByRole('button',{name:'重新加载分析'}).click();await waitHeld();
  await page.getByRole('button',{name:'Article B',exact:true}).click();held();held=null;
  await page.getByText('此文尚无云端分析。',{exact:true}).waitFor();assert.equal(await page.getByText('Synthetic analysis A',{exact:true}).count(),0);
  assert.equal(calls.filter(c=>c.action==='enqueue').length,0,'opening a reader never authorizes external processing');
  await page.getByRole('button',{name:'Article A',exact:true}).click();await page.getByText('Synthetic analysis A',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Change displayed source',exact:true}).click();await page.getByText('正文版本已变化，请重新加载文章。',{exact:true}).waitFor();
  assert.equal(await page.getByText('Synthetic analysis A',{exact:true}).count(),0,'same article with changed displayed body hides old analysis');
  denied=true;await page.getByRole('button',{name:'重新加载分析'}).click();await page.getByText('请登录后查看分析。',{exact:true}).waitFor();
  assert.equal(await page.getByText('Synthetic analysis A',{exact:true}).count(),0,'session failure hides prior analysis');
  await page.getByRole('button',{name:'重新加载分析'}).focus();await page.keyboard.press('Enter');
  await page.getByText('请登录后查看分析。',{exact:true}).waitFor();assert.equal(errors.length,0,errors.join('\n'));
  denied=false;await page.reload();await page.getByText('Synthetic analysis A',{exact:true}).waitFor();await openRecord();
  await page.getByText('停止或撤回本次分析',{exact:true}).click();await page.getByRole('button',{name:'撤回本次任务授权'}).click();
  await page.getByRole('button',{name:'重新授权分析（可能再次产生调用）'}).waitFor();
  assert.equal(await page.getByText('Synthetic analysis A',{exact:true}).count(),0);
  assert.equal(calls.filter(c=>c.action==='revoke').length,1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal page overflow');
  console.log(`PASS Chromium ${width}: actual ReadingPanel labels, eight dimensions, exact citations, original preservation, lost-response feedback replay, reload, article race, session denial and keyboard reload`);
  await context.close();
 }
}finally{held?.();await browser?.close();await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
