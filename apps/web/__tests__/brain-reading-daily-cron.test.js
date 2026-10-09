import {it,expect,vi,beforeEach,afterEach} from 'vitest';
const mocks=vi.hoisted(()=>({auth:vi.fn(),runtime:vi.fn(),state:vi.fn(),daily:vi.fn(),rpc:vi.fn()}));
vi.mock('../app/api/lib/notion.js',()=>({cronAuth:mocks.auth}));
vi.mock('../app/api/lib/brain-reading/runtime.js',()=>({readingRuntime:mocks.runtime}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({rpc:mocks.rpc})}));
import {GET} from '../app/api/brain-reading-daily/route.js';
const user='10000000-0000-4000-8000-000000000001',second='10000000-0000-4000-8000-000000000002',third='10000000-0000-4000-8000-000000000003';
const grants=(...users)=>({data:users.map(u=>({user_id:u,granted_at:'2026-10-11T00:00:00Z'})),error:null});
beforeEach(()=>{vi.clearAllMocks();mocks.auth.mockReturnValue(true);mocks.runtime.mockReturnValue({state:mocks.state,daily:mocks.daily});mocks.state.mockResolvedValue({state:{profile:{epoch:1}},runtime_generation:1});mocks.rpc.mockImplementation(async(name)=>name==='feature_grant_users'?grants(user):{data:true,error:null});for(const key of ['BRAIN_DAILY_AUTOMATION','BRAIN_DAILY_LOOP_ENABLED','BRAIN_READING_ENABLED'])vi.stubEnv(key,'owner');vi.stubEnv('OWNER_USER_ID',user);});
afterEach(()=>vi.unstubAllEnvs());
it('requires cron auth and all three activation gates',async()=>{
 mocks.auth.mockReturnValue(false);expect((await GET(new Request('https://pa.test'))).status).toBe(401);mocks.auth.mockReturnValue(true);
 for(const key of ['BRAIN_DAILY_AUTOMATION','BRAIN_DAILY_LOOP_ENABLED','BRAIN_READING_ENABLED']){vi.stubEnv(key,'');expect(await (await GET(new Request('https://pa.test'))).json()).toEqual({status:'disabled'});vi.stubEnv(key,'owner');}
 expect(mocks.runtime).not.toHaveBeenCalled();expect(mocks.rpc).not.toHaveBeenCalled();
});
it('runs the granted owner exactly as before and returns no personal payload to scheduler logs',async()=>{
 mocks.daily.mockResolvedValue({run:{status:'ready',private_title:'private'}});
 const r=await GET(new Request('https://pa.test?user_id=attacker'));
 expect(await r.json()).toEqual({status:'ready',users:1,ran:1,skipped:0,failed:0});expect(mocks.daily).toHaveBeenCalledWith(user,{epoch:1,runtime_generation:1});
 expect(mocks.rpc).toHaveBeenCalledWith('feature_grant_users',{p_feature:'brain_daily_automation'});
 mocks.daily.mockResolvedValue({run:{status:'failed'}});expect((await GET(new Request('https://pa.test'))).status).toBe(503);
 mocks.daily.mockRejectedValue(new Error('secret'));const failed=await GET(new Request('https://pa.test'));expect(failed.status).toBe(503);expect(await failed.json()).toEqual({status:'failed',users:1,ran:0,skipped:0,failed:1});
});
it('treats deliberate pause and clear as non-error scheduled states',async()=>{
 for(const state of [{policy_enabled:false},{clearing:{epoch:1}},{}]){mocks.state.mockResolvedValue(state);const r=await GET(new Request('https://pa.test'));expect(r.status).toBe(200);expect(await r.json()).toEqual({status:'skipped',users:1,ran:0,skipped:1,failed:0});}
 expect(mocks.daily).not.toHaveBeenCalled();
});
it('in owner mode a granted non-owner is not run; the env OWNER_USER_ID is never used as a candidate by itself',async()=>{
 mocks.rpc.mockImplementation(async(name)=>name==='feature_grant_users'?grants(second,user):{data:true,error:null});
 mocks.daily.mockResolvedValue({run:{status:'ready'}});
 expect(await (await GET(new Request('https://pa.test'))).json()).toEqual({status:'ready',users:1,ran:1,skipped:0,failed:0});
 expect(mocks.daily).toHaveBeenCalledTimes(1);expect(mocks.daily.mock.calls[0][0]).toBe(user);
 mocks.rpc.mockImplementation(async(name)=>name==='feature_grant_users'?grants():{data:true,error:null});
 expect(await (await GET(new Request('https://pa.test'))).json()).toEqual({status:'no_users',users:0,ran:0,skipped:0,failed:0});
 expect(mocks.daily).toHaveBeenCalledTimes(1);
});
it('in allowlist mode every grant holder runs in grant order and one failure does not stop the others',async()=>{
 for(const key of ['BRAIN_DAILY_AUTOMATION','BRAIN_DAILY_LOOP_ENABLED','BRAIN_READING_ENABLED'])vi.stubEnv(key,'allowlist');
 mocks.rpc.mockImplementation(async(name,args)=>name==='feature_grant_users'?grants(user,second,third):{data:[user,second,third].includes(args.p_user),error:null});
 mocks.state.mockImplementation(async(u)=>u===third?{policy_enabled:false}:{state:{profile:{epoch:u===user?1:2}},runtime_generation:1});
 mocks.daily.mockImplementation(async(u)=>{if(u===user)throw new Error('boom');return {run:{status:'ready'}};});
 const r=await GET(new Request('https://pa.test'));
 expect(r.status).toBe(200);expect(await r.json()).toEqual({status:'partial',users:3,ran:1,skipped:1,failed:1});
 expect(mocks.daily.mock.calls.map(c=>c[0])).toEqual([user,second]);expect(mocks.daily.mock.calls[1][1]).toEqual({epoch:2,runtime_generation:1});
});
it('is unavailable (503) when the grant list cannot be read, and runs nobody',async()=>{
 mocks.rpc.mockResolvedValue({data:null,error:{message:'down'}});
 const r=await GET(new Request('https://pa.test'));expect(r.status).toBe(503);expect(await r.json()).toEqual({error:'daily_unavailable'});
 expect(mocks.runtime).not.toHaveBeenCalled();
});
