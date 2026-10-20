import {vi,it,expect,beforeEach} from 'vitest';
const {resolve,rpc}=vi.hoisted(()=>({resolve:vi.fn(),rpc:vi.fn()}));
vi.mock('../app/api/lib/auth/resolve-user.js',()=>({resolveAuthorizedUser:resolve}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({rpc})}));
import {POST} from '../app/api/brain-policy-pause/route.js';
const owner='11111111-1111-4111-8111-111111111111';
const request=(origin='https://pa.test',action='pause')=>new Request('https://pa.test/api/brain-policy-pause',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({action,request_id:'22222222-2222-4222-8222-222222222222',reason:'owner_emergency'})});
beforeEach(()=>{vi.stubEnv('OWNER_USER_ID',owner);resolve.mockReset();rpc.mockReset();rpc.mockResolvedValue({data:{ok:true},error:null});});
it('only same-origin owner session can emergency pause without ledger configuration',async()=>{
 resolve.mockResolvedValue({userId:owner,source:'session'});expect((await POST(request())).status).toBe(200);expect(rpc).toHaveBeenCalledWith('brain_policy_access',expect.objectContaining({p_actor:owner,p_action:'pause'}));
 expect((await POST(request('https://evil.test'))).status).toBe(403);
 resolve.mockResolvedValue({userId:owner,source:'integration_token'});expect((await POST(request())).status).toBe(403);
 resolve.mockResolvedValue({userId:'33333333-3333-4333-8333-333333333333',source:'session'});expect((await POST(request())).status).toBe(403);expect(rpc).toHaveBeenCalledTimes(1);
});
it('emergency endpoint cannot activate and never exposes backend failures',async()=>{
 resolve.mockResolvedValue({userId:owner,source:'session'});expect((await POST(request('https://pa.test','activate'))).status).not.toBe(200);expect(rpc).not.toHaveBeenCalled();rpc.mockRejectedValue(new Error('private-secret'));expect(await (await POST(request())).text()).not.toContain('private-secret');
});
it('Brain policy control stays owner-only (§3.2): the pause works with the control flag unset and ignores grants',async()=>{
 vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','');
 resolve.mockResolvedValue({userId:owner,source:'session'});expect((await POST(request())).status).toBe(200);
 vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','off');expect((await POST(request())).status).toBe(200);
 vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','allowlist');
 resolve.mockResolvedValue({userId:'33333333-3333-4333-8333-333333333333',source:'session'});expect((await POST(request())).status).toBe(403);
 expect(rpc.mock.calls.map(([name])=>name)).toEqual(['brain_policy_access','brain_policy_access']);
});
