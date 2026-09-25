import {cronAuth} from '../lib/notion.js';
import {readingRuntime} from '../lib/brain-reading/runtime.js';
import {uuid} from '../lib/brain-reading/state.js';
export const maxDuration=60;
export async function GET(request){
 if(!cronAuth(request))return Response.json({error:'unauthorized'},{status:401});
 const env=process.env;
 if(env.BRAIN_DAILY_AUTOMATION!=='owner'||env.BRAIN_DAILY_LOOP_ENABLED!=='owner'||env.BRAIN_READING_ENABLED!=='owner')return Response.json({status:'disabled'},{headers:{'Cache-Control':'no-store'}});
 try{
  if(!uuid(env.OWNER_USER_ID))throw Error('OWNER_REQUIRED');
  const service=readingRuntime(env),state=await service.state(env.OWNER_USER_ID);
  if(state.clearing||state.policy_enabled===false||!state.state)return Response.json({status:state.clearing?'clearing':state.policy_enabled===false?'paused':'no_profile'},{headers:{'Cache-Control':'no-store'}});
  const result=await service.daily(env.OWNER_USER_ID,{epoch:state.state?.profile.epoch,runtime_generation:state.runtime_generation});
  // Scheduler logs never contain article titles, source identities or task text.
  return Response.json({status:result.run.status},{status:result.run.status==='failed'?503:200,headers:{'Cache-Control':'no-store'}});
 }catch{return Response.json({error:'daily_unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});}
}
