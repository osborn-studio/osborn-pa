import {randomUUID} from 'node:crypto';
import {cronAuth} from '../lib/notion.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
import {deletionLedger} from '../lib/brain-reading/ledger.js';
import {createPolicyControl} from '../lib/brain-reading/control.js';
export const maxDuration=60;
export async function GET(request){
 if(!cronAuth(request))return Response.json({error:'unauthorized'},{status:401});
 if(process.env.BRAIN_LEARNING_AUTOMATION!=='owner')return Response.json({status:'disabled'});
 try{
  const rpc=async(name,args)=>{const {data,error}=await getServiceSupabase().rpc(name,args);if(error)throw Error('unavailable');return data;};
  const service=createPolicyControl({ledger:deletionLedger(process.env),reading:(u,a,v)=>rpc('brain_reading_access',{p_user:u,p_action:a,p_input:v}),control:(u,a,v)=>rpc('brain_policy_access',{p_actor:u,p_action:a,p_input:v}),learning:(u,a,v)=>rpc('brain_learning_access',{p_actor:u,p_action:a,p_input:v})});
  const user=process.env.OWNER_USER_ID,status=await service(user,{action:'status'});
  const result=await service(user,{action:'learning_evaluate',request_id:randomUUID(),generation:status.generation,runtime_generation:status.runtime_generation});
  return Response.json(result,{headers:{'Cache-Control':'no-store'}});
 }catch{return Response.json({error:'learning_unavailable'},{status:503});}
}
