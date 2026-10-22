import {vi,it,expect,beforeEach} from 'vitest';
const {resolve,rpc}=vi.hoisted(()=>({resolve:vi.fn(),rpc:vi.fn()}));
vi.mock('../app/api/lib/auth/resolve-user.js',()=>({resolveAuthorizedUser:resolve}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({rpc})}));
import {POST} from '../app/api/brain-policy-pause/route.js';
import {__resetFeatureCache} from '../app/api/lib/auth/feature-grant.js';
const owner='11111111-1111-4111-8111-111111111111';
const request=(origin='https://pa.test',action='pause')=>new Request('https://pa.test/api/brain-policy-pause',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({action,request_id:'22222222-2222-4222-8222-222222222222',reason:'owner_emergency'})});
beforeEach(()=>{__resetFeatureCache();vi.stubEnv('OWNER_USER_ID',owner);resolve.mockReset();rpc.mockReset();rpc.mockResolvedValue({data:{ok:true},error:null});});
it('only same-origin owner session can emergency pause without ledger configuration',async()=>{
 resolve.mockResolvedValue({userId:owner,source:'session'});expect((await POST(request())).status).toBe(200);expect(rpc).toHaveBeenCalledWith('brain_policy_access',expect.objectContaining({p_actor:owner,p_user:owner,p_action:'pause'}));
 expect((await POST(request('https://evil.test'))).status).toBe(403);
 resolve.mockResolvedValue({userId:owner,source:'integration_token'});expect((await POST(request())).status).toBe(403);
 resolve.mockResolvedValue({userId:'33333333-3333-4333-8333-333333333333',source:'session'});expect((await POST(request())).status).toBe(403);expect(rpc.mock.calls.map(([name])=>name)).toEqual(['brain_policy_access','has_feature']);
});
it('emergency endpoint cannot activate and never exposes backend failures',async()=>{
 resolve.mockResolvedValue({userId:owner,source:'session'});expect((await POST(request('https://pa.test','activate'))).status).not.toBe(200);expect(rpc).not.toHaveBeenCalled();rpc.mockRejectedValue(new Error('private-secret'));expect(await (await POST(request())).text()).not.toContain('private-secret');
});
it('the owner pauses with the control flag unset; the actor and the target are both the session user',async()=>{
 vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','');
 resolve.mockResolvedValue({userId:owner,source:'session'});expect((await POST(request())).status).toBe(200);
 vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','off');expect((await POST(request())).status).toBe(200);
 expect(rpc).toHaveBeenLastCalledWith('brain_policy_access',{p_actor:owner,p_user:owner,p_action:'pause',p_input:expect.objectContaining({actor_kind:'owner_session',request_id:'22222222-2222-4222-8222-222222222222'})});
});
it('any session with the brain_policy_control grant pauses ITSELF; without the grant it is refused; the body cannot name another user',async()=>{
 const second='33333333-3333-4333-8333-333333333333';
 resolve.mockResolvedValue({userId:second,source:'session'});
 rpc.mockImplementation(async name=>name==='has_feature'?{data:false,error:null}:{data:{ok:true},error:null});
 expect((await POST(request())).status).toBe(403);expect(rpc.mock.calls.map(([name])=>name)).toEqual(['has_feature']);
 __resetFeatureCache();rpc.mockReset();rpc.mockImplementation(async(name,args)=>name==='has_feature'?{data:args.p_user===second&&args.p_feature==='brain_policy_control',error:null}:{data:{ok:true},error:null});
 expect((await POST(request())).status).toBe(200);
 expect(rpc).toHaveBeenLastCalledWith('brain_policy_access',{p_actor:second,p_user:second,p_action:'pause',p_input:expect.objectContaining({actor_kind:'user_session'})});
 const forged=new Request('https://pa.test/api/brain-policy-pause',{method:'POST',headers:{origin:'https://pa.test','content-type':'application/json'},body:JSON.stringify({action:'pause',request_id:'22222222-2222-4222-8222-222222222222',reason:'owner_emergency',user_id:owner})});
 const before=rpc.mock.calls.length;
 expect((await POST(forged)).status).toBe(422);expect(rpc.mock.calls.length).toBe(before);
 // The database refusal (FORBIDDEN) is a 403, not a 409.
 __resetFeatureCache();rpc.mockImplementation(async name=>name==='has_feature'?{data:true,error:null}:{data:{ok:false,code:'FORBIDDEN'},error:null});
 expect((await POST(request())).status).toBe(403);
});
