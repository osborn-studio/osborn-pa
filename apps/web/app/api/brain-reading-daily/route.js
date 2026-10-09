import {cronAuth} from '../lib/notion.js';
import {readingRuntime} from '../lib/brain-reading/runtime.js';
import {uuid} from '../lib/brain-reading/state.js';
import {featureEnabled,flagMode} from '../lib/auth/feature-flag.js';
const FLAGS=['BRAIN_DAILY_AUTOMATION','BRAIN_DAILY_LOOP_ENABLED','BRAIN_READING_ENABLED'];
const disabled=()=>Response.json({status:'disabled'},{headers:{'Cache-Control':'no-store'}});
export const maxDuration=60;
export async function GET(request){
 if(!cronAuth(request))return Response.json({error:'unauthorized'},{status:401});
 const env=process.env;
 if(FLAGS.some(flag=>!flagMode(flag,env)))return disabled();
 try{
  if(!uuid(env.OWNER_USER_ID))throw Error('OWNER_REQUIRED');
  // The scheduler still runs for the owner only; per-user iteration (I6) is a later package.
  for(const flag of FLAGS)if(!(await featureEnabled(flag,env.OWNER_USER_ID,env)))return disabled();
  const service=readingRuntime(env),state=await service.state(env.OWNER_USER_ID);
  if(state.clearing||state.policy_enabled===false||!state.state)return Response.json({status:state.clearing?'clearing':state.policy_enabled===false?'paused':'no_profile'},{headers:{'Cache-Control':'no-store'}});
  const result=await service.daily(env.OWNER_USER_ID,{epoch:state.state?.profile.epoch,runtime_generation:state.runtime_generation});
  // Scheduler logs never contain article titles, source identities or task text.
  return Response.json({status:result.run.status},{status:result.run.status==='failed'?503:200,headers:{'Cache-Control':'no-store'}});
 }catch{return Response.json({error:'daily_unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});}
}
