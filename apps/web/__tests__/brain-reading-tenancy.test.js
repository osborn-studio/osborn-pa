// Brain reading runtime is per user (second-user Phase 3 P3-e): every RPC names the target user, the learning
// RPC names the server-resolved actor next to it, and two users interleaved through the same runtime never share
// a ledger epoch, a policy call or a daily run.
import {it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({rpc:vi.fn(),epochs:new Map()}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({rpc:mocks.rpc})}));
vi.mock('../app/api/lib/brain-reading/ledger.js',()=>({deletionLedger:()=>({generation:1,latest:async user=>mocks.epochs.get(user)??1,advance:vi.fn()})}));
import {readingRuntime} from '../app/api/lib/brain-reading/runtime.js';
const A='9f250d89-20be-47bc-9e69-2d8e64ee88e9',B='20000000-0000-4000-8000-000000000002';
const builder=value=>{const b={abortSignal(){return b;},then(resolve,reject){return Promise.resolve(value).then(resolve,reject);}};return b;};
const record=(user,epoch)=>({ok:true,state:{profile:{epoch}},runtime_generation:1,policy_enabled:true,write_revision:0});
it('state loads each user\'s own epoch, tenant rows and learning status with the user as both actor and target',async()=>{
 mocks.rpc.mockReset();mocks.epochs=new Map([[A,1],[B,4]]);
 mocks.rpc.mockImplementation((name,args)=>builder((()=>{
  if(name==='brain_reading_access')return {data:args.p_action==='state'?record(args.p_user,args.p_input.epoch):{ok:true},error:null};
  if(name==='brain_learning_access')return {data:{ok:true,learning_enabled:args.p_user===B},error:null};
  return {data:null,error:{message:'unexpected'}};
 })()));
 const runtime=readingRuntime({});
 const [a,b]=await Promise.all([runtime.state(A),runtime.state(B)]);
 expect([a.state.profile.epoch,b.state.profile.epoch]).toEqual([1,4]);
 expect([a.learning_enabled,b.learning_enabled]).toEqual([false,true]);
 const learning=mocks.rpc.mock.calls.filter(([name])=>name==='brain_learning_access').map(([,args])=>[args.p_actor,args.p_user,args.p_action]);
 expect(learning.sort()).toEqual([[A,A,'status'],[B,B,'status']].sort());
 // No call ever mixes one user's id with the other's epoch.
 for(const [name,args] of mocks.rpc.mock.calls)if(name==='brain_reading_access')expect(args.p_input.epoch).toBe(mocks.epochs.get(args.p_user));
});
it('the daily loop runs for each user against that user\'s own state; one user\'s failure does not touch the other',async()=>{
 mocks.rpc.mockReset();mocks.epochs=new Map([[A,2],[B,3]]);
 mocks.rpc.mockImplementation((name,args)=>builder((()=>{
  if(name==='brain_reading_access')return {data:args.p_action==='state'?record(args.p_user,args.p_input.epoch):{ok:true,plan:{}},error:null};
  if(name==='brain_learning_access')return {data:{ok:true,learning_enabled:false},error:null};
  if(name==='brain_daily_access'){
   if(args.p_action==='daily_start')return {data:{ok:true,claimed:true,run:{plan_id:'11111111-1111-4111-8111-111111111111',status:'running'}},error:null};
   if(args.p_action==='daily_finish')return {data:{ok:true,run:{status:args.p_user===B?'failed':'ready',error_code:args.p_input.error_code}},error:null};
  }
  return {data:null,error:{message:'unexpected'}};
 })()));
 const runtime=readingRuntime({});
 const settle=await Promise.allSettled([runtime.daily(A,{epoch:2,runtime_generation:1}),runtime.daily(B,{epoch:3,runtime_generation:1})]);
 expect(settle.map(r=>r.status)).toEqual(['fulfilled','fulfilled']);
 const daily=mocks.rpc.mock.calls.filter(([name])=>name==='brain_daily_access').map(([,args])=>[args.p_user,args.p_action,args.p_input.epoch]);
 expect(daily).toEqual(expect.arrayContaining([[A,'daily_start',2],[B,'daily_start',3],[A,'daily_finish',2],[B,'daily_finish',3]]));
 expect(daily.some(([user,,epoch])=>(user===A&&epoch!==2)||(user===B&&epoch!==3))).toBe(false);
});
