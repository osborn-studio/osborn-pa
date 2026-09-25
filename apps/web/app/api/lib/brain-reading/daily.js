import {randomUUID} from 'node:crypto';
import {exact,uuid,fail} from './state.js';
const text=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n&&s.isWellFormed();
export function validateLoopInput(action,input){
 const common=['epoch','runtime_generation'];
 const fields={daily:common,loop_state:common,action_create:[...common,'request_id','draft_id','expected_revision','confirmed'],action_complete:[...common,'request_id','action_id','expected_revision','result']};
 if(!fields[action])fail('INVALID_INPUT',422);exact(input,fields[action]);
 if(!common.every(k=>Number.isSafeInteger(input[k])&&input[k]>0))fail('INVALID_INPUT',422);
 if(action.startsWith('action_')&&!uuid(input.request_id))fail('INVALID_INPUT',422);
 if(action==='action_create'&&(!uuid(input.draft_id)||!Number.isSafeInteger(input.expected_revision)||input.expected_revision<1||input.confirmed!==true))fail('INVALID_INPUT',422);
 if(action==='action_complete'&&(!uuid(input.action_id)||!Number.isSafeInteger(input.expected_revision)||input.expected_revision<0||!text(input.result,2000)))fail('INVALID_INPUT',422);
}
export function createDailyLoop({reading,rpc}){
 async function checked(user,action,input){const r=await rpc(user,action,input);if(!r?.ok)fail(r?.code||'READING_UNAVAILABLE');return r;}
 async function fence(user,input){const s=await reading.state(user);if(s.clearing)fail('CLEARING');if(s.runtime_generation!==input.runtime_generation)fail('RUNTIME_STALE');if(s.state?.profile.epoch!==input.epoch)fail('EPOCH_STALE');if(!s.policy_enabled)fail('POLICY_DISABLED');return s;}
 async function command(user,action,input){validateLoopInput(action,input);await fence(user,input);return checked(user,action,input);}
 async function daily(user,input){
  validateLoopInput('daily',input);await fence(user,input);
  const attempt=randomUUID();
  const started=await checked(user,'daily_start',{...input,attempt});
  if(!started.claimed)return started;
  const plan_id=started.run.plan_id;
  let status='ready',error_code=null;
  try{await reading.plan(user,{...input,request_id:plan_id,budget_minutes:90,include_completed:false,refresh:true});}
  catch(e){status='failed';error_code=['POLICY_TIMEOUT','SOURCE_CONFLICT','REVISION_CONFLICT','POLICY_DISABLED','LEDGER_UNAVAILABLE'].includes(e.code)?e.code:'READING_UNAVAILABLE';}
  // Fence again: a clear/pause/restore while the worker ran must never resurrect it.
  await fence(user,input);
  return checked(user,'daily_finish',{...input,attempt,plan_id,status,error_code});
 }
 return {daily,loop_state:(u,i)=>command(u,'loop_state',i),action_create:(u,i)=>command(u,'action_create',i),action_complete:(u,i)=>command(u,'action_complete',i)};
}
