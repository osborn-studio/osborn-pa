// Explicit controls only. This reducer never learns from opening, silence, or value.
export const TOPICS = ['ai-engineering', 'investment-research', 'knowledge-systems'];
export const fail = (code, status=409) => { throw Object.assign(new Error(code),{code,status}); };
export const initial = () => ({profile:{epoch:1,revision:0,personalization_enabled:true,questions:[],topics:[],blocked_sources:[]},presentation:{revision:0,last_exploration_topic:null,completed_hashes:[],deferred:[],served:[]},values:{},targets:{}});
export function exact(v, keys) { if(!v || typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...keys].sort().join('|'))fail('INVALID_INPUT',422); }
const integer = v => Number.isSafeInteger(v)&&v>=0;
const text=(v,max)=>typeof v==='string'&&v.trim().length>0&&[...v].length<=max&&v.isWellFormed();
const date=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export function validateEvent(e) {
 exact(e,['event_id','epoch','runtime_generation','type','target','value','expected_revision','plan_id']);
 if(!integer(e.runtime_generation)||e.runtime_generation<1||!uuid(e.event_id)||!integer(e.epoch)||e.epoch<1||!integer(e.expected_revision)||!text(e.target,200)||!['topic_set','question_set','source_block_set','personalization_set','article_completed','article_defer','article_value','undo'].includes(e.type)||(e.plan_id!==null&&!uuid(e.plan_id)))fail('INVALID_INPUT',422);
 const v=e.value;
 if(e.type==='topic_set'&&(!TOPICS.includes(e.target)||!['more','less','neutral'].includes(v)))fail('INVALID_INPUT',422);
 if(['source_block_set','personalization_set','article_completed'].includes(e.type)&&typeof v!=='boolean')fail('INVALID_INPUT',422);
 if(e.type==='personalization_set'&&e.target!=='enabled')fail('INVALID_INPUT',422);
 if(e.type==='article_defer'&&v!==null&&!date(v))fail('INVALID_INPUT',422);
 if(e.type==='article_value'&&!['useful','not_useful',null].includes(v))fail('INVALID_INPUT',422);
 if(e.type.startsWith('article_')&&(!/^[a-f0-9]{64}$/.test(e.target)||!uuid(e.plan_id)))fail('INVALID_INPUT',422);
 if(e.type==='undo'&&(!uuid(e.target)||v!==null))fail('INVALID_INPUT',422);
 if(e.type==='question_set') {
  if(!uuid(e.target))fail('INVALID_INPUT',422);
  if(v!==null){
   exact(v,['text','keywords','topic_ids','expires_at','deadline','time_sensitive']);
   if(!text(v.text,2000)||!Array.isArray(v.keywords)||v.keywords.length>20||v.keywords.some(k=>!text(k,128))||!Array.isArray(v.topic_ids)||v.topic_ids.some(t=>!TOPICS.includes(t))||new Set(v.topic_ids).size!==v.topic_ids.length||!date(v.expires_at)||(v.deadline!==null&&!date(v.deadline))||typeof v.time_sensitive!=='boolean')fail('INVALID_INPUT',422);
  }
 }
}
const group=e=>['article_completed','article_defer'].includes(e.type)?'presentation':e.type==='article_value'?'value':'profile';
export const targetKey=e=>JSON.stringify([e.type,e.target]);
function get(s,e){
 if(e.type==='topic_set')return s.profile.topics.find(t=>t.topic_id===e.target)?.value??'neutral';
 if(e.type==='question_set')return s.profile.questions.find(q=>q.id===e.target)??null;
 if(e.type==='source_block_set')return s.profile.blocked_sources.includes(e.target);
 if(e.type==='personalization_set')return s.profile.personalization_enabled;
 if(e.type==='article_completed')return s.presentation.completed_hashes.includes(e.target);
 if(e.type==='article_defer')return s.presentation.deferred.find(x=>x.body_hash===e.target)?.until??null;
 return s.values[e.target]?.value??null;
}
function set(s,e,v,now,restore=false){
 if(e.type==='topic_set')s.profile.topics=[...s.profile.topics.filter(x=>x.topic_id!==e.target),{topic_id:e.target,value:v}];
 if(e.type==='question_set')s.profile.questions=[...s.profile.questions.filter(x=>x.id!==e.target),...(v?[restore?v:{...v,id:e.target,created_at:now}]:[])];
 if(e.type==='source_block_set')s.profile.blocked_sources=[...s.profile.blocked_sources.filter(x=>x!==e.target),...(v?[e.target]:[])];
 if(e.type==='personalization_set')s.profile.personalization_enabled=v;
 if(e.type==='article_completed')s.presentation.completed_hashes=[...s.presentation.completed_hashes.filter(x=>x!==e.target),...(v?[e.target]:[])];
 if(e.type==='article_defer')s.presentation.deferred=[...s.presentation.deferred.filter(x=>x.body_hash!==e.target),...(v?[{body_hash:e.target,until:v}]:[])];
 if(e.type==='article_value')s.values[e.target]={value:v,revision:(s.values[e.target]?.revision??0)+1};
}
export function reduce(state,event,now,original=null) {
 validateEvent(event);const s=structuredClone(state);
 if(event.epoch!==s.profile.epoch)fail('EPOCH_STALE');
 let e=event,restore=false,v=e.value;
 if(e.type==='undo'){
  if(!original||original.event.type==='undo')fail('UNDO_CONFLICT');
  e=original.event;restore=true;v=original.before;
  if(s.targets[targetKey(e)]!==original.event.event_id)fail('UNDO_CONFLICT');
 }
 const g=group(e),revision=g==='value'?(s.values[e.target]?.revision??0):s[g].revision;
 if(event.expected_revision!==revision)fail('REVISION_CONFLICT');
 if(!restore&&e.type==='question_set'&&v&&Date.parse(v.expires_at)<=Date.parse(now))fail('EXPIRY_REQUIRED',422);
 if(!restore&&e.type==='article_defer'&&v&&Date.parse(v)<=Date.parse(now))fail('EXPIRY_REQUIRED',422);
 const before=get(s,e);set(s,e,v,now,restore);
 if(s.profile.questions.length>10||s.profile.blocked_sources.length>100||s.presentation.completed_hashes.length>1000||s.presentation.deferred.length>1000||Object.keys(s.values).length>1000)fail('STATE_LIMIT',422);
 if(g!=='value')s[g].revision++;
 s.targets[targetKey(e)]=event.event_id;
 return {state:s,record:{event,before,group:g,revision:g==='value'?s.values[e.target].revision:s[g].revision,undo_target:restore?e:null}};
}
