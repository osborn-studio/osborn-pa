import { resolveUserId } from '../../lib/auth/resolve-user.js';
import { getServiceSupabase } from '../../lib/knowledge/supabase.js';
import { deletionLedger } from '../../lib/brain-reading/ledger.js';
import { validate,readJSON,fail,digest } from '../../lib/life-horizon-v2/protocol.js';
import { createLifeHorizonService } from '../../lib/life-horizon-v2/service.js';
export const runtime='nodejs';
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
export async function POST(request) {
 try {
  const {userId}=await resolveUserId(request,{checkSession:true,inboxToken:null,cronSecret:null});
  if(!userId) fail('unauthorized',401);
  if(request.headers.get('origin') !== new URL(request.url).origin || !['same-origin',null].includes(request.headers.get('sec-fetch-site'))) fail('origin_rejected',403);
  const e=process.env;
  if(e.LH_V2_ENABLED!=='owner' || e.OWNER_USER_ID!==userId || !e.LH_HMAC_KEY || e.LH_HMAC_KEY.length<32 || !/^[a-zA-Z0-9_-]{1,32}$/.test(e.LH_HMAC_KEY_VERSION||'')) fail('feedback_unavailable',503);
  // Separate namespace and pseudonym key: never re-use the Reader's account epoch.
  const mapped=Object.fromEntries(Object.entries(e).filter(([k])=>k.startsWith('LH_LEDGER_')).map(([k,v])=>[k.replace('LH_LEDGER_','BRAIN_READING_LEDGER_'),v]));
  mapped.BRAIN_READING_RUNTIME_GENERATION=e.LH_RUNTIME_GENERATION;
  mapped.BRAIN_READING_BACKUP_WINDOW_DAYS=e.LH_BACKUP_WINDOW_DAYS;
  if(!e.LH_LEDGER_NAMESPACE || !e.LH_LEDGER_INDEX_KEY || e.LH_LEDGER_NAMESPACE.toLowerCase()===e.BRAIN_READING_LEDGER_NAMESPACE?.toLowerCase() || e.LH_LEDGER_INDEX_KEY===e.BRAIN_READING_LEDGER_INDEX_KEY)fail('ledger_namespace_conflict',503);
  const ledger=deletionLedger(mapped);
  const rpc=async(user,action,input)=>{const {data,error}=await getServiceSupabase().rpc('pa_lh_access',{p_user:user,p_action:action,p_input:input});if(error) fail('feedback_unavailable',503);return data;};
  const v=validate(await readJSON(request));
  const ownerScope=digest({purpose:'lh-owner/2',userId},e.LH_HMAC_KEY);
  if(v.action!=='state' && request.headers.get('x-lh-owner')!==ownerScope) fail('owner_changed',403);
  const result=await createLifeHorizonService({rpc,ledger,secret:e.LH_HMAC_KEY,keyVersion:e.LH_HMAC_KEY_VERSION})(userId,v);
  return reply({...result,ownerScope});
 } catch(e) {return reply({ok:false,error:/^[a-z_]{1,64}$/.test(e.code||'')?e.code:'feedback_unavailable'},e.status||503);}
}
