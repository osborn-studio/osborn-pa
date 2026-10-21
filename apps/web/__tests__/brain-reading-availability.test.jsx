// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import BrainReadingToday from '../components/knowledge/BrainReadingToday.jsx';
let host,root,fetcher;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it('shows setup status rather than an empty collection, and retries without personal mutations',async()=>{
 fetcher.mockResolvedValue(Response.json({ok:true,state:null,availability:'not_enabled',policy_enabled:false}));
 await act(async()=>root.render(<BrainReadingToday/>));expect(host.textContent).toContain('不表示你的资料库没有文章');
 expect(host.querySelector('select').closest('[hidden]')).not.toBeNull();expect(host.querySelector('a[href="/knowledge"]')).not.toBeNull();
 fetcher.mockResolvedValue(Response.json({ok:true,state:null,availability:'not_enabled',policy_enabled:false}));
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='重新检查阅读服务').click());
 expect(fetcher).toHaveBeenCalledTimes(2);for(const [,options] of fetcher.mock.calls)expect(JSON.parse(options.body)).toEqual({action:'state'});
});
it('failed startup remains retryable and never claims zero matching articles',async()=>{
 fetcher.mockRejectedValue(new Error('offline'));await act(async()=>root.render(<BrainReadingToday/>));
 expect(host.textContent).toContain('本次没有取得有效的推荐结果');expect(host.textContent).not.toContain('当前阅读条件没有选出文章');
 fetcher.mockResolvedValue(Response.json({ok:true,state:null,availability:'not_enabled',policy_enabled:false}));
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='重新检查阅读服务').click());expect(host.textContent).toContain('今日阅读尚未开放');
});
it('an authenticated account without the feature is told so, not asked to log in; a real 401 still asks to log in',async()=>{
 fetcher.mockResolvedValue(Response.json({ok:false,code:'FEATURE_UNAVAILABLE'},{status:403}));
 await act(async()=>root.render(<BrainReadingToday/>));
 expect(host.textContent).toContain('该功能尚未对你的账号开放');expect(host.textContent).not.toContain('请先登录');
 await act(async()=>root.unmount());root=createRoot(host);
 fetcher.mockResolvedValue(Response.json({ok:false,code:'SESSION_REQUIRED'},{status:401}));
 await act(async()=>root.render(<BrainReadingToday/>));
 expect(host.textContent).toContain('请先登录你的 PA 账号');
});
