import {createPolicyControl,createAdminControlHandler} from '../lib/brain-reading/control.js';
import {deletionLedger} from '../lib/brain-reading/ledger.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
import {inviteAdminGate} from '../lib/invite/admin-invite.js';
export const runtime='nodejs';
export const maxDuration=30;
// POST /api/brain-policy-admin — an admin's browser session runs status / activate / rollback of the Brain policy
// pack for ANY target tenant named in the body (second-user Phase 3 §6 matrix, "策略包激活 / 回滚 是运营者操作").
// p_actor is the session admin the gate resolved (ctx.actor); p_user is the target; the SQL writes the audit row.
async function rpc(name,args){const {data,error}=await getServiceSupabase().rpc(name,args);if(error)throw new Error('CONTROL_UNAVAILABLE');return data;}
const control=(user,action,input,ctx)=>rpc('brain_policy_access',{p_actor:ctx?.actor??user,p_user:user,p_action:action,p_input:input});
const learning=(user,action,input,ctx)=>rpc('brain_learning_access',{p_actor:ctx?.actor??user,p_user:user,p_action:action,p_input:input});
export const POST=createAdminControlHandler({
 env:()=>process.env,
 adminGate:inviteAdminGate,
 service:()=>createPolicyControl({ledger:deletionLedger(process.env),control,learning,reading:(user,action,input)=>rpc('brain_reading_access',{p_user:user,p_action:action,p_input:input})}),
});
