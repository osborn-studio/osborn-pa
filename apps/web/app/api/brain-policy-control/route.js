import {createPolicyControl,createControlHandler} from '../lib/brain-reading/control.js';
import {deletionLedger} from '../lib/brain-reading/ledger.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
import {resolveServicePrincipal} from '../lib/auth/api-token.js';
export const runtime='nodejs';
export const maxDuration=30;
async function rpc(name,args){const {data,error}=await getServiceSupabase().rpc(name,args);if(error)throw new Error('CONTROL_UNAVAILABLE');return data;}
// p_actor is the scheduler principal the bearer resolved to (ctx.actor); p_user is the target tenant.
const control=(user,action,input,ctx)=>rpc('brain_policy_access',{p_actor:ctx?.actor??user,p_user:user,p_action:action,p_input:input});
const learning=(user,action,input,ctx)=>rpc('brain_learning_access',{p_actor:ctx?.actor??user,p_user:user,p_action:action,p_input:input});
export const POST=createControlHandler({
 env:()=>process.env,
 principal:token=>resolveServicePrincipal(getServiceSupabase(),token),
 pause:(user,input,actor)=>control(user,'pause',input,{actor}),
 service:()=>createPolicyControl({ledger:deletionLedger(process.env),control,learning,reading:(user,action,input)=>rpc('brain_reading_access',{p_user:user,p_action:action,p_input:input})}),
});
