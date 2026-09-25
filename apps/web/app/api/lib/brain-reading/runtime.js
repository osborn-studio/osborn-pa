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
 const reading=createService({ledger:deletionLedger(env),learning:(user,action,input)=>call('brain_learning_access',{p_actor:user,p_action:action,p_input:input}),rpc:(user,action,input)=>call('brain_reading_access',{p_user:user,p_action:action,p_input:input})});
 return {...reading,...createDailyLoop({reading,rpc:(user,action,input)=>call('brain_daily_access',{p_user:user,p_action:action,p_input:input})})};
}
readingRuntime.defaults=Object.freeze({READING_RPC_TIMEOUT_MS});
