import {resolveAuthorizedUser} from '../lib/auth/resolve-user.js';
import {featureGranted} from '../lib/auth/feature-flag.js';
import {uuid} from '../lib/brain-reading/state.js';
import {readInput} from '../lib/brain-reading/http.js';
import {validateControlInput} from '../lib/brain-reading/control.js';
import {getServiceSupabase} from '../lib/knowledge/supabase.js';
export const runtime='nodejs';
// Emergency pause of the signed-in user's OWN recommendations (second-user design section 6): any same-origin
// session whose account holds the brain_policy_control grant (the owner always may) pauses its own policy.
// The tenant is the session user and the SQL actor is the same session user: nothing in the body can name another
// user, and the database decides (self-service pause for everyone, admin column for admins).
export async function POST(request){
 const reply=(x,s)=>Response.json(x,{status:s,headers:{'Cache-Control':'no-store'}});
 try{
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')return reply({ok:false,code:'ORIGIN_REJECTED'},403);
  const u=await resolveAuthorizedUser(request,{integrationToken:null});if(!uuid(u.userId)||u.source!=='session')return reply({ok:false,code:'SESSION_REQUIRED'},403);
  const owner=u.userId===process.env.OWNER_USER_ID;
  if(!owner&&!(await featureGranted('brain_policy_control',u.userId)))return reply({ok:false,code:'SESSION_REQUIRED'},403);
  const v=await readInput(request);if(v&&typeof v==='object'&&'user_id' in v)return reply({ok:false,code:'INVALID_INPUT'},422);
  validateControlInput({...v,user_id:u.userId});if(v.action!=='pause')return reply({ok:false,code:'INVALID_INPUT'},422);
  const {data,error}=await getServiceSupabase().rpc('brain_policy_access',{p_actor:u.userId,p_user:u.userId,p_action:'pause',p_input:{...v,actor_kind:owner?'owner_session':'user_session'}});
  if(error)return reply({ok:false,code:'CONTROL_UNAVAILABLE'},503);return reply(data,data?.ok?200:data?.code==='FORBIDDEN'?403:409);
 }catch{return reply({ok:false,code:'CONTROL_UNAVAILABLE'},503);}
}
