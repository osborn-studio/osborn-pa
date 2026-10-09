import {randomUUID} from 'node:crypto';
import {cronAuth} from '../lib/notion.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
import {deletionLedger} from '../lib/brain-reading/ledger.js';
import {createPolicyControl} from '../lib/brain-reading/control.js';
import {grantedUsers,isOwner} from '../lib/channel-binding.js';
export const maxDuration=60;
const headers={'Cache-Control':'no-store'};
// Per granted user (second-user design §3.4, I6): brain_policy_control grant holders, restricted to
// the owner while BRAIN_LEARNING_AUTOMATION='owner' (today's value); 'allowlist' evaluates every
// holder. One user's failure is counted and never stops the others; logs carry counts only.
export async function GET(request){
 if(!cronAuth(request))return Response.json({error:'unauthorized'},{status:401});
 const mode=process.env.BRAIN_LEARNING_AUTOMATION;
 if(mode!=='owner'&&mode!=='allowlist')return Response.json({status:'disabled'});
 let users;
 try{users=(await grantedUsers('brain_policy_control')).filter(user=>mode==='allowlist'||isOwner(user));}
 catch{return Response.json({error:'learning_unavailable'},{status:503});}
 const rpc=async(name,args)=>{const {data,error}=await getServiceSupabase().rpc(name,args);if(error)throw Error('unavailable');return data;};
 const service=createPolicyControl({ledger:deletionLedger(process.env),reading:(u,a,v)=>rpc('brain_reading_access',{p_user:u,p_action:a,p_input:v}),control:(u,a,v)=>rpc('brain_policy_access',{p_actor:u,p_action:a,p_input:v}),learning:(u,a,v)=>rpc('brain_learning_access',{p_actor:u,p_action:a,p_input:v})});
 const counts={users:users.length,evaluated:0,failed:0};
 const results=[];
 for(const user of users){
  try{
   const status=await service(user,{action:'status'});
   const result=await service(user,{action:'learning_evaluate',request_id:randomUUID(),generation:status.generation,runtime_generation:status.runtime_generation});
   results.push(result);counts.evaluated++;
  }catch{counts.failed++;}
 }
 console.log(`[brain-policy-learning] users=${counts.users} evaluated=${counts.evaluated} failed=${counts.failed}`);
 if(counts.users>0&&counts.evaluated===0)return Response.json({error:'learning_unavailable',scheduler:counts},{status:503,headers});
 // Single-user result keeps its former shape (the owner today); several users are summarized.
 return Response.json(counts.users===1&&results.length===1?{...results[0],scheduler:counts}:{status:counts.users===0?'no_users':'evaluated',scheduler:counts},{headers});
}
