import {createPolicyControl,createControlHandler} from '../lib/brain-reading/control.js';
import {deletionLedger} from '../lib/brain-reading/ledger.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
export const runtime='nodejs';
export const maxDuration=30;
async function rpc(name,args){const {data,error}=await getServiceSupabase().rpc(name,args);if(error)throw new Error('CONTROL_UNAVAILABLE');return data;}
const control=(user,action,input)=>rpc('brain_policy_access',{p_actor:user,p_action:action,p_input:input});
export const POST=createControlHandler({env:()=>process.env,pause:(user,input)=>control(user,'pause',input),service:()=>createPolicyControl({ledger:deletionLedger(process.env),control,learning:(user,action,input)=>rpc('brain_learning_access',{p_actor:user,p_action:action,p_input:input}),reading:(user,action,input)=>rpc('brain_reading_access',{p_user:user,p_action:action,p_input:input})})});
