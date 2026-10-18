// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SourceSettings from '../components/knowledge/SourceSettings.jsx';
const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const snapshot=()=>({principal:user,month:'2026-09-01',reset_at:'2026-10-01T00:00:00Z',max_cap_fen:10000,connectors_active:false,providers:{wechat:['operator-test']},policies:['wechat','xiaohongshu','xiaoyuzhou'].map(source=>({source,version:0,enabled:false,ocr_allowed:false,asr_allowed:false,provider:null,monthly_cap_fen:null,held_fen:0,spent_fen:0,frozen:false}))});
let root,host;
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
afterEach(async()=>{if(root)await act(async()=>root.unmount());host?.remove();root=null;});
async function mount(request=vi.fn().mockResolvedValue(snapshot())){
  host=document.createElement('div'); document.body.append(host); root=createRoot(host);
  let authChange; const unsubscribe=vi.fn();
  const getAuth=()=>({auth:{onAuthStateChange:callback=>{authChange=callback;return {data:{subscription:{unsubscribe}}};}}});
  await act(async()=>root.render(<SourceSettings principal={user} request={request} getAuth={getAuth}/>));
  return {request,authChange,unsubscribe};
}
async function save(){await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));}
describe('source settings',()=>{
  it('shows defaults, all sources, explicit cap, UTC usage and disconnected status',async()=>{
    await mount(); expect(host.querySelectorAll('form')).toHaveLength(3);
    expect(host.textContent).toContain('UTC'); expect(host.textContent).toContain('未连接');
    expect(host.querySelector('input[type=checkbox]').checked).toBe(false);
    expect(host.querySelector('input[inputmode=decimal]').value).toBe('');
    expect(host.querySelector('select').value).toBe('');
  });
  it('binds PUT to the principal and only announces saved configuration after success',async()=>{
    const f=await mount(); await save();
    const [,options]=f.request.mock.calls[1]; expect(options.method).toBe('PUT');
    expect(options.headers['X-PA-Expected-Principal']).toBe(user);
    expect(JSON.parse(options.body)).not.toHaveProperty('user_id');
    expect(host.textContent).toContain('配置已保存'); expect(host.textContent).toContain('未连接');
  });
  it.each(['VERSION_CONFLICT','NETWORK_ERROR','TEMPORARILY_UNAVAILABLE'])('shows %s without false success',async code=>{
    const request=vi.fn().mockResolvedValueOnce(snapshot()).mockRejectedValueOnce(new Error(code));
    await mount(request); await save(); expect(host.textContent).not.toContain('配置已保存'); expect(host.querySelector('[role=alert]')).not.toBeNull();
    if(code==='VERSION_CONFLICT')expect(host.textContent).toContain('重新加载');
  });
  it('clears settings on permission loss',async()=>{
    await mount(vi.fn().mockResolvedValueOnce(snapshot()).mockRejectedValueOnce(Object.assign(new Error('UNAUTHORIZED'),{status:401})));
    await save(); expect(host.querySelectorAll('form')).toHaveLength(0); expect(host.textContent).toContain('权限');
  });
  it('auth change aborts in-flight save and ignores stale success',async()=>{
    let finish; const request=vi.fn().mockResolvedValueOnce(snapshot()).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const f=await mount(request);
    await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    const signal=request.mock.calls[1][1].signal;
    await act(async()=>f.authChange('SIGNED_IN',{user:{id:other}}));
    expect(signal.aborted).toBe(true); expect(host.querySelectorAll('form')).toHaveLength(0);
    await act(async()=>finish(snapshot())); expect(host.textContent).not.toContain('配置已保存'); expect(host.querySelectorAll('form')).toHaveLength(0);
  });
  it('ignores stale initial load after sign-out',async()=>{
    let finish; const f=await mount(vi.fn().mockImplementation(()=>new Promise(resolve=>{finish=resolve;})));
    await act(async()=>f.authChange('SIGNED_OUT',null));
    await act(async()=>finish(snapshot())); expect(host.querySelectorAll('form')).toHaveLength(0);
  });
  it('does not render a response for another account',async()=>{
    await mount(vi.fn().mockResolvedValue({...snapshot(),principal:other})); expect(host.querySelectorAll('form')).toHaveLength(0);
  });
});

vi.mock('next/navigation',()=>({notFound:vi.fn(()=>{throw new Error('NOT_FOUND');}),redirect:vi.fn(path=>{throw new Error(`REDIRECT:${path}`);})}));
vi.mock('../app/api/lib/knowledge/source-policy-api.js',()=>({resolveSourceSession:vi.fn()}));
vi.mock('next-intl/server',()=>({getTranslations:async()=>key=>`t:${key}`}));
import SourceSettingsPage from '../app/settings/sources/page.jsx';
import { resolveSourceSession } from '../app/api/lib/knowledge/source-policy-api.js';
import { sourceSettingsRequest } from '../components/knowledge/SourceSettings.jsx';
describe('server page gate and transport',()=>{
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  it('gates before auth and only renders for an authenticated allowlisted session',async()=>{
    resolveSourceSession.mockClear();vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS','');
    await expect(SourceSettingsPage()).rejects.toThrow('NOT_FOUND');expect(resolveSourceSession).not.toHaveBeenCalled();
    vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS','allowlist');vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS_ALLOWLIST',user);
    resolveSourceSession.mockResolvedValue({userId:null,source:null});await expect(SourceSettingsPage()).rejects.toThrow('REDIRECT:/login');
    resolveSourceSession.mockResolvedValue({userId:other,source:'session'});await expect(SourceSettingsPage()).rejects.toThrow('NOT_FOUND');
    resolveSourceSession.mockResolvedValue({userId:user,source:'session'});
    // The page now wraps the component in the unified settings shell (design 2026-10-18 §2): the principal rides on the inner SourceSettings element.
    const page=await SourceSettingsPage();const html=JSON.stringify(page);
    expect(html).toContain(`"principal":"${user}"`);expect(html).not.toContain(`"principal":"${user.toUpperCase()}"`);
    expect(html).toContain('"backLabel":"t:backToSettings"');expect(html).toContain('"title":"t:rowSources"');expect(html).toContain('"group":"t:groupKnowledge"');
  });
  it('turns HTTP failures and network failures into visible errors',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:false,status:409,json:async()=>({error:{code:'VERSION_CONFLICT'}})}));
    await expect(sourceSettingsRequest('/test')).rejects.toMatchObject({message:'VERSION_CONFLICT',status:409});
    fetch.mockRejectedValue(new Error('offline'));await expect(sourceSettingsRequest('/test')).rejects.toThrow('NETWORK_ERROR');
  });
});
