import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {createHandler} from '../app/api/lib/brain-reading/http.js';
export async function verifyBrowser(service,owner,hooks={}){
 const temp=await mkdtemp(join(tmpdir(),'pa-reading-browser-'));
 const evidence=process.env.BRAIN_READING_SCREENSHOTS;
 if(evidence)await mkdir(evidence,{recursive:true});
 await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import App from ${JSON.stringify(resolve('apps/web/components/knowledge/BrainReadingToday.jsx'))};createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:resolve('apps/web'),loader:'jsx'},bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},outfile:join(temp,'app.js')});
 let loopEnabled=true;
 const handler=createHandler({env:()=>({BRAIN_READING_ENABLED:'owner',BRAIN_DAILY_LOOP_ENABLED:loopEnabled?'owner':undefined,OWNER_USER_ID:owner}),authenticate:async()=>({userId:owner,source:'session'}),service:()=>service});
 let lost=false,dailyUnavailable=false;const calls=[];
 const server=createServer(async(req,res)=>{
  if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
  if(req.url==='/api/brain-reading'){
   const parts=[];for await(const p of req)parts.push(p);const body=Buffer.concat(parts);const input=JSON.parse(body);calls.push(input);
   if(dailyUnavailable&&input.action==='daily'){dailyUnavailable=false;res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,code:'READING_UNAVAILABLE'}));return;}
   const response=await handler(new Request(`http://127.0.0.1:${server.address().port}${req.url}`,{method:'POST',headers:req.headers,body}));
   if(lost&&(input.action==='event'||input.action==='action_create'||input.action==='action_complete'||(input.action==='actions'&&input.input.operation==='save'))){lost=false;res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,code:'READING_UNAVAILABLE'}));return;}
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());return;
  }
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><div id="root"></div><script src="/app.js"></script></body></html>');
 });
 let browser;
 try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});
  for(const width of [320,768,1024,1440]){
   await hooks.beforeViewport?.();
   const context=await browser.newContext({viewport:{width,height:1100}});const page=await context.newPage(),errors=[];
   page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
   dailyUnavailable=true;await page.goto(`http://127.0.0.1:${server.address().port}`);
   await page.getByRole('region',{name:'推荐阅读清单'}).waitFor();
   await page.getByText('今日自动准备暂不可用，你仍可手动阅读或重试。',{exact:true}).waitFor();
   await page.getByRole('button',{name:'检查 / 重试今日准备',exact:true}).click();
   await page.getByText(/今日清单已准备/).waitFor();
   if(hooks.exposureCount){
    await page.locator('[data-reading-hash]').first().scrollIntoViewIfNeeded();
    for(let attempt=0;attempt<60 && hooks.exposureCount()===0;attempt++)await new Promise(r=>setTimeout(r,100));
    assert.ok(hooks.exposureCount()>0,'visible card produces a committed exposure through real HTTP and SQL');
   }
   const interests=page.locator('details').filter({has:page.getByText('我的问题与兴趣',{exact:true})});
   // Empty profiles expand by default; verify both that contract and manual toggling.
   assert.equal(await interests.getAttribute('open'),'','empty profile expands interests by default');
   await interests.locator('summary').click();
   await page.getByLabel('AI 工程',{exact:true}).waitFor({state:'hidden'});
   await interests.locator('summary').click();
   await page.getByLabel('AI 工程',{exact:true}).waitFor({state:'visible'});
   await page.getByLabel('AI 工程',{exact:true}).selectOption('more');
   await page.getByText(/匹配明确兴趣 · 质量/).first().waitFor();
   lost=true;await page.getByRole('button',{name:'有帮助',exact:true}).first().click();
   await page.getByRole('button',{name:'重试未确认的操作'}).waitFor();
   const first=calls.filter(c=>c.action==='event').at(-1);await page.getByRole('button',{name:'重试未确认的操作'}).click();
   await page.getByRole('button',{name:'有帮助 ✓',exact:true}).first().waitFor();
   assert.deepEqual(calls.filter(c=>c.action==='event').at(-1),first,'lost response retries the same event');
   await page.getByLabel(/^读后下一步：/).first().fill('核对财报假设后再做决定');
   lost=true;await page.getByRole('button',{name:'保存行动草稿'}).first().click();
   await page.getByRole('button',{name:'重试未确认的操作'}).waitFor();
   const draftRequest=calls.filter(c=>c.action==='actions'&&c.input.operation==='save').at(-1);
   await page.getByRole('button',{name:'重试未确认的操作'}).click();
   await page.getByRole('button',{name:'采纳这项行动'}).waitFor();
   assert.deepEqual(calls.filter(c=>c.action==='actions'&&c.input.operation==='save').at(-1),draftRequest);
   await page.getByLabel('修改行动草稿').fill('先核对财报原始数据，再整理假设');
   assert.equal(await page.getByRole('button',{name:'采纳这项行动'}).isDisabled(),true);
   await page.getByRole('button',{name:'保存修改'}).click();
   await page.getByRole('button',{name:'采纳这项行动'}).click();
   await page.getByText(/^已采纳/).waitFor();
   await page.reload();await page.getByText(/^已采纳/).waitFor();
   assert.match(await page.getByRole('link',{name:/核对原文：/}).getAttribute('href'),/^\/knowledge\?open=[0-9a-f-]{36}$/);
   await page.getByRole('button',{name:'创建执行任务',exact:true}).click();
   assert.equal((await service.loop_state(owner,{epoch:(await service.state(owner)).state.profile.epoch,runtime_generation:1})).actions.length,0,'confirmation must precede task creation');
   lost=true;await page.getByRole('button',{name:'确认创建任务',exact:true}).click();
   await page.getByRole('button',{name:'重试未确认的操作'}).waitFor();
   const taskRequest=calls.filter(c=>c.action==='action_create').at(-1);
   await page.getByRole('button',{name:'重试未确认的操作'}).click();
   await page.getByLabel('行动结果',{exact:true}).waitFor();
   assert.deepEqual(calls.filter(c=>c.action==='action_create').at(-1),taskRequest);
   await page.getByLabel('行动结果',{exact:true}).fill('核对完成，缺一项来源，暂缓判断');
   lost=true;await page.getByRole('button',{name:'记录结果并完成任务',exact:true}).click();
   await page.getByRole('button',{name:'重试未确认的操作'}).waitFor();
   const resultRequest=calls.filter(c=>c.action==='action_complete').at(-1);
   await page.getByRole('button',{name:'重试未确认的操作'}).click();
   await page.getByText('实际结果：核对完成，缺一项来源，暂缓判断',{exact:true}).waitFor();
   assert.deepEqual(calls.filter(c=>c.action==='action_complete').at(-1),resultRequest);
   await page.reload();await page.getByText('实际结果：核对完成，缺一项来源，暂缓判断',{exact:true}).waitFor();
   await page.getByText('阅读：未标记已读 · 价值：有帮助 · 行动：已完成',{exact:true}).waitFor();
   loopEnabled=false;await page.reload();await page.getByText(/^已采纳/).waitFor();
   assert.equal(await page.getByRole('region',{name:'每日准备与行动结果'}).count(),0);
   let warned=false;page.once('dialog',async dialog=>{warned=true;await dialog.dismiss();});
   await page.getByRole('button',{name:'重新打开草稿',exact:true}).click();assert.equal(warned,true,'dormant results still require withdrawal confirmation');
   assert.equal((await service.actions(owner,{operation:'list',epoch:(await service.state(owner)).state.profile.epoch,runtime_generation:1})).actions[0].status,'accepted');
   loopEnabled=true;await page.reload();await page.getByText('实际结果：核对完成，缺一项来源，暂缓判断',{exact:true}).waitFor();

   const before=await service.state(owner);assert.equal(before.state.profile.revision,1,'value did not train profile');
   await page.getByRole('button',{name:'已读完',exact:true}).first().click();
   await page.getByText(/当前没有适合装入预算的资料/).waitFor();
   await page.getByRole('button',{name:'撤销上一次明确操作'}).click();await page.getByRole('button',{name:'已读完',exact:true}).first().waitFor();
   await page.getByLabel('阅读预算',{exact:true}).selectOption('60');
   await page.getByRole('button',{name:'换一批'}).isEnabled();
   await page.waitForFunction(()=>!document.querySelector('select[aria-label="阅读预算"]').disabled);
   assert.ok(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth+1),'no horizontal overflow');
   await page.getByRole('button',{name:'换一批'}).focus();await page.keyboard.press('Enter');
   await page.waitForFunction(()=>!document.querySelector('select[aria-label="阅读预算"]').disabled);
   if(evidence)await page.screenshot({path:join(evidence,`reading-${width}.png`),fullPage:true});
   await page.getByRole('button',{name:'清除画像与推荐记录'}).click();hooks.failClearOnce?.();await page.getByRole('button',{name:'确认清除',exact:true}).click();
   if(hooks.failClearOnce){await page.getByRole('button',{name:'继续完成清除'}).waitFor();assert.equal(await page.getByRole('region',{name:'推荐阅读清单'}).count(),0);const operation=calls.filter(c=>c.action==='clear').at(-1);await page.getByRole('button',{name:'继续完成清除'}).click();await page.getByRole('button',{name:'清除画像与推荐记录'}).waitFor();assert.deepEqual(calls.filter(c=>c.action==='clear').at(-1),operation);}
   await page.getByRole('button',{name:'清除画像与推荐记录'}).waitFor();
   await page.waitForFunction(()=>!document.querySelector('select[aria-label="阅读预算"]').disabled);
   const after=await service.state(owner);assert.equal(after.state.profile.revision,0);assert.deepEqual(after.state.values,{});assert.equal((await service.actions(owner,{operation:'list',epoch:after.state.profile.epoch,runtime_generation:after.runtime_generation})).actions.length,0);
   // A pre-clear response arriving late must not repopulate the first tab.
   await page.getByRole('button',{name:'换一批',exact:true}).click();await page.getByRole('region',{name:'推荐阅读清单'}).waitFor();
   let releasePlan,planHeld;const held=new Promise(r=>{planHeld=r;});let hold=true;
   await page.route('**/api/brain-reading',async route=>{
    if(hold&&route.request().postDataJSON()?.action==='plan'){hold=false;const response=await route.fetch();await new Promise(r=>{releasePlan=()=>route.fulfill({response}).then(r);planHeld();});}
    else await route.continue();
   });
   await page.getByRole('button',{name:'换一批',exact:true}).click();await held;
   const second=await context.newPage();await second.goto(`http://127.0.0.1:${server.address().port}`);await second.getByRole('region',{name:'推荐阅读清单'}).waitFor();
   await second.getByRole('button',{name:'清除画像与推荐记录'}).click();await second.getByRole('button',{name:'确认清除',exact:true}).click();
   await second.getByRole('button',{name:'清除画像与推荐记录'}).waitFor();
   await releasePlan();await page.waitForFunction(()=>!document.querySelector('select[aria-label="阅读预算"]').disabled);
   assert.equal(await page.getByRole('region',{name:'推荐阅读清单'}).count(),0,'late old plan stays hidden after another tab clears');
   await page.getByRole('button',{name:'换一批',exact:true}).click();await page.getByRole('region',{name:'推荐阅读清单'}).waitFor();
   assert.equal(calls.filter(c=>c.action==='plan').at(-1).epoch,(await service.state(owner)).state.profile.epoch,'first tab converges to the new epoch');
   await second.close();
   // Another device/restore does not broadcast. Hold each private response in turn.
   for(const delayedAction of ['plan','loop_state']){
    const state=await service.state(owner), scope={epoch:state.state.profile.epoch,runtime_generation:state.runtime_generation};
    const rp=await service.plan(owner,{...scope,request_id:randomUUID(),budget_minutes:90,include_completed:false,refresh:false});
    const draft={...scope,operation:'save',action_id:randomUUID(),request_id:randomUUID(),expected_revision:0,plan_id:rp.plan.plan_id,canonical_id:rp.plan.selected[0].canonical_id,text:'Synthetic remote-clear intent',status:'draft'};
    await service.actions(owner,draft);await service.actions(owner,{...draft,request_id:randomUUID(),expected_revision:1,status:'accepted'});
    const execution=await service.action_create(owner,{...scope,draft_id:draft.action_id,request_id:randomUUID(),expected_revision:2,confirmed:true});
    await service.action_complete(owner,{...scope,action_id:execution.action_id,request_id:randomUUID(),expected_revision:0,result:'Synthetic remote-clear result'});
    await page.reload();await page.getByText('实际结果：Synthetic remote-clear result',{exact:true}).waitFor();await page.getByRole('region',{name:'推荐阅读清单'}).waitFor();
    let release,heldSignal;const responseHeld=new Promise(r=>{heldSignal=r;});let capture=true;
    await page.route('**/api/brain-reading',async route=>{
     if(capture&&route.request().postDataJSON()?.action===delayedAction){capture=false;const response=await route.fetch();await new Promise(r=>{release=()=>route.fulfill({response}).then(r);heldSignal();});}
     else await route.continue();
    });
    await page.getByRole('button',{name:'换一批',exact:true}).click();await responseHeld;
    assert.equal(await page.getByText('实际结果：Synthetic remote-clear result',{exact:true}).count(),1,'pre-clear private result is actually visible');
    const clearState=await service.state(owner);
    await service.clear(owner,{...scope,event_id:randomUUID(),expected_revision:clearState.state.profile.revision});
    await release();await page.waitForFunction(()=>!document.querySelector('select[aria-label="阅读预算"]').disabled);
    assert.equal(await page.getByText('实际结果：Synthetic remote-clear result',{exact:true}).count(),0,'no-broadcast clear fences the delayed private payload');
    assert.equal(await page.getByRole('region',{name:'推荐阅读清单'}).count(),0);
    await page.getByText('阅读后写下下一步，保存到这里。',{exact:true}).waitFor();
    await page.getByRole('button',{name:'换一批',exact:true}).click();await page.getByRole('region',{name:'推荐阅读清单'}).waitFor();
    assert.equal(calls.filter(c=>c.action==='plan').at(-1).epoch,(await service.state(owner)).state.profile.epoch,'no-broadcast reconciliation advances the next request');
   }

   assert.deepEqual(errors,[]);await context.close();
  }
  console.log('PASS: browser real HTTP + PostgreSQL, 320/768/1024/1440, explicit preference/value/completion/undo/clear, lost receipt retry, keyboard, no overflow');
 }finally{await browser?.close();await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
}
