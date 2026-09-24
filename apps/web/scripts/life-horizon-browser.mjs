import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {validate,readJSON} from '../app/api/lib/life-horizon-v2/protocol.js';
export async function verifyLifeHorizonBrowser(service,user) {
 const temp=await mkdtemp(join(tmpdir(),'pa-lh-browser-'));
 const entry=`import React from 'react';import {createRoot} from 'react-dom/client';import {NextIntlClientProvider} from 'next-intl';import messages from ${JSON.stringify(resolve('apps/web/messages/zh-CN.json'))};import App from ${JSON.stringify(resolve('apps/web/components/today/TodayCommandCenter.jsx'))};createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale="zh-CN" timeZone="UTC" messages={messages}><App/></NextIntlClientProvider>);`;
 await build({stdin:{contents:entry,resolveDir:resolve('apps/web'),loader:'jsx'},bundle:true,loader:{'.js':'jsx'},jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_INBOX_TOKEN':'undefined'},outfile:join(temp,'app.js')});
 let loseNext=false,failRead=false;const writes=[],generations=[];
 const server=createServer(async(req,res)=>{
  try {
   if(req.url==='/app.js'){res.setHeader('content-type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
   if(req.url==='/api/life-horizon/v2') {
    const parts=[];for await(const p of req)parts.push(p);
    const r=new Request(`http://127.0.0.1:${server.address().port}${req.url}`,{method:'POST',headers:req.headers,body:Buffer.concat(parts)});
    const v=validate(await readJSON(r));if(v.action==='read'&&failRead){failRead=false;res.writeHead(503,{'content-type':'application/json'});res.end('{"error":"fixture_read_failure"}');return;}if(v.action==='feedback')writes.push(v);
    const result=await service(user,v);if(v.action==='generate')generations.push(result.decisions.map(d=>d.decisionId));
    if(v.action==='feedback'&&loseNext){loseNext=false;res.writeHead(503,{'content-type':'application/json'});res.end('{"error":"lost_response"}');return;}
    res.setHeader('content-type','application/json');res.end(JSON.stringify({...result,ownerScope:'synthetic-owner'}));return;
   }
   if(req.url?.startsWith('/api/')){res.writeHead(503,{'content-type':'application/json'});res.end('{"error":"fixture_unavailable"}');return;}
   res.setHeader('content-type','text/html');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
  }catch(e){res.writeHead(e.status||503,{'content-type':'application/json'});res.end(JSON.stringify({error:e.code||'unavailable'}));}
 });
 let browser;
 try {
  await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});
  for(const width of [320,768,1024,1440]){
   const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage(),errors=[];
   page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
   failRead=true;
   await page.goto(`http://127.0.0.1:${server.address().port}`);
   const useful=page.getByRole('button',{name:'提交今日反馈：有用',exact:true});await useful.waitFor();
   await page.waitForFunction(()=>!document.querySelector('[aria-label="提交今日反馈：有用"]').disabled);
   await page.getByText('暂时无法读取历史反馈，已生成的建议仍可查看。',{exact:true}).waitFor();
   loseNext=true;await useful.click();await page.getByText('尚未确认保存，请重试同一操作。',{exact:true}).waitFor();
   assert.equal(await page.getByText('已保存到账户。',{exact:true}).count(),0);
   await useful.click();await page.getByText('已保存到账户。',{exact:true}).waitFor();
   assert.deepEqual(writes.at(-2),writes.at(-1),'lost response retry must reuse the committed event');
   await page.getByRole('button',{name:/^已执行：/}).first().click();await page.getByText('已保存：已执行',{exact:true}).waitFor();
   await page.reload();await page.getByText(/上次反馈：/).waitFor();
   await page.getByText('已保存：已执行',{exact:true}).waitFor();assert.deepEqual(generations.at(-2),generations.at(-1));
   await page.getByRole('button',{name:'清除 Life Horizon 建议与反馈',exact:true}).click();await page.getByRole('button',{name:'确认清除',exact:true}).click();
   await page.getByText('建议与反馈已清除，可在需要时重新生成。',{exact:true}).waitFor();
   assert.equal(await page.getByText(/上次反馈：/).count(),0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   assert.deepEqual(errors,[]);await context.close();
  }
  console.log('PASS: Chromium x4, real PostgreSQL feedback, commit/lost response, same-id retry, reload receipt, no page errors or horizontal overflow');
 } finally {if(browser)await browser.close();await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
}
