// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { useTranslationReader } from '../components/knowledge/useTranslationReader.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
let root, host, requests, cache, state;
const source={item_id:'item',revision_id:'rev',body_hash:'hash',capture_epoch:1};
const artifact={id:'artifact',item_id:'item',capture_epoch:1,revision_id:'rev',body_hash:'hash',bilingual_body:'Bilingual'};
function Fixture({id}) {
  state=useTranslationReader(id,{},cache);
  return <><output>{state.content}</output><button onClick={()=>state.selectVersion('original')}>Original</button><button onClick={()=>state.selectVersion('translation')}>Translation</button><button onClick={()=>state.translateArticle({id})}>Translate</button></>;
}
const render=id=>act(async()=>root.render(<Fixture id={id}/>));
const settle=(r,data)=>act(async()=>r.resolve(new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}})));
const finish=r=>act(async()=>r.resolve(new Response(`data: ${JSON.stringify({ok:true,content:'Bilingual',artifact,source_revision:source})}\n\n`,{headers:{'Content-Type':'text/event-stream'}})));
const click=label=>act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===label).click());
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);requests=[];
  vi.stubGlobal('fetch',vi.fn((url)=>{const d=deferred();requests.push({...d,url});return d.promise;}));
  vi.stubGlobal('alert',vi.fn());
  cache={getCachedArticleContent:vi.fn(async()=>null),setArticleContent:vi.fn(async()=>{})};
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it('reload exposes translation while original remains the default and switchable',async()=>{
  await render('A');await settle(requests[0],{content:'Original',source_revision:source,translations:[artifact]});
  expect(host.querySelector('output').textContent).toBe('Original');
  await click('Translation');expect(host.querySelector('output').textContent).toBe('Bilingual');
  await click('Original');expect(host.querySelector('output').textContent).toBe('Original');
  expect(cache.setArticleContent).toHaveBeenCalledWith('A','Original');
});
it('ignores stale load and translation completion after A -> B -> A selection',async()=>{
  await render('A');const oldLoad=requests[0];await click('Translate');const oldTranslate=requests[1];
  await render('B');await settle(requests[2],{content:'B original'});
  await settle(oldLoad,{content:'Stale A'});await finish(oldTranslate);
  expect(host.querySelector('output').textContent).toBe('B original');
  await render('A');await settle(requests[3],{content:'Fresh A'});
  expect(host.querySelector('output').textContent).toBe('Fresh A');expect(state.translating).toBe(false);
});
it('ignores translation started in previous A selection even after returning to A',async()=>{
  await render('A');await settle(requests[0],{content:'A original',source_revision:source});
  await click('Translate');const old=requests[1];await render('B');await render('A');
  await settle(requests[3],{content:'New A'});await finish(old);
  expect(host.querySelector('output').textContent).toBe('New A');
});
it('late offline cache cannot replace authoritative source or translated view',async()=>{
  const offline=deferred();cache.getCachedArticleContent.mockReturnValue(offline.promise);
  await render('A');await settle(requests[0],{content:'Original',source_revision:source,translations:[artifact]});
  await click('Translation');await act(async()=>offline.resolve('Stale cache'));
  expect(host.querySelector('output').textContent).toBe('Bilingual');
});
it('translation completion waits for reload and refuses a different revision',async()=>{
  await render('A');await click('Translate');await finish(requests[1]);
  await settle(requests[0],{content:'Changed original',source_revision:{...source,revision_id:'new'},translations:[]});
  expect(host.querySelector('output').textContent).toBe('Changed original');expect(state.translation).toBeNull();
});
it('completion retains original for switching and never caches bilingual as original',async()=>{
  await render('A');await settle(requests[0],{content:'Original',source_revision:source});await click('Translate');await finish(requests[1]);
  expect(host.querySelector('output').textContent).toBe('Bilingual');await click('Original');
  expect(host.querySelector('output').textContent).toBe('Original');expect(cache.setArticleContent).toHaveBeenCalledTimes(1);
});
