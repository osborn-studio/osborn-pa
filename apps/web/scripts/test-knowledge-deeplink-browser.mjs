import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {fixtureScopePrelude} from './lib/fixture-scope.mjs'; // per-user local storage (design §3.7)
const id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const missing='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const article={id,title:'不在第一页的文章',content:'这是一篇保留原文的测试文章。',tags:[],read_at:'2026-09-24',starred_at:null,bridge_revision:7,url:'https://example.org/source',created_at:'2026-09-24'};
const temp=await mkdtemp(join(tmpdir(),'pa-deeplink-'));
const reads=[],writes=[];
await build({stdin:{contents:`${fixtureScopePrelude()}import React from 'react';import {createRoot} from 'react-dom/client';import Page from ${JSON.stringify(resolve('apps/web/app/knowledge/page.js'))};createRoot(document.getElementById('root')).render(React.createElement(Page));`,resolveDir:resolve('apps/web'),loader:'jsx'},bundle:true,loader:{'.js':'jsx'},jsx:'automatic',define:{'process.env.NEXT_PUBLIC_INBOX_TOKEN':'"synthetic"','process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_BRAIN_MACHINE_ENABLED':'"off"'},outfile:join(temp,'app.js')});
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
 if(url.pathname.startsWith('/api/')){
  res.setHeader('Content-Type','application/json');
  if(url.pathname==='/api/knowledge-list'){await new Promise(r=>setTimeout(r,150));res.end(JSON.stringify({articles:[],total:1000,pages:50,filters:{tags:[],folders:[]}}));return;}
  if(url.pathname==='/api/knowledge-content'){reads.push(url.searchParams.get('id'));if(url.searchParams.get('id')===id)res.end(JSON.stringify(article));else{res.statusCode=404;res.end('{"error":"Article not found"}');}return;}
  if(req.method!=='GET'){let raw='';for await(const chunk of req)raw+=chunk;writes.push(JSON.parse(raw));res.end('{"ok":true}');return;}
  res.end('{}');return;
 }
 res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script src="/app.js"></script>');
});
let browser;
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));browser=await chromium.launch({headless:true});
 const base=`http://127.0.0.1:${server.address().port}/knowledge`;
 for(const width of [390,1440]){
  const context=await browser.newContext({viewport:{width,height:900}});const page=await context.newPage();
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  writes.length=0;
  await page.goto(`${base}?keep=1&open=${id.toUpperCase()}#reader`);
  await page.getByRole('heading',{name:article.title}).waitFor({timeout:5000});
  assert.equal(new URL(page.url()).searchParams.get('open'),id);
  assert.equal(new URL(page.url()).searchParams.get('keep'),'1');assert.equal(new URL(page.url()).hash,'#reader');
  assert.equal(writes.length,0,'no write at open time for an already-read article; not evidence of human reading');
  await page.getByTitle('收藏',{exact:true}).click();await page.getByTitle('取消收藏',{exact:true}).waitFor();
  await page.getByTitle('取消收藏',{exact:true}).click();await page.getByTitle('收藏',{exact:true}).waitFor();
  await page.getByRole('button',{name:width===390?'已读':'标为未读',exact:true}).click();await page.getByRole('button',{name:width===390?'未读':'✓ 标为已读',exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭文章',exact:true}).click();
  assert.equal(new URL(page.url()).searchParams.has('open'),false);
  await page.waitForTimeout(250);assert.equal(await page.getByRole('heading',{name:article.title}).count(),0,'close does not reopen');
  await page.goto(`${base}?open=${id}`);await page.getByRole('heading',{name:article.title}).waitFor();
  await page.getByRole('button',{name:'归档',exact:true}).click();await page.getByText('1000',{exact:true}).waitFor();
  await page.goto(`${base}?open=${missing}`);await page.getByText('文章无法打开，请确认登录状态或文章是否仍然可用。',{exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:article.title}).count(),0,'no stale metadata from old selection');
  const before=reads.length;await page.goto(`${base}?open=invalid`);await page.waitForTimeout(300);assert.equal(reads.length,before,'invalid UUID cannot fetch content');
  assert.equal(new URL(page.url()).searchParams.has('open'),false);
  console.log(`PASS ${width}: off-page deep link, query/hash preservation, optimistic status, close, missing/invalid source`);
  await context.close();
 }
}finally{await browser?.close();await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
