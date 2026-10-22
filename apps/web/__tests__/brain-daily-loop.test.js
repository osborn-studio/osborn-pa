import {describe,it,expect,vi} from 'vitest';
import {createDailyLoop,validateLoopInput} from '../app/api/lib/brain-reading/daily.js';
const user='10000000-0000-4000-8000-000000000001', id='20000000-0000-4000-8000-000000000001';
describe('daily reading loop',()=>{
 it('requires explicit confirmation and bounded action title',()=>{
  const input={epoch:1,runtime_generation:1,request_id:id,draft_id:id,expected_revision:1,confirmed:true};
  expect(()=>validateLoopInput('action_create',input)).not.toThrow();
  expect(()=>validateLoopInput('action_create',{...input,confirmed:false})).toThrow('INVALID_INPUT');
  expect(()=>validateLoopInput('action_create',{...input,expected_revision:0})).toThrow('INVALID_INPUT');
  expect(()=>validateLoopInput('action_create',{...input,user_id:user})).toThrow('INVALID_INPUT');
 });
 it('records sanitized failure and retries the exact daily plan after response loss',async()=>{
  const state={state:{profile:{epoch:1}},runtime_generation:1,policy_enabled:true};
  const plan=vi.fn().mockRejectedValueOnce(new Error('secret private text')).mockResolvedValue({plan:{plan_id:id}});
  const reading={state:async()=>state,plan};
  const rpc=vi.fn(async(_u,action,input)=>action==='daily_start'?{ok:true,run:{status:'running',day:'2026-09-25',plan_id:id},claimed:true,attempt:input.attempt}:{ok:true,run:{status:input.status}});
  const loop=createDailyLoop({reading,rpc,now:()=>new Date('2026-09-25T10:00Z')});
  expect((await loop.daily(user,{epoch:1,runtime_generation:1})).run.status).toBe('failed');
  expect(JSON.stringify(rpc.mock.calls)).not.toContain('secret private');
  await loop.daily(user,{epoch:1,runtime_generation:1});
  expect(plan.mock.calls[0][1].request_id).toBe(plan.mock.calls[1][1].request_id);
 });
});

import {createHandler} from '../app/api/lib/brain-reading/http.js';
const request=(body,origin)=>new Request('https://pa.test/api/brain-reading',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{origin}:{})},body:JSON.stringify(body)});
it('new commands require both flags, owner session, same origin and exact input',async()=>{
 const action_create=vi.fn(async()=>({ok:true})),body={action:'action_create',epoch:1,runtime_generation:1,draft_id:id,request_id:id,expected_revision:2,confirmed:true};
 const h=(env={},identity={userId:user,source:'session'})=>createHandler({env:()=>({OWNER_USER_ID:user,BRAIN_READING_ENABLED:'owner',BRAIN_DAILY_LOOP_ENABLED:'owner',...env}),authenticate:async()=>identity,service:()=>({action_create}),hasFeature:async()=>true});
 expect((await h()(request(body))).status).toBe(200);
 expect((await h({BRAIN_DAILY_LOOP_ENABLED:''})(request(body))).status).toBe(503);
 expect((await h({BRAIN_READING_ENABLED:''})(request(body))).status).toBe(503);
 expect((await h({}, {userId:user,source:'cron'})(request(body))).status).toBe(403);
 expect((await h()(request(body,'https://other.test'))).status).toBe(403);
 expect((await h()(request({...body,user_id:user}))).status).toBe(422);
 expect((await h()(request({...body,confirmed:false}))).status).toBe(422);
 expect(action_create).toHaveBeenCalledTimes(1);
});
it('completion requires a result and rejects forged ownership, stale generation and failed ledger',async()=>{
 const body={epoch:1,runtime_generation:1,request_id:id,action_id:id,expected_revision:0,result:'Evidence checked'};
 expect(()=>validateLoopInput('action_complete',{...body,result:''})).toThrow('INVALID_INPUT');
 expect(()=>validateLoopInput('action_complete',{...body,result:'x'.repeat(2001)})).toThrow('INVALID_INPUT');
 const rpc=vi.fn();
 const reading={state:async()=>({state:{profile:{epoch:2}},runtime_generation:1,policy_enabled:true})};
 await expect(createDailyLoop({reading,rpc}).action_complete(user,body)).rejects.toThrow('EPOCH_STALE');
 reading.state=async()=>{throw Error('LEDGER_UNAVAILABLE');};
 await expect(createDailyLoop({reading,rpc}).action_complete(user,body)).rejects.toThrow('LEDGER_UNAVAILABLE');expect(rpc).not.toHaveBeenCalled();
});
