import {it,expect,vi,beforeEach,afterEach} from 'vitest';
const mocks=vi.hoisted(()=>({auth:vi.fn(),rpc:vi.fn(),control:vi.fn(),service:vi.fn()}));
vi.mock('../app/api/lib/notion.js',()=>({cronAuth:mocks.auth}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({rpc:mocks.rpc})}));
vi.mock('../app/api/lib/brain-reading/ledger.js',()=>({deletionLedger:()=>({})}));
vi.mock('../app/api/lib/brain-reading/control.js',()=>({createPolicyControl:mocks.control}));
import {GET} from '../app/api/brain-policy-learning/route.js';
const owner='10000000-0000-4000-8000-000000000001',second='10000000-0000-4000-8000-000000000002';
const grants=(...users)=>({data:users.map(u=>({user_id:u})),error:null});
const req=()=>new Request('https://pa.test/api/brain-policy-learning');
beforeEach(()=>{vi.clearAllMocks();mocks.auth.mockReturnValue(true);mocks.control.mockReturnValue(mocks.service);
 mocks.service.mockImplementation(async(u,input)=>input.action==='learning_status'?{generation:3,runtime_generation:4}:{ok:true,evaluated:u,generation:input.generation});
 mocks.rpc.mockImplementation(async(name)=>name==='feature_grant_users'?grants(owner,second):{data:null,error:null});
 vi.stubEnv('BRAIN_LEARNING_AUTOMATION','owner');vi.stubEnv('OWNER_USER_ID',owner);vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','owner');vi.stubEnv('BRAIN_LEARNING_PRINCIPAL_ID','');});
afterEach(()=>vi.unstubAllEnvs());
it('requires cron auth and the automation switch',async()=>{
 mocks.auth.mockReturnValue(false);expect((await GET(req())).status).toBe(401);mocks.auth.mockReturnValue(true);
 vi.stubEnv('BRAIN_LEARNING_AUTOMATION','');expect(await (await GET(req())).json()).toEqual({status:'disabled'});
 expect(mocks.rpc).not.toHaveBeenCalled();
});
it('owner mode (BRAIN_POLICY_CONTROL_ENABLED=owner): only the granted owner is evaluated, with the former single-user result shape plus counts',async()=>{
 const body=await (await GET(req())).json();
 expect(body).toEqual({ok:true,evaluated:owner,generation:3,scheduler:{users:1,evaluated:1,failed:0}});
 expect(mocks.rpc).toHaveBeenCalledWith('feature_grant_users',{p_feature:'brain_policy_control'});
 expect(mocks.service.mock.calls.map(c=>[c[0],c[1].action])).toEqual([[owner,'learning_status'],[owner,'learning_evaluate']]);
 expect(mocks.service.mock.calls[1][1]).toMatchObject({generation:3,runtime_generation:4});expect(mocks.service.mock.calls[1][1].request_id).toMatch(/^[0-9a-f-]{36}$/);
});
it('allowlist mode: every authorized grant holder is evaluated and one failure does not stop the others',async()=>{
 vi.stubEnv('BRAIN_LEARNING_AUTOMATION','allowlist');vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','allowlist');vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST',`${owner},${second}`);
 mocks.service.mockImplementation(async(u,input)=>{if(u===owner)throw new Error('secret');return input.action==='learning_status'?{generation:1,runtime_generation:1}:{ok:true};});
 const r=await GET(req());expect(r.status).toBe(200);
 expect(await r.json()).toEqual({status:'evaluated',scheduler:{users:2,evaluated:1,failed:1}});
 expect(mocks.service.mock.calls.filter(c=>c[1].action==='learning_evaluate').map(c=>c[0])).toEqual([second]);
});
it('is 503 when nobody could be evaluated or the grant list is unavailable; no users is not an error',async()=>{
 mocks.service.mockRejectedValue(new Error('down'));
 const r=await GET(req());expect(r.status).toBe(503);expect(await r.json()).toEqual({error:'learning_unavailable',scheduler:{users:1,evaluated:0,failed:1}});
 mocks.rpc.mockResolvedValue({data:null,error:{message:'down'}});
 expect((await GET(req())).status).toBe(503);
 vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','owner');mocks.rpc.mockImplementation(async(name)=>name==='feature_grant_users'?grants(second):{data:null,error:null});
 expect(await (await GET(req())).json()).toEqual({status:'no_users',scheduler:{users:0,evaluated:0,failed:0}});
});

it('the evaluator is the registered scheduler principal acting on each user; without one the user acts as itself (admin only in SQL)',async()=>{
 vi.stubEnv('BRAIN_LEARNING_AUTOMATION','allowlist');vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','allowlist');vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST',`${owner},${second}`);
 const principal='20000000-0000-4000-8000-0000000000aa';
 vi.stubEnv('BRAIN_LEARNING_PRINCIPAL_ID',principal.toUpperCase());
 await GET(req());
 expect(mocks.service.mock.calls.map(c=>[c[0],c[1].action,c[2],c[3]])).toEqual([[owner,'learning_status','learning_cron',principal],[owner,'learning_evaluate','learning_cron',principal],[second,'learning_status','learning_cron',principal],[second,'learning_evaluate','learning_cron',principal]]);
 mocks.service.mockClear();vi.stubEnv('BRAIN_LEARNING_PRINCIPAL_ID','not-a-uuid');
 await GET(req());
 expect(mocks.service.mock.calls.map(c=>c[3])).toEqual([owner,owner,second,second]);
});
it('the control callbacks name the principal as p_actor and the user as p_user',async()=>{
 vi.stubEnv('BRAIN_LEARNING_PRINCIPAL_ID','20000000-0000-4000-8000-0000000000aa');
 await GET(req());
 const {control,learning}=mocks.control.mock.calls[0][0];
 await control(owner,'status',{runtime_generation:1},{actor:'20000000-0000-4000-8000-0000000000aa'});
 await learning(owner,'evaluate',{x:1},{actor:'20000000-0000-4000-8000-0000000000aa'});
 await learning(owner,'status',{},undefined);
 expect(mocks.rpc).toHaveBeenCalledWith('brain_policy_access',{p_actor:'20000000-0000-4000-8000-0000000000aa',p_user:owner,p_action:'status',p_input:{runtime_generation:1}});
 expect(mocks.rpc).toHaveBeenCalledWith('brain_learning_access',{p_actor:'20000000-0000-4000-8000-0000000000aa',p_user:owner,p_action:'evaluate',p_input:{x:1}});
 expect(mocks.rpc).toHaveBeenCalledWith('brain_learning_access',{p_actor:owner,p_user:owner,p_action:'status',p_input:{}});
});

it('BRAIN_LEARNING_AUTOMATION is the master switch only: who is evaluated follows the per-user control flag and grant (spec section 6 drops the owner-only filter)',async()=>{
 vi.stubEnv('BRAIN_LEARNING_AUTOMATION','owner');vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','allowlist');vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST',`${owner},${second}`);
 await GET(req());
 expect(mocks.service.mock.calls.filter(c=>c[1].action==='learning_evaluate').map(c=>c[0])).toEqual([owner,second]);
 mocks.service.mockClear();vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST',`${owner}`);
 await GET(req());
 expect(mocks.service.mock.calls.filter(c=>c[1].action==='learning_evaluate').map(c=>c[0])).toEqual([owner]);
});
