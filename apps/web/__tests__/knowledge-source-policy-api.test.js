import { describe, it, expect, vi, afterEach } from 'vitest';
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: vi.fn() }));
import { getServerSupabase } from '../lib/supabase/server.js';
import { createSourcePolicyHandler, resolveSourceSession } from '../app/api/lib/knowledge/source-policy-api.js';
import { knowledgeSourceSettingsEnabled, configuredSourceProviders } from '../app/api/lib/knowledge/source-policy-rollout.js';
const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const policy = {source:'wechat',expected_version:0,enabled:true,ocr_allowed:true,asr_allowed:false,provider:'operator-test',monthly_cap_fen:100};
const request = (body=policy,headers={}) => new Request('https://pa.test/api/knowledge/source-policies',{method:'PUT',headers:{'content-type':'application/json',origin:'https://pa.test','X-PA-Expected-Principal':user,...headers},body:JSON.stringify(body)});
function fixture(overrides={}) {
  const rpc=vi.fn().mockResolvedValue({data:{policies:[]},error:null});
  const deps={enabled:()=>true,resolveUser:async()=>({userId:user,source:'session'}),getDatabase:()=>({rpc}),providers:()=>({wechat:['operator-test'],xiaohongshu:[],xiaoyuzhou:[]}),...overrides};
  return {rpc,handler:createSourcePolicyHandler('PUT',deps),get:createSourcePolicyHandler('GET',deps)};
}
afterEach(()=>vi.unstubAllEnvs());
describe('source settings API boundary',()=>{
  it('defaults off and rejects blanket production enablement',()=>{
    vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS',''); expect(knowledgeSourceSettingsEnabled(user)).toBe(false);
    vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS','on'); expect(knowledgeSourceSettingsEnabled(user)).toBe(false);
    vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS','owner'); vi.stubEnv('OWNER_USER_ID',user); expect(knowledgeSourceSettingsEnabled(user)).toBe(true);
    vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS','allowlist'); vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS_ALLOWLIST',user); expect(knowledgeSourceSettingsEnabled(user)).toBe(true);
    expect(knowledgeSourceSettingsEnabled('bad')).toBe(false);
  });
  it.each(['inbox_token','integration_token','cron','owner_fallback',null])('rejects %s for both reads and writes',async source=>{
    const f=fixture({resolveUser:async()=>({userId:user,source})});
    expect((await f.handler(request())).status).toBe(401); expect((await f.get(request())).status).toBe(401); expect(f.rpc).not.toHaveBeenCalled();
  });
  it('rejects missing session and gates the authenticated principal',async()=>{
    expect((await fixture({resolveUser:async()=>({})}).handler(request())).status).toBe(401);
    const f=fixture({enabled:id=>id===undefined}); expect((await f.handler(request())).status).toBe(404); expect(f.rpc).not.toHaveBeenCalled();
  });
  it.each([{origin:'https://evil.test'},{origin:''},{'X-PA-Expected-Principal':''},{'X-PA-Expected-Principal':'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}])('rejects CSRF/identity mismatch',async headers=>{
    const f=fixture(); expect((await f.handler(request(policy,headers))).status).toBe(403); expect(f.rpc).not.toHaveBeenCalled();
  });
  it.each([{user_id:user},{source:'other'},{provider:'unconfigured'},{provider:null},{monthly_cap_fen:1.1},{monthly_cap_fen:-1},{monthly_cap_fen:10001},{monthly_cap_fen:'100'},{expected_version:-1},{expected_version:1.1},{enabled:'true'}])('rejects malformed policy %j',async patch=>{
    const f=fixture(); expect((await f.handler(request({...policy,...patch}))).status).toBe(400); expect(f.rpc).not.toHaveBeenCalled();
  });
  it('binds writes to session and returns no-store responses',async()=>{
    const f=fixture(); const r=await f.handler(request()); expect(r.status).toBe(200); expect(r.headers.get('cache-control')).toContain('no-store');
    expect(f.rpc.mock.calls[0][1].p_user).toBe(user);
    const data=await (await f.get(request())).json(); expect(data.principal).toBe(user); expect(data.connectors_active).toBe(false);
  });
  it('bounds JSON and sanitizes database errors with explicit version conflicts',async()=>{
    const f=fixture(); expect((await f.handler(request({x:'x'.repeat(5000)}))).status).toBe(413);
    f.rpc.mockResolvedValue({error:{message:'VERSION_CONFLICT'}}); expect((await f.handler(request())).status).toBe(409);
    f.rpc.mockResolvedValue({error:{message:'private database internals'}}); const r=await f.handler(request()); expect(r.status).toBe(503); expect(await r.text()).not.toContain('private database');
  });
});


describe('production session resolver and provider configuration',()=>{
  it('does not fall back to owner for public/private/cron tokens',async()=>{
    vi.stubEnv('OWNER_USER_ID',user); vi.stubEnv('INBOX_TOKEN','public-test'); vi.stubEnv('INTEGRATION_TOKEN','private-test');vi.stubEnv('CRON_SECRET','cron-test');
    getServerSupabase.mockResolvedValue({auth:{getUser:async()=>({data:{user:null}})}});
    for(const token of ['public-test','private-test','cron-test']) {
      const identity=await resolveSourceSession(new Request('https://pa.test/?secret=[REDACTED_SECRET]',{headers:{authorization:`Bearer ${token}`,'x-cron-secret':'cron-test'}}));
      expect(identity.userId).toBeNull();
    }
    getServerSupabase.mockRejectedValue(new Error('auth network failure'));
    expect((await resolveSourceSession(request())).userId).toBeNull();
    getServerSupabase.mockResolvedValue({auth:{getUser:async()=>({data:{user:{id:user}}})}});
    expect(await resolveSourceSession(request())).toMatchObject({userId:user,source:'session'});
  });
  it('has no provider defaults and fails closed for malformed operator configuration',()=>{
    const empty={wechat:[],xiaohongshu:[],xiaoyuzhou:[]};
    vi.stubEnv('KNOWLEDGE_SOURCE_PROVIDERS','');expect(configuredSourceProviders()).toEqual(empty);
    for(const value of ['null','[]','{bad',JSON.stringify({wechat:['operator-test'],xiaohongshu:['bad\n']}),JSON.stringify({wechat:['https://vendor.test']})]) {
      vi.stubEnv('KNOWLEDGE_SOURCE_PROVIDERS',value);expect(configuredSourceProviders()).toEqual(empty);
    }
    vi.stubEnv('KNOWLEDGE_SOURCE_PROVIDERS',JSON.stringify({wechat:['operator-test']}));
    expect(configuredSourceProviders().wechat).toEqual(['operator-test']);
  });
});
