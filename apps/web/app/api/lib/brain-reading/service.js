import {validateAction} from './actions.js';
import {reduce,validateEvent,fail,exact,uuid} from './state.js';
import {REGISTRY,MANIFEST_HASH,runPolicy} from './policy.js';
const iso=s=>new Date(s).toISOString();
const sourceId=r=>{try{return new URL(r.url).hostname||r.channel||'unknown';}catch{return r.channel||'unknown';}};
export function createService({rpc,ledger,learning,policy=runPolicy,now=()=>new Date().toISOString()}) {
 async function call(user,action,input) {const r=await rpc(user,action,{...input,runtime_generation:ledger.generation,manifest_hash:MANIFEST_HASH});if(!r?.ok)fail(r?.code||'READING_UNAVAILABLE',r?.code==='PERSONAL_CONTEXT_GONE'?410:409);return r;}
 async function sync(user) {let epoch=await ledger.latest(user);try{await call(user,'restore',{epoch});}catch(e){if(e.code!=='LEDGER_BEHIND')throw e;epoch=await ledger.latest(user);await call(user,'restore',{epoch});}return epoch;}
 async function state(user) {const epoch=await sync(user);const s=await call(user,'state',{epoch});if(learning){try{const l=await learning(user,'status',{runtime_generation:ledger.generation});s.learning_enabled=l.ok&&l.learning_enabled;}catch{s.learning_enabled=false;}}return s;}
 async function exposure(user,input){const epoch=await sync(user);if(input.epoch!==epoch)fail('EPOCH_STALE');if(input.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');if(!learning)fail('LEARNING_DISABLED',503);const r=await learning(user,'exposure',input);if(!r?.ok)fail(r?.code||'LEARNING_DISABLED');return r;}
 async function event(user,e) {
  validateEvent(e);if(e.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');const epoch=await sync(user);if(e.epoch!==epoch)fail('EPOCH_STALE');
  const prior=await call(user,'event',{epoch,event_id:e.event_id});
  if(prior.record){if(JSON.stringify(prior.input)!==JSON.stringify(e)){
   // PostgreSQL jsonb key order differs: structural canonical compare.
   const canonical=v=>v&&typeof v==='object'?(Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))):v;
   if(JSON.stringify(canonical(prior.input))!==JSON.stringify(canonical(e)))fail('EVENT_CONFLICT');
  }return {ok:true,record:prior.record,replayed:true};}
  const snapshot=await call(user,'state',{epoch});
  const original=e.type==='undo'?(await call(user,'event',{epoch,event_id:e.target})).record:null;
  if(original&&original.event.runtime_generation!==ledger.generation)fail('UNDO_CONFLICT');
  const next=reduce(snapshot.state,e,now(),original);
  return call(user,'apply',{epoch,event_id:e.event_id,input:e,...next,write_revision:snapshot.write_revision});
 }
 async function actions(user,input) {
  validateAction(input);
  if(input.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');
  const epoch=await sync(user);if(input.epoch!==epoch)fail('EPOCH_STALE');
  return call(user,input.operation==='list'?'actions_list':input.operation==='delete'?'actions_delete':'actions_save',input);
 }
 async function clear(user,input) {
  exact(input,['epoch','runtime_generation','event_id','expected_revision']);
  if(!uuid(input.event_id)||!Number.isSafeInteger(input.expected_revision)||input.expected_revision<0||!Number.isSafeInteger(input.epoch)||input.epoch<1)fail('INVALID_INPUT',422);
  // No automatic rebase: an old browser cannot clear newly recreated preferences.
  if(input.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');
  const epoch=await ledger.latest(user);
  if(epoch!==input.epoch){await call(user,'restore',{epoch});fail('EPOCH_STALE');}
  const begin=await call(user,'clear_begin',input);
  const persisted=await ledger.advance(user,begin.epoch,input.event_id);
  if(persisted!==begin.epoch)fail('CLEAR_CONFLICT');
  return call(user,'clear_finish',{epoch:begin.epoch,event_id:input.event_id});
 }
 async function plan(user,req) {
  if(req.runtime_generation!==ledger.generation)fail('RUNTIME_STALE');
  const epoch=await sync(user);if(req.epoch!==epoch)fail('EPOCH_STALE');
  const old=await call(user,'load',{epoch,plan_id:req.refresh?req.request_id:null,budget_minutes:req.budget_minutes,include_completed:req.include_completed});
  if(old.plan){
   if(req.refresh&&(old.plan.request.budget_minutes!==req.budget_minutes||old.plan.request.include_completed!==req.include_completed||old.plan.request.refresh!==req.refresh))fail('EVENT_CONFLICT');
   return old;
  }
  const s=await call(user,'snapshot',{epoch});if(!REGISTRY.some(x=>x.artifact===s.artifact))fail('POLICY_NOT_BUNDLED',503);
  const {input,pins,candidates,omitted,scope,as_of}=buildPolicyInput(s,user,req);
  const result=await policy(input,{artifact:s.artifact}),next=structuredClone(s.state);
  next.presentation.revision++;next.presentation.last_exploration_topic=result.next_exploration_topic;
  const served=new Map(next.presentation.served.map(x=>[x.body_hash,x]));for(const x of result.selected)served.set(x.body_hash,{body_hash:x.body_hash,at:as_of});
  next.presentation.served=[...served.values()].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,1000);
  // Persist source byte offsets only; live authorization reconstructs quotations.
  result.selected=result.selected.map(x=>({canonical_id:x.canonical_id,version_id:x.version_id,body_hash:x.body_hash,c:x.c,p:x.p,minutes:x.minutes,estimate_is_lower_bound:x.estimate_is_lower_bound,matches:x.matches.map(({field,hash,start,end})=>({field,hash,start,end,unit:'utf8-bytes'})),title_hash:pins.find(p=>p.canonical_id===x.canonical_id&&p.version_id===x.version_id).title_hash,source_id:candidates.find(c=>c.canonical_id===x.canonical_id&&c.version_id===x.version_id).source_id}));
  result.policy_plan_hash=result.plan_hash;delete result.plan_hash;
  result.coverage={window:100,considered:s.sources.length,oversize_or_budget_omitted:omitted,quality_known:0,reliable_dates_known:0};
  result.request={budget_minutes:req.budget_minutes,include_completed:req.include_completed,refresh:req.refresh};
  const stored={scope,as_of,policy_artifact:s.artifact,selected:result.selected,policy_plan_hash:result.policy_plan_hash,coverage:result.coverage,request:result.request};
  return call(user,'commit',{epoch,plan_id:req.request_id,request:result.request,result:stored,state:next,pins,write_revision:s.write_revision,generation:s.generation,artifact:s.artifact});
 }
 return {state,event,clear,plan,exposure,actions};
}

export function buildPolicyInput(s,user,req) {
  const scope=user,as_of=iso(s.as_of),candidates=[],pins=[];let bytes=0,omitted=0;
  for(const r of s.sources){
   if(r.body===null){omitted++;continue;}
   const size=Buffer.byteLength(r.body,'utf8');if(size>2097152||Buffer.byteLength(r.title||'')>16384||bytes+size>67108864){omitted++;continue;}bytes+=size;
   pins.push({canonical_id:r.canonical_id,version_id:r.version_id,body_hash:r.body_hash,title_hash:r.title_hash,capture_epoch:r.capture_epoch});
   candidates.push({canonical_id:r.canonical_id,version_id:r.version_id,scope,source_id:sourceId(r),body:r.body,body_hash:r.body_hash,title:r.title||'',title_hash:r.title_hash,available_at:iso(r.available_at),event_at:null,published_at:null,completeness:r.completeness==='complete'?'complete':'partial',quality:null});
  }
  const profile=structuredClone(s.state.profile);profile.questions=profile.questions.map(({text,...q})=>q);
  const input={schema_version:'brain-recommendation-input/1',scope,as_of,budget_minutes:req.budget_minutes,include_completed:req.include_completed,profile,presentation:s.state.presentation,candidates};
  return {input,pins,candidates,omitted,scope,as_of};
}
