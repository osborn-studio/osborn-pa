import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const temp=await mkdtemp(join(tmpdir(),'pa-review-browser-'));
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {NextIntlClientProvider} from 'next-intl';import messages from ${JSON.stringify(resolve('apps/web/messages/zh-CN.json'))};import App from ${JSON.stringify(resolve('apps/web/components/review/ReviewView.jsx'))};createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale="zh-CN" timeZone="UTC" messages={messages}><App/></NextIntlClientProvider>);`,resolveDir:resolve('apps/web'),loader:'jsx'},bundle:true,loader:{'.js':'jsx'},jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},outfile:join(temp,'app.js')});
let mode='failed',browser;
const server=createServer(async(req,res)=>{
 if(req.url==='/app.js'){res.setHeader('content-type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
 if(req.url.startsWith('/api/')){
  res.setHeader('content-type','application/json');if(mode==='failed'){res.writeHead(503);res.end('{}');return;}
  const date=new URL(req.url,'http://localhost').searchParams.get('from');
  res.end(JSON.stringify(mode==='zero'&&req.url.includes('/energy?')?[{kind:'energy',date,value:0},{kind:'energy',date,value:null}]:[]));return;
 }
 res.setHeader('content-type','text/html');res.end('<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
});
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});
 for(const width of [320,768,1024,1440]){
  const context=await browser.newContext({viewport:{width,height:1000}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  mode='failed';await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByText('此来源暂时无法加载。',{exact:true}).first().waitFor();
  assert.equal(await page.getByText('此来源暂时无法加载。',{exact:true}).count(),5);
  mode='empty';await page.reload();await page.getByRole('img').first().waitFor();assert.equal(await page.getByText('此来源暂时无法加载。',{exact:true}).count(),0);
  mode='zero';await page.reload();await page.getByText('已排除 1 条无效记录。',{exact:true}).waitFor();assert.equal(await page.getByRole('img',{name:/: 0$/}).count(),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);await context.close();
 }
 console.log('PASS: Review Chromium x4, failed vs empty vs zero, invalid sample exclusion, missing accessible labels, no console errors/overflow');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
