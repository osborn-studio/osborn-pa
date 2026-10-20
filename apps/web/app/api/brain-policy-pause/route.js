import {resolveAuthorizedUser} from '../lib/auth/resolve-user.js';
import {featureEnabled} from '../lib/auth/feature-flag.js';
import {uuid} from '../lib/brain-reading/state.js';
import {readInput} from '../lib/brain-reading/http.js';
import {validateControlInput} from '../lib/brain-reading/control.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
export const runtime='nodejs';
export async function POST(request){
 const reply=(x,s)=>Response.json(x,{status:s,headers:{'Cache-Control':'no-store'}});
 try{
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')return reply({ok:false,code:'ORIGIN_REJECTED'},403);
  // Session only; access is BRAIN_POLICY_CONTROL_ENABLED owner|allowlist (+ `brain_policy_control` grant), design §3.2.
  const u=await resolveAuthorizedUser(request,{integrationToken:null});if(!uuid(u.userId))return reply({ok:false,code:'SESSION_REQUIRED'},401);
  if(u.source!=='session')return reply({ok:false,code:'SESSION_REQUIRED'},403);
  if(!(await featureEnabled('BRAIN_POLICY_CONTROL_ENABLED',u.userId)))return reply({ok:false,code:'FEATURE_DISABLED'},403);
  const v=await readInput(request);validateControlInput(v);if(v.action!=='pause')return reply({ok:false,code:'INVALID_INPUT'},422);
  const {data,error}=await getServiceSupabase().rpc('brain_policy_access',{p_actor:u.userId,p_action:'pause',p_input:{...v,actor_kind:'owner_session'}});
  if(error)return reply({ok:false,code:'CONTROL_UNAVAILABLE'},503);return reply(data,data?.ok?200:409);
 }catch{return reply({ok:false,code:'CONTROL_UNAVAILABLE'},503);}
}
