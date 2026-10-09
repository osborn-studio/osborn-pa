// @vitest-environment jsdom
import { SEED_TRANSLATION_RECIPE as TRANSLATION_RECIPE } from './helpers/seed-contracts.js';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { useTranslationReader } from '../components/knowledge/useTranslationReader.js';
import { _resetScopeForTests, getScopeUserId, setScope } from '../lib/local/scope.js';
import { _configureSessionScopeForTests } from '../lib/local/session-scope.js';
const USER='11111111-1111-4111-8111-111111111111';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
let root, host, requests, cache, state;
const source={item_id:'item',revision_id:'rev',body_hash:'hash',capture_epoch:1,target_language:'zh',recipe_version:TRANSLATION_RECIPE};
const artifact={id:'artifact',item_id:'item',capture_epoch:1,target_language:'zh',recipe_version:TRANSLATION_RECIPE,revision_id:'rev',body_hash:'hash',bilingual_body:'Bilingual'};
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
  // The Reader runs under a signed-in account (design §3.7): content is cached per user.
  _resetScopeForTests();_configureSessionScopeForTests({auth:null});setScope({userId:USER,verified:true});
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();_configureSessionScopeForTests({});});
it('a deep-linked article waits for the account to resolve, then loads under it (design §3.7)',async()=>{
  _resetScopeForTests();
  let answer;
  const auth={getUser:()=>new Promise(resolve=>{answer=()=>resolve({data:{user:{id:USER}},error:null});}),getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})};
  _configureSessionScopeForTests({auth});
  await render('A');
  expect(requests).toHaveLength(0); // nothing requested while the account is unknown
  expect(state.loading).toBe(true);
  await act(async()=>{answer();await new Promise(r=>setTimeout(r,0));});
  expect(getScopeUserId()).toBe(USER);
  expect(requests).toHaveLength(1);
  await settle(requests[0],{content:'Original',source_revision:source,translations:[]});
  expect(host.querySelector('output').textContent).toBe('Original');
  expect(cache.setArticleContent).toHaveBeenCalledWith('A','Original',{userId:USER});
});
it('reload exposes translation while original remains the default and switchable',async()=>{
  await render('A');await settle(requests[0],{content:'Original',source_revision:source,translations:[artifact]});
  expect(host.querySelector('output').textContent).toBe('Original');
  await click('Translation');expect(host.querySelector('output').textContent).toBe('Bilingual');
  await click('Original');expect(host.querySelector('output').textContent).toBe('Original');
  expect(cache.setArticleContent).toHaveBeenCalledWith('A','Original',{ userId: USER }); // bound to the requesting account (design §3.7)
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
  expect(host.querySelector('output').textContent).toBe('Changed original');expect(state.translation).toBeNull();expect(state.translationStatus).toBe('stale');
});
it('completion retains original for switching and never caches bilingual as original',async()=>{
  await render('A');await settle(requests[0],{content:'Original',source_revision:source});await click('Translate');await finish(requests[1]);
  expect(host.querySelector('output').textContent).toBe('Bilingual');await click('Original');
  expect(host.querySelector('output').textContent).toBe('Original');expect(cache.setArticleContent).toHaveBeenCalledTimes(1);
});
it('accepts older artifact epoch after reload, but rejects the wrong target',async()=>{
  await render('A');await settle(requests[0],{content:'Original',source_revision:{...source,capture_epoch:9},translations:[{...artifact,target_language:'en'},artifact]});
  await click('Translation');expect(state.translation).toEqual(artifact);
});
it('shows a stale hint when the selected source changes before completion',async()=>{
  await render('A');await settle(requests[0],{content:'New original',source_revision:{...source,revision_id:'new'}});
  await click('Translate');await finish(requests[1]);expect(state.translationStatus).toBe('stale');expect(state.translation).toBeNull();
});
