import { SEED_TRANSLATION_RECIPE as TRANSLATION_RECIPE } from '../__tests__/helpers/seed-contracts.js';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import {fixtureScopePrelude} from './lib/fixture-scope.mjs'; // per-user local storage (design §3.7)

// Actual hook + legacy ReadingPanel in Chromium. Synthetic HTTP, cache and
// parent selection only; database behavior belongs to the separate PG harness.
const temp = await mkdtemp(join(tmpdir(),'pa-translation-ui-'));
const out = resolve(process.env.KNOWLEDGE_UI_EVIDENCE || 'artifacts/knowledge-reader','translations');
await mkdir(out,{recursive:true});
const source={item_id:'item-a',revision_id:'revision-a',body_hash:'hash-a',capture_epoch:1,target_language:'zh',recipe_version:TRANSLATION_RECIPE};
const artifact={id:'artifact-a',item_id:'item-a',capture_epoch:1,target_language:'zh',recipe_version:TRANSLATION_RECIPE,revision_id:'revision-a',body_hash:'hash-a',bilingual_body:'Original A\n\n双语译文 A\n\n```text\n' + 'x'.repeat(240) + '\n```\n\n<img src="/bad-image" onerror="document.documentElement.dataset.translationScriptExecuted=1">'};
let holdLoad=false,holdTranslate=false,lateLoad,lateTranslate;
const seen = async predicate => {
  for(let attempt=0;attempt<100;attempt++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}
  throw new Error('Synthetic request did not arrive');
};
const responseA=()=>({content:'Original A',source_revision:source,translations:[artifact]});
await build({
  stdin:{contents:`${fixtureScopePrelude()}import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import ReadingPanel from ${JSON.stringify(resolve('apps/web/components/knowledge/ReadingPanel.jsx'))};
    import {useTranslationReader} from ${JSON.stringify(resolve('apps/web/components/knowledge/useTranslationReader.js'))};
    const repo={getCachedArticleContent:async()=>null,setArticleContent:async()=>{}};
    const noop=()=>{};
    function Fixture(){const [id,setId]=useState('A');const reader=useTranslationReader(id,{'Content-Type':'application/json'},repo);
      return <><nav><button onClick={()=>setId('A')}>Select A</button><button onClick={()=>setId('B')}>Select B</button></nav>
        <ReadingPanel article={{id,title:'Article '+id,read_at:'2026-09-21',tags:[]}} content={reader.content} loading={reader.loading}
          translating={reader.translating} onTranslate={reader.translateArticle} translation={reader.translation} translationStatus={reader.translationStatus}
          contentVersion={reader.version} onContentVersion={reader.selectVersion} onClose={noop}
          onToggleRead={noop} onArchive={noop} onToggleStar={noop} onTtsToggle={noop} onTtsStop={noop} ttsState='idle'
          isMobile={innerWidth<700}/></>;
    }createRoot(document.getElementById('root')).render(<Fixture/>);`,resolveDir:resolve('apps/web'),loader:'jsx'},
  bundle:true,jsx:'automatic',loader:{'.js':'jsx'},outfile:join(temp,'app.js'),
  define:{'process.env.NODE_ENV':'"production"','process.env.NEXT_PUBLIC_INBOX_TOKEN':'"synthetic"',
    'process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED':'"off"','process.env.NEXT_PUBLIC_BRAIN_MACHINE_ENABLED':'"off"'},
});
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
  if(req.url?.startsWith('/api/knowledge-content')) {
    if(new URL(req.url,'http://localhost').searchParams.get('id')==='A') {
      if(holdLoad) {lateLoad=()=>json(responseA());return;}
      return json(responseA());
    }
    return json({content:'Original B',translations:[]});
  }
  if(req.url==='/api/knowledge-translate') {
    const finish=()=>{res.setHeader('Content-Type','text/event-stream');res.end(`data: ${JSON.stringify({ok:true,content:artifact.bilingual_body,artifact,source_revision:source})}\n\n`);};
    if(holdTranslate){lateTranslate=finish;return;}return finish();
  }
  if(req.url?.startsWith('/api/'))return json({workspaces:[]});
  if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(await readFile(join(temp,'app.js')));return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="background:#202025;color:white"><div id="root"></div><script src="/app.js"></script></body></html>');
});
let browser;
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  browser=await chromium.launch({headless:true});const page=await browser.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  // Never allow a fixture to make external requests.
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  const url=`http://127.0.0.1:${server.address().port}`;
  for(const width of [390,1440]) {
    await page.setViewportSize({width,height:1000});await page.goto(url);
    await page.getByRole('button',{name:'双语译文',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'原文',exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'双语译文',exact:true}).click();
    await page.getByText('双语译文 A',{exact:true}).waitFor();
    assert.equal(await page.getByRole('group',{name:'阅读版本'}).getAttribute('data-source-revision'),'revision-a');
    const codeLayout = await page.locator('pre').evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth, overflow: getComputedStyle(el).overflowX }));
    assert.ok(codeLayout.width >= codeLayout.scroll || ['auto','scroll'].includes(codeLayout.overflow), 'code wraps or scrolls rather than clipping');
    assert.equal(await page.locator('html').getAttribute('data-translation-script-executed'), null, 'provider HTML never executes');
    assert.equal(await page.locator('img').count(), 0, 'raw provider HTML never creates DOM images');

    await page.screenshot({path:join(out,`translation-${width}.png`),fullPage:true});
    await page.getByRole('button',{name:'原文',exact:true}).click();
    assert.equal(await page.getByText('双语译文 A',{exact:true}).count(),0);
    await page.reload();await page.getByRole('button',{name:'双语译文',exact:true}).waitFor();
  }
  // Held server responses are released after switching the actual selected item.
  await page.setViewportSize({width:1440,height:1000});await page.goto(url);
  await page.getByRole('button',{name:'翻译',exact:true}).waitFor();holdTranslate=true;
  await page.getByRole('button',{name:'翻译',exact:true}).click();
  await seen(()=>lateTranslate);
  await page.getByRole('button',{name:'Select B',exact:true}).click();await page.getByText('Original B',{exact:true}).waitFor();
  lateTranslate?.();holdTranslate=false;
  holdLoad=true;await page.getByRole('button',{name:'Select A',exact:true}).click();
  await page.getByText('加载全文...',{exact:true}).waitFor();await seen(()=>lateLoad);
  await page.getByRole('button',{name:'Select B',exact:true}).click();await page.getByText('Original B',{exact:true}).waitFor();
  lateLoad?.();holdLoad=false;
  assert.equal(await page.getByText('双语译文 A',{exact:true}).count(),0);
  assert.equal(await page.getByRole('group',{name:'阅读版本'}).count(),0);
  assert.deepEqual(errors,[]);
  await writeFile(join(out,'verification.json'),JSON.stringify({passed:true,backend:'synthetic HTTP; no provider or real database',checks:['reload and original/translation selection at 390/1440','source revision metadata','stale load and translation after selection','untrusted HTML remains text','long code wraps or scrolls'],pageErrors:errors},null,2));
  console.log('PASS Chromium translation reader: reload, version switch, stale responses');
} finally {
  lateLoad?.();lateTranslate?.();await browser?.close();server.closeAllConnections();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
