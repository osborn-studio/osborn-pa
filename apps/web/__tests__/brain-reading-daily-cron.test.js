import {it,expect,vi,beforeEach,afterEach} from 'vitest';
const mocks=vi.hoisted(()=>({auth:vi.fn(),runtime:vi.fn(),state:vi.fn(),daily:vi.fn()}));
vi.mock('../app/api/lib/notion.js',()=>({cronAuth:mocks.auth}));
vi.mock('../app/api/lib/brain-reading/runtime.js',()=>({readingRuntime:mocks.runtime}));
import {GET} from '../app/api/brain-reading-daily/route.js';
const user='10000000-0000-4000-8000-000000000001';
beforeEach(()=>{vi.clearAllMocks();mocks.auth.mockReturnValue(true);mocks.runtime.mockReturnValue({state:mocks.state,daily:mocks.daily});mocks.state.mockResolvedValue({state:{profile:{epoch:1}},runtime_generation:1});for(const key of ['BRAIN_DAILY_AUTOMATION','BRAIN_DAILY_LOOP_ENABLED','BRAIN_READING_ENABLED'])vi.stubEnv(key,'owner');vi.stubEnv('OWNER_USER_ID',user);});
afterEach(()=>vi.unstubAllEnvs());
it('requires cron auth and all three activation gates',async()=>{
 mocks.auth.mockReturnValue(false);expect((await GET(new Request('https://pa.test'))).status).toBe(401);mocks.auth.mockReturnValue(true);
 for(const key of ['BRAIN_DAILY_AUTOMATION','BRAIN_DAILY_LOOP_ENABLED','BRAIN_READING_ENABLED']){vi.stubEnv(key,'');expect(await (await GET(new Request('https://pa.test'))).json()).toEqual({status:'disabled'});vi.stubEnv(key,'owner');}
 expect(mocks.runtime).not.toHaveBeenCalled();
});
it('runs only configured owner and returns no personal payload to scheduler logs',async()=>{
 mocks.daily.mockResolvedValue({run:{status:'ready',private_title:'private'}});
 const r=await GET(new Request('https://pa.test?user_id=attacker'));
 expect(await r.json()).toEqual({status:'ready'});expect(mocks.daily).toHaveBeenCalledWith(user,{epoch:1,runtime_generation:1});
 mocks.daily.mockResolvedValue({run:{status:'failed'}});expect((await GET(new Request('https://pa.test'))).status).toBe(503);
 mocks.daily.mockRejectedValue(new Error('secret'));expect(await (await GET(new Request('https://pa.test'))).json()).toEqual({error:'daily_unavailable'});
});

it('treats deliberate pause and clear as non-error scheduled states',async()=>{
 for(const [state,status] of [[{policy_enabled:false},'paused'],[{clearing:{epoch:1}},'clearing'],[{},'no_profile']]){mocks.state.mockResolvedValue(state);const r=await GET(new Request('https://pa.test'));expect(r.status).toBe(200);expect(await r.json()).toEqual({status});}
 expect(mocks.daily).not.toHaveBeenCalled();
});
