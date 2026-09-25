// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import PersonalArticleNotes from '../components/knowledge/PersonalArticleNotes.jsx';
let host,root,requests;
const fixture=(id='A')=><PersonalArticleNotes savedId={id} accountKey="owner"/>;
const settle=(r,data,status=200)=>act(async()=>r.resolve(Response.json(data,{status})));
const record=(id='A',extra={})=>({ok:true,saved_id:id,revision:1,keywords:['合成'],note:'原笔记',judgment:'verify',...extra});
const click=text=>act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===text).click());
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);requests=[];vi.stubGlobal('fetch',vi.fn((url,options)=>new Promise(resolve=>requests.push({url,options,resolve}))));host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it('loads persisted fields and retries the identical uncertain save without allowing edits',async()=>{
 await act(async()=>root.render(fixture()));await settle(requests[0],record());
 expect(host.querySelector('textarea').value).toBe('原笔记');await click('保存我的记录');const command=requests[1].options.body;
 await settle(requests[1],{ok:false,code:'NOTES_UNAVAILABLE'},503);expect(host.querySelector('fieldset').disabled).toBe(true);
 await click('重试同一次保存');expect(requests[2].options.body).toBe(command);await settle(requests[2],record('A',{revision:2}));expect(host.textContent).toContain('已保存到 PA');
 await act(async()=>{root.unmount();root=createRoot(host);root.render(fixture());});await settle(requests[3],record('A',{revision:2}));expect(host.querySelector('textarea').value).toBe('原笔记');
});
it('retains draft across conflict reload and rejects delayed responses for another article',async()=>{
 await act(async()=>root.render(fixture()));await settle(requests[0],record());await click('保存我的记录');
 await settle(requests[1],{ok:false,code:'VERSION_CONFLICT'},409);await click('读取最新版本，保留草稿');await settle(requests[2],record('A',{revision:3,note:'另一处'}));
 expect(host.querySelector('textarea').value).toBe('原笔记');await click('保存我的记录');expect(JSON.parse(requests[3].options.body).expected_revision).toBe(3);
 await act(async()=>root.render(fixture('B')));await settle(requests[3],record('A',{revision:4,note:'不应出现'}));expect(host.querySelector('textarea').value).toBe('');await settle(requests[4],record('B',{note:'B笔记'}));expect(host.querySelector('textarea').value).toBe('B笔记');
});
it('can escape a persistent uncertain failure by reloading without losing the draft',async()=>{
 await act(async()=>root.render(fixture()));await settle(requests[0],record());await click('保存我的记录');const old=JSON.parse(requests[1].options.body);
 await settle(requests[1],{ok:false,code:'NOTES_UNAVAILABLE'},503);await click('读取最新版本，保留草稿');await settle(requests[2],record('A',{revision:2,note:'服务器副本'}));
 expect(host.querySelector('textarea').value).toBe('原笔记');expect(host.querySelector('fieldset').disabled).toBe(false);
 await click('保存我的记录');const next=JSON.parse(requests[3].options.body);expect(next.event_id).not.toBe(old.event_id);expect(next.expected_revision).toBe(2);
 await settle(requests[3],record('A',{revision:3}));
});
