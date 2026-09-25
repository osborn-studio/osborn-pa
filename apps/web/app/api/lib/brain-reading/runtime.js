import {createService} from './service.js';
import {createDailyLoop} from './daily.js';
import {deletionLedger} from './ledger.js';
import {getServiceSupabase} from '../knowledge/supabase.js';
export function readingRuntime(env=process.env){
 const call=async(name,args)=>{const {data,error}=await getServiceSupabase().rpc(name,args);if(error)throw Object.assign(new Error('READING_UNAVAILABLE'),{code:'READING_UNAVAILABLE',status:503});return data;};
 const reading=createService({ledger:deletionLedger(env),learning:(user,action,input)=>call('brain_learning_access',{p_actor:user,p_action:action,p_input:input}),rpc:(user,action,input)=>call('brain_reading_access',{p_user:user,p_action:action,p_input:input})});
 return {...reading,...createDailyLoop({reading,rpc:(user,action,input)=>call('brain_daily_access',{p_user:user,p_action:action,p_input:input})})};
}
