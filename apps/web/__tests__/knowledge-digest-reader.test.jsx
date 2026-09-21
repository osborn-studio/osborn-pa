// @vitest-environment jsdom
import { webcrypto, createHash } from 'node:crypto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { useDigestReader } from '../components/knowledge/useDigestReader.js';
import ReadingPanel from '../components/knowledge/ReadingPanel.jsx';
vi.mock('../components/knowledge/WorkspaceAssign',()=>({default:()=>null}));
let root,host,requests,state;
const source={item_id:'item',revision_id:'rev',body_hash:'hash',capture_epoch:1};
const artifact={id:'artifact',...source,digest:{oneLiner:'Current digest'}};
function Fixture({id='A',revision=source,account='owner'}) {
 state=useDigestReader(id,{},revision,'Original body',account);
 return id ? <ReadingPanel article={{id,title:id,read_at:'read'}} content="Original body" ttsState="idle" digest={{oneLiner:'Old digest'}} digestReader={state}/> : null;
}
const render=props=>act(async()=>root.render(<Fixture {...props}/>));
const settle=(r,data,status=200)=>act(async()=>r.resolve(new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}})));
const click=label=>act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===label).click());
beforeEach(()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);requests=[];
 vi.stubGlobal('fetch',vi.fn((url,options)=>new Promise(resolve=>requests.push({url,options,resolve}))));
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it('loads cached artifact, labels legacy/current, keeps original and reloads without generate',async()=>{
 await render({});expect(JSON.parse(requests[0].options.body).action).toBe('load');expect(requests[0].options.cache).toBe('no-store');
 await settle(requests[0],{ok:true,artifact,generation_enabled:true});expect(host.textContent).toContain('Current digest');expect(host.textContent).toContain('未版本化');expect(host.textContent).toContain('Original body');
 expect(host.textContent).not.toContain('生成当前版本摘要');await click('重新加载摘要');expect(JSON.parse(requests[1].options.body).action).toBe('load');await settle(requests[1],{ok:true,artifact});
});
it('explicit generation and unavailable failures are visible',async()=>{
 await render({});await settle(requests[0],{ok:true,artifact:null,generation_enabled:true});await click('生成当前版本摘要');expect(JSON.parse(requests[1].options.body).action).toBe('generate');
 await settle(requests[1],{ok:false,error:'DIGEST_SOURCE_TOO_LARGE'},413);expect(host.textContent).toContain('正文超过摘要处理上限');expect(host.textContent).toContain('Old digest');
});
it('discards A-B-A stale load and generation responses',async()=>{
 await render({});await settle(requests[0],{ok:true,artifact:null,generation_enabled:true});await click('生成当前版本摘要');const pending=requests[1];
 await render({id:'B'});await render({id:'A'});await settle(pending,{ok:true,artifact});expect(host.textContent).not.toContain('Current digest');
 await settle(requests[3],{ok:true,artifact});expect(host.textContent).toContain('Current digest');
});
it('discards revision/epoch/account/close/disposed responses and never persists artifacts',async()=>{
 await render({});const initial=requests[0];await render({revision:{...source,revision_id:'new',capture_epoch:2}});await settle(initial,{ok:true,artifact});expect(host.textContent).not.toContain('Current digest');
 await settle(requests[1],{ok:true,artifact});expect(host.textContent).toContain('正文版本已变化');
 await render({account:'other'});const foreign=requests.at(-1);await render({id:null});await settle(foreign,{ok:true,artifact});expect(host.textContent).toBe('');
 await render({});const disposed=requests.at(-1);await act(async()=>root.unmount());root=createRoot(host);await settle(disposed,{ok:true,artifact});expect(host.textContent).toBe('');
});

it('binds newly captured content without translation pins and rejects a later revision',async()=>{
 vi.stubGlobal('crypto',webcrypto);
 const pins={...source,body_hash:createHash('sha256').update('Original body').digest('hex')};
 await render({revision:null});await settle(requests[0],{ok:true,artifact:null,source_revision:pins,generation_enabled:true});
 // WebCrypto settles asynchronously outside React's microtask flush.
 await act(async()=>{await new Promise(r=>setTimeout(r,20));});
 await click('生成当前版本摘要');expect(JSON.parse(requests[1].options.body).action).toBe('generate');
 await settle(requests[1],{ok:true,source_revision:{...pins,revision_id:'new'},artifact:{...artifact,...pins,revision_id:'new'}});
 await act(async()=>{await new Promise(r=>setTimeout(r,20));});expect(host.textContent).toContain('正文版本已变化');expect(host.textContent).not.toContain('Current digest');
});

it('does not fetch or generate before the loaded account is known',async()=>{
 await render({account:''});expect(requests).toHaveLength(0);await act(async()=>state.reload());expect(requests).toHaveLength(0);
 await render({account:'owner'});expect(requests).toHaveLength(1);
});

it('sends exactly the four canonical pins, excluding translation recipe metadata',async()=>{
 await render({revision:{...source,target_language:'zh',recipe_version:'translation-v1'}});await settle(requests[0],{ok:true,artifact:null,source_revision:source,generation_enabled:true});
 await click('生成当前版本摘要');expect(JSON.parse(requests[1].options.body).source_revision).toEqual(source);
});
