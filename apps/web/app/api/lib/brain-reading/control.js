import {createHash,timingSafeEqual} from 'node:crypto';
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
export function createPolicyControl({reading,control,learning,ledger,policy=runPolicy}){
 const call=async(user,action,input)=>{const r=await control(user,action,input);if(!r?.ok)fail(r?.code||'CONTROL_UNAVAILABLE');return r;};
 async function sync(user){const epoch=await ledger.latest(user);const r=await reading(user,'restore',{epoch,runtime_generation:ledger.generation,manifest_hash:MANIFEST_HASH});if(!r?.ok)fail(r?.code||'CONTROL_UNAVAILABLE');return epoch;}
 return async(user,v,actor_kind='control_bearer')=>{
  if(v.action==='pause')return call(user,'pause',{...v,actor_kind});
  const epoch=await sync(user);
  if(v.action==='status'){
   const r=await call(user,'status',{runtime_generation:ledger.generation});
   // The learner only recommends; the owner applies it with activate/rollback. Status never depends on it.
   let rec=null;
   try{const l=learning&&await learning(user,'status',{runtime_generation:ledger.generation});rec=l?.learning_recommendation??null;}catch{rec=null;}
   if(rec&&!REGISTRY.some(x=>x.artifact===rec.target))rec=null;
   return {...r,epoch,bundled:REGISTRY.map(({artifact,version})=>({artifact,version})),candidate:CANDIDATE,deploy_manifest:MANIFEST_HASH,compatible:r.manifest_hash===MANIFEST_HASH,learning_recommendation:rec};
  }
  if(['learning_configure','learning_evaluate'].includes(v.action)){
   if(v.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');
   if(v.action==='learning_evaluate'){if(![BASELINE,CANDIDATE].every(a=>REGISTRY.some(p=>p.artifact===a)))fail('POLICY_NOT_BUNDLED');await preflight(policy);}
   const r=await learning(user,v.action==='learning_configure'?'configure':'evaluate',{...v,manifest_hash:MANIFEST_HASH,bundled_artifacts:REGISTRY.map(p=>p.artifact)});
   if(!r?.ok)fail(r?.code||'CONTROL_UNAVAILABLE');return r;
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
 exact(v,fields);
 if(v.action==='learning_configure'&&typeof v.enabled!=='boolean')fail('INVALID_INPUT',422);
 if(v.action!=='status'&&!uuid(v.request_id))fail('INVALID_INPUT',422);
 if(v.action==='pause'&&v.reason!=='owner_emergency'||v.action==='activate'&&v.reason!=='owner_reviewed'||v.action==='rollback'&&v.reason!=='baseline_recovery')fail('INVALID_INPUT',422);
 for(const key of ['generation','runtime_generation','epoch'])if(key in v&&(!Number.isSafeInteger(v[key])||v[key]<1))fail('INVALID_INPUT',422);
 if(v.action==='activate'&&!/^[a-f0-9]{64}$/.test(v.target))fail('INVALID_INPUT',422);
 if(v.action==='shadow'&&![60,90,120].includes(v.budget_minutes))fail('INVALID_INPUT',422);
}
export function createControlHandler({env,service,pause}){return async request=>{
 try{
  const c=env();if(!uuid(c.OWNER_USER_ID)||!(await featureEnabled('BRAIN_POLICY_CONTROL_ENABLED',c.OWNER_USER_ID,c)))fail('CONTROL_DISABLED',503);
  // Only a dedicated bearer. Browser sessions and worker credentials are not fallbacks.
  if(request.headers.has('cookie')||request.headers.has('origin'))fail('CONTROL_TOKEN_REQUIRED',403);
  const auth=request.headers.get('authorization')??'',expected=c.BRAIN_POLICY_CONTROL_TOKEN_SHA256??'';
  if(!/^[a-f0-9]{64}$/.test(expected)||!auth.startsWith('Bearer ')||auth.length<39||auth.length>1024||!timingSafeEqual(createHash('sha256').update(auth.slice(7)).digest(),Buffer.from(expected,'hex')))fail('CONTROL_TOKEN_REQUIRED',403);
  const v=await readInput(request);validateControlInput(v);
  const result=v.action==='pause'?await pause(c.OWNER_USER_ID,{...v,actor_kind:'control_bearer'}):await service()(c.OWNER_USER_ID,v);
  if(!result?.ok)fail(result?.code||'CONTROL_UNAVAILABLE');
  return reply(result);
 }catch(e){return reply({ok:false,code:typeof e.code==='string'&&/^[A-Z_]+$/.test(e.code)?e.code:'CONTROL_UNAVAILABLE'},e.status||503);}
};}
