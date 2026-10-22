import {createService} from './service.js';
import {createDailyLoop} from './daily.js';
import {deletionLedger} from './ledger.js';
import {getServiceSupabase} from '../knowledge/supabase.js';
// Bounded like knowledge-list (8s) and the workers (10s): a stalled database must
// surface as READING_UNAVAILABLE while the browser (30s fetch) can still retry the
// same event_id, instead of pinning the function until the platform kills it.
// The RPC may still commit after the client abandons it; replay by event_id covers that.
const READING_RPC_TIMEOUT_MS=10000;
export function readingRuntime(env=process.env,{rpcTimeoutMs=READING_RPC_TIMEOUT_MS}={}){
 const call=async(name,args)=>{const {data,error}=await getServiceSupabase().rpc(name,args).abortSignal(AbortSignal.timeout(rpcTimeoutMs));if(error)throw Object.assign(new Error('READING_UNAVAILABLE'),{code:'READING_UNAVAILABLE',status:503});return data;};
 // The reading runtime acts for the signed-in user on their own tenant: p_actor = p_user = the session user
 // (self-service); operator actions go through the policy control routes instead.
 const reading=createService({ledger:deletionLedger(env),learning:(user,action,input,ctx)=>call('brain_learning_access',{p_actor:ctx?.actor??user,p_user:user,p_action:action,p_input:input}),rpc:(user,action,input)=>call('brain_reading_access',{p_user:user,p_action:action,p_input:input})});
 return {...reading,...createDailyLoop({reading,rpc:(user,action,input)=>call('brain_daily_access',{p_user:user,p_action:action,p_input:input})})};
}
readingRuntime.defaults=Object.freeze({READING_RPC_TIMEOUT_MS});
