import {randomUUID} from 'node:crypto';
import {cronAuth} from '../lib/notion.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
import {deletionLedger} from '../lib/brain-reading/ledger.js';
import {createPolicyControl} from '../lib/brain-reading/control.js';
import {featureEnabled} from '../lib/auth/feature-flag.js';
import {grantedUsers} from '../lib/channel-binding.js';
export const maxDuration=60;
const headers={'Cache-Control':'no-store'};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Per authorized user (second-user design section 3.4, I6; Phase 3 spec section 6 removes the owner-only filter):
// brain_policy_control grant holders that pass BRAIN_POLICY_CONTROL_ENABLED for themselves. BRAIN_LEARNING_AUTOMATION
// ('owner' | 'allowlist') stays the on/off master switch; WHO may be evaluated is decided by the per-user flag, the
// grant, the evaluator principal's tenant_scope and the user's own learning_config (off by default), not by a
// hard-coded owner check. The evaluator is a registered scheduler principal with the `evaluate` capability
// (BRAIN_LEARNING_PRINCIPAL_ID) acting on each user in its tenant_scope; without it the user acts as itself,
// which the database accepts only for an admin (the owner today). One user's failure is counted and never
// stops the others; logs carry counts only.
export async function GET(request){
 if(!cronAuth(request))return Response.json({error:'unauthorized'},{status:401});
 const env=process.env;
 const mode=env.BRAIN_LEARNING_AUTOMATION;
 if(mode!=='owner'&&mode!=='allowlist')return Response.json({status:'disabled'});
 const principal=UUID.test(env.BRAIN_LEARNING_PRINCIPAL_ID??'')?env.BRAIN_LEARNING_PRINCIPAL_ID.toLowerCase():null;
 let users;
 try{
  const granted=await grantedUsers('brain_policy_control');
  users=[];for(const user of granted)if(await featureEnabled('BRAIN_POLICY_CONTROL_ENABLED',user,env))users.push(user);
 }catch{return Response.json({error:'learning_unavailable'},{status:503});}
 const rpc=async(name,args)=>{const {data,error}=await getServiceSupabase().rpc(name,args);if(error)throw Error('unavailable');return data;};
 const actorOf=(user,ctx)=>ctx?.actor??user;
 const service=createPolicyControl({ledger:deletionLedger(env),reading:(u,a,v)=>rpc('brain_reading_access',{p_user:u,p_action:a,p_input:v}),control:(u,a,v,ctx)=>rpc('brain_policy_access',{p_actor:actorOf(u,ctx),p_user:u,p_action:a,p_input:v}),learning:(u,a,v,ctx)=>rpc('brain_learning_access',{p_actor:actorOf(u,ctx),p_user:u,p_action:a,p_input:v})});
 const counts={users:users.length,evaluated:0,failed:0};
 const results=[];
 for(const user of users){
  try{
   const actor=principal??user;
   // The generation hint comes from learning status (the evaluation principal may not read policy status).
   const status=await service(user,{action:'learning_status'},'learning_cron',actor);
   const result=await service(user,{action:'learning_evaluate',request_id:randomUUID(),generation:status.generation,runtime_generation:status.runtime_generation},'learning_cron',actor);
   results.push(result);counts.evaluated++;
  }catch{counts.failed++;}
 }
 console.log(`[brain-policy-learning] users=${counts.users} evaluated=${counts.evaluated} failed=${counts.failed}`);
 if(counts.users>0&&counts.evaluated===0)return Response.json({error:'learning_unavailable',scheduler:counts},{status:503,headers});
 // Single-user result keeps its former shape (the owner today); several users are summarized.
 return Response.json(counts.users===1&&results.length===1?{...results[0],scheduler:counts}:{status:counts.users===0?'no_users':'evaluated',scheduler:counts},{headers});
}
