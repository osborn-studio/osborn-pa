import {cronAuth} from '../lib/notion.js';
import {readingRuntime} from '../lib/brain-reading/runtime.js';
import {featureEnabled,flagMode} from '../lib/auth/feature-flag.js';
import {grantedUsers} from '../lib/channel-binding.js';
const FLAGS=['BRAIN_DAILY_AUTOMATION','BRAIN_DAILY_LOOP_ENABLED','BRAIN_READING_ENABLED'];
const headers={'Cache-Control':'no-store'};
const disabled=()=>Response.json({status:'disabled'},{headers});
export const maxDuration=60;
// Per granted user (second-user design §3.4, I6): candidates come from feature_grant_users and each
// one must still pass all three gates (in 'owner' mode that is the owner alone, as today). One
// user's failure is counted and never stops the others. Scheduler logs carry counts only.
export async function GET(request){
 if(!cronAuth(request))return Response.json({error:'unauthorized'},{status:401});
 const env=process.env;
 if(FLAGS.some(flag=>!flagMode(flag,env)))return disabled();
 let users;
 try{users=await grantedUsers('brain_daily_automation');}catch{return Response.json({error:'daily_unavailable'},{status:503,headers});}
 const counts={users:0,ran:0,skipped:0,failed:0};
 let service=null;
 for(const user of users){
  let allowed=true;
  for(const flag of FLAGS)if(!(await featureEnabled(flag,user,env))){allowed=false;break;}
  if(!allowed)continue;
  counts.users++;
  try{
   service??=readingRuntime(env);
   const state=await service.state(user);
   if(state.clearing||state.policy_enabled===false||!state.state){counts.skipped++;continue;}
   const result=await service.daily(user,{epoch:state.state?.profile.epoch,runtime_generation:state.runtime_generation});
   if(result.run.status==='failed')counts.failed++;else counts.ran++;
  }catch{counts.failed++;}
 }
 // Scheduler logs never contain user ids, article titles, source identities or task text.
 console.log(`[brain-reading-daily] users=${counts.users} ran=${counts.ran} skipped=${counts.skipped} failed=${counts.failed}`);
 const status=counts.users===0?'no_users':counts.failed>0&&counts.ran===0&&counts.skipped===0?'failed':counts.failed>0?'partial':counts.ran>0?'ready':'skipped';
 return Response.json({status,...counts},{status:status==='failed'?503:200,headers});
}
