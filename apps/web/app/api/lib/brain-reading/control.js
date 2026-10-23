import {featureEnabled} from '../auth/feature-flag.js';
import {BASELINE,CANDIDATE,REGISTRY,MANIFEST_HASH,runPolicy} from './policy.js';
import {buildPolicyInput} from './service.js';
import {exact,fail,uuid} from './state.js';
import {readInput} from './http.js';
export async function preflight(policy=runPolicy){
 const a=await policy(null,{artifact:BASELINE,kind:'golden'}),b=await policy(null,{artifact:CANDIDATE,kind:'golden'});
 for(const key of ['schema_version','input_schema_sha256','taxonomy_sha256','unicode_sha256','retrieval_version'])if(a.manifest[key]!==b.manifest[key])fail('POLICY_INCOMPATIBLE',503);
 return true;
}
// `actor` is the SERVER-resolved caller (a scheduler principal id for the control bearer and the learning
// cron, the session user for the pause route); `user` is the target tenant. The SQL authorizes the pair
// (spec 6 matrix), so nothing here widens what the caller may do. Callbacks receive the actor as a fourth
// argument `{actor}`; a callback that ignores it acts as the target itself (self-service).
export function createPolicyControl({reading,control,learning,ledger,policy=runPolicy}){
 const deny=r=>fail(r?.code||'CONTROL_UNAVAILABLE',r?.code==='FORBIDDEN'?403:undefined);
 async function sync(user){const epoch=await ledger.latest(user);const r=await reading(user,'restore',{epoch,runtime_generation:ledger.generation,manifest_hash:MANIFEST_HASH});if(!r?.ok)fail(r?.code||'CONTROL_UNAVAILABLE');return epoch;}
 return async(user,v,actor_kind='control_bearer',actor=user)=>{
  const ctx={actor};
  const call=async(target,action,input)=>{const r=await control(target,action,input,ctx);if(!r?.ok)deny(r);return r;};
  if(v.action==='pause')return call(user,'pause',{...v,actor_kind});
  // Read-only generation hint for the evaluation principal: it may not read policy status or recommendations.
  if(v.action==='learning_status'){const r=await learning(user,'status',{runtime_generation:ledger.generation},ctx);if(!r?.ok)deny(r);return r;}
  const epoch=await sync(user);
  if(v.action==='status'){
   const r=await call(user,'status',{runtime_generation:ledger.generation});
   // The learner only recommends; the owner applies it with activate/rollback. Status never depends on it.
   let rec=null;
   try{const l=learning&&await learning(user,'status',{runtime_generation:ledger.generation},ctx);rec=l?.learning_recommendation??null;}catch{rec=null;}
   if(rec&&!REGISTRY.some(x=>x.artifact===rec.target))rec=null;
   return {...r,epoch,bundled:REGISTRY.map(({artifact,version})=>({artifact,version})),candidate:CANDIDATE,deploy_manifest:MANIFEST_HASH,compatible:r.manifest_hash===MANIFEST_HASH,learning_recommendation:rec};
  }
  if(['learning_configure','learning_evaluate'].includes(v.action)){
   if(v.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');
   if(v.action==='learning_evaluate'){if(![BASELINE,CANDIDATE].every(a=>REGISTRY.some(p=>p.artifact===a)))fail('POLICY_NOT_BUNDLED');await preflight(policy);}
   const r=await learning(user,v.action==='learning_configure'?'configure':'evaluate',{...v,manifest_hash:MANIFEST_HASH,bundled_artifacts:REGISTRY.map(p=>p.artifact)},ctx);
   if(!r?.ok)deny(r);return r;
  }
  if(v.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');
  if(['activate','rollback'].includes(v.action)){
   if(v.action==='activate'&&!REGISTRY.some(x=>x.artifact===v.target))fail('POLICY_NOT_BUNDLED');
   await preflight(policy);
   return call(user,v.action,{...v,actor_kind,manifest_hash:MANIFEST_HASH});
  }
  if(v.epoch!==epoch)fail('EPOCH_STALE');
  const context={...v,manifest_hash:MANIFEST_HASH};
  const prior=await call(user,'shadow_get',context);if(prior.metrics)return prior;
  const s=await call(user,'shadow_snapshot',context);
  if(s.generation!==v.generation)fail('REVISION_CONFLICT');
  const {input,pins}=buildPolicyInput(s,user,{budget_minutes:v.budget_minutes,include_completed:false});
  let begin=performance.now();const a=await policy(input,{artifact:BASELINE});const ams=Math.ceil(performance.now()-begin);
  begin=performance.now();const b=await policy(input,{artifact:CANDIDATE});const bms=Math.ceil(performance.now()-begin);
  const ids=x=>x.selected.map(i=>`${i.canonical_id}:${i.version_id}`),aa=ids(a),bb=ids(b);
  const metrics={baseline_count:aa.length,candidate_count:bb.length,overlap_count:aa.filter(x=>bb.includes(x)).length,position_changes:aa.filter((x,i)=>bb[i]!==x).length,known_quality_count:a.selected.filter(x=>x.c!=='U').length,baseline_ms:ams,candidate_ms:bms,model_calls:0,llm_cost_usd:0};
  return call(user,'shadow_commit',{...context,write_revision:s.write_revision,pins,metrics});
 };
}
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export function validateControlInput(v){
 let fields;
 if(v?.action==='status')fields=['action'];
 else if(v?.action==='pause')fields=['action','request_id','reason'];
 else if(v?.action==='activate')fields=['action','request_id','reason','generation','runtime_generation','target'];
 else if(v?.action==='rollback')fields=['action','request_id','reason','generation','runtime_generation'];
 else if(v?.action==='shadow')fields=['action','request_id','epoch','generation','runtime_generation','budget_minutes'];
 else if(v?.action==='learning_configure')fields=['action','request_id','generation','runtime_generation','enabled'];
 else if(v?.action==='learning_evaluate')fields=['action','request_id','runtime_generation','generation'];
 else fail('INVALID_INPUT',422);
 exact(v,[...fields,'user_id']);
 if(!uuid(v.user_id))fail('INVALID_INPUT',422);
 if(v.action==='learning_configure'&&typeof v.enabled!=='boolean')fail('INVALID_INPUT',422);
 if(v.action!=='status'&&!uuid(v.request_id))fail('INVALID_INPUT',422);
 if(v.action==='pause'&&v.reason!=='owner_emergency'||v.action==='activate'&&v.reason!=='owner_reviewed'||v.action==='rollback'&&v.reason!=='baseline_recovery')fail('INVALID_INPUT',422);
 for(const key of ['generation','runtime_generation','epoch'])if(key in v&&(!Number.isSafeInteger(v[key])||v[key]<1))fail('INVALID_INPUT',422);
 if(v.action==='activate'&&!/^[a-f0-9]{64}$/.test(v.target))fail('INVALID_INPUT',422);
 if(v.action==='shadow'&&![60,90,120].includes(v.budget_minutes))fail('INVALID_INPUT',422);
}
// The control bearer is a registered service principal (kind 'scheduler', capabilities policy_control) rather than
// an environment hash: `principal(token)` resolves it ({ok, id, kind, tenantScope}), the target tenant comes from
// the body and must be in tenantScope.users, and the principal id is the SQL actor. What the principal may then do
// is decided by brain_principal_can inside the database, not here.
export function createControlHandler({env,service,pause,principal}){return async request=>{
 try{
  const c=env();
  // Only a dedicated bearer. Browser sessions and worker credentials are not fallbacks.
  if(request.headers.has('cookie')||request.headers.has('origin'))fail('CONTROL_TOKEN_REQUIRED',403);
  const auth=request.headers.get('authorization')??'';
  if(!auth.startsWith('Bearer ')||auth.length<39||auth.length>1024)fail('CONTROL_TOKEN_REQUIRED',403);
  const p=await principal(auth.slice(7));
  if(!p?.ok||p.kind!=='scheduler'||!uuid(p.id))fail('CONTROL_TOKEN_REQUIRED',403);
  const body=await readInput(request);validateControlInput(body);
  const {user_id,...v}=body;
  const scope=Array.isArray(p.tenantScope?.users)?p.tenantScope.users.map(x=>String(x).toLowerCase()):[];
  if(!scope.includes(user_id.toLowerCase()))fail('FORBIDDEN',403);
  const user=user_id.toLowerCase();
  if(!(await featureEnabled('BRAIN_POLICY_CONTROL_ENABLED',user,c)))fail('CONTROL_DISABLED',503);
  const result=v.action==='pause'?await pause(user,{...v,actor_kind:'control_bearer'},p.id):await service()(user,v,'control_bearer',p.id);
  if(!result?.ok)fail(result?.code||'CONTROL_UNAVAILABLE');
  return reply(result);
 }catch(e){return reply({ok:false,code:typeof e.code==='string'&&/^[A-Z_]+$/.test(e.code)?e.code:'CONTROL_UNAVAILABLE'},e.status||503);}
};}
// Admin-session handler (spec 2026-10-22-brain-policy-admin): the actor is the signed-in ADMIN the gate resolved
// (inviteAdminGate: profiles.role='admin', browser session only); the target tenant comes from the body. Only
// status / activate / rollback — pause keeps its self-service route, shadow and learning stay with the scheduler.
// The admin pre-check is a fast refusal before any ledger or database call; brain_reading_private.authorize
// remains the authority (its FORBIDDEN is a 403 here) and writes the audit row.
const ADMIN_ACTIONS=new Set(['status','activate','rollback']);
export function createAdminControlHandler({env,adminGate,service}){return async request=>{
 try{
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')fail('ORIGIN_REJECTED',403);
  const gate=await adminGate(request);
  if(!gate?.ok)fail(gate?.status===401?'SESSION_REQUIRED':'ADMIN_REQUIRED',gate?.status===401?401:403);
  if(!uuid(gate.userId))fail('ADMIN_REQUIRED',403);
  const actor=gate.userId.toLowerCase();
  const body=await readInput(request);validateControlInput(body);
  if(!ADMIN_ACTIONS.has(body.action))fail('INVALID_INPUT',422);
  const {user_id,...v}=body;
  const user=user_id.toLowerCase();
  const c=env();
  if(!(await featureEnabled('BRAIN_POLICY_CONTROL_ENABLED',user,c)))fail('CONTROL_DISABLED',503);
  const actor_kind=actor===String(c.OWNER_USER_ID||'').toLowerCase()?'owner_session':'user_session';
  const result=await service()(user,v,actor_kind,actor);
  if(!result?.ok)fail(result?.code||'CONTROL_UNAVAILABLE');
  return reply(result);
 }catch(e){return reply({ok:false,code:typeof e?.code==='string'&&/^[A-Z_]+$/.test(e.code)?e.code:'CONTROL_UNAVAILABLE'},e?.status||503);}
};}
