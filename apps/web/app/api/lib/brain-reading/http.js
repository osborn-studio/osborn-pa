import {validateAction} from './actions.js';
import {validateLoopInput} from './daily.js';
import {parseStrict} from '../bridge/json.js';
import {exact,uuid,fail,validateEvent} from './state.js';
import {featureEnabled,featureGranted} from '../auth/feature-flag.js';
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}});
export async function readInput(request){
 if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')fail('JSON_REQUIRED',415);
 const reader=request.body?.getReader();if(!reader)fail('INVALID_INPUT',422);
 const parts=[];let length=0,timer;
 const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('INPUT_TIMEOUT'),{code:'INPUT_TIMEOUT',status:408})),5000);});
 try {for(;;){const {done,value}=await Promise.race([reader.read(),deadline]);if(done)break;length+=value.length;if(length>16384)fail('INPUT_LIMIT',413);parts.push(Buffer.from(value));}return parseStrict(Buffer.concat(parts));}
 finally{clearTimeout(timer);reader.cancel().catch(()=>{});try{reader.releaseLock();}catch{}}
}
export function createHandler({env,authenticate,service,machineBadges,hasFeature}) {
 return async request=>{
  try {
   const config=env();
   if(request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin))fail('ORIGIN_REJECTED',403);
   const identity=await authenticate(request);
   // No session at all is a real 401 (the page asks the user to log in). A signed-in account that is not
   // admitted to the reading runtime is 403 FEATURE_UNAVAILABLE, so the page never asks an authenticated
   // invitee to log in again. Non-session credentials stay SESSION_REQUIRED 403.
   // Admission is per user (second-user design section 3.1): BRAIN_READING_ENABLED for this user decides whether
   // their reading is on; a user who holds the brain_reading grant but is switched off still reaches `state`
   // and `clear` (honest setup status, and erasure stays available). Everyone else is not admitted.
   if(!identity?.userId)fail('SESSION_REQUIRED',401);
   if(!uuid(identity.userId)||identity.source!=='session')fail('SESSION_REQUIRED',403);
   const deps=hasFeature?{hasFeature}:{};
   const readingOn=await featureEnabled('BRAIN_READING_ENABLED',identity.userId,config,deps);
   if(!readingOn&&!(await featureGranted('brain_reading',identity.userId,deps)))fail('FEATURE_UNAVAILABLE',403);
   const dailyLoopOn=await featureEnabled('BRAIN_DAILY_LOOP_ENABLED',identity.userId,config,deps);
   const v=await readInput(request);
   const loopAction=['daily','loop_state','action_create','action_complete'].includes(v?.action);
   if(loopAction&&!dailyLoopOn)fail('DAILY_LOOP_DISABLED',503);if(!readingOn&&!['state','clear'].includes(v?.action))fail('READING_DISABLED',503);let fields;
   if(loopAction){const {action,...input}=v;validateLoopInput(action,input);fields=Object.keys(v);}
   else if(v?.action==='state')fields=['action'];
   else if(v?.action==='actions')fields=['action','input'];
   else if(v?.action==='event')fields=['action','event'];
   else if(v?.action==='plan')fields=['action','epoch','runtime_generation','request_id','budget_minutes','include_completed','refresh'];
   else if(v?.action==='clear')fields=['action','epoch','runtime_generation','event_id','expected_revision'];
   else if(v?.action==='exposure')fields=['action','epoch','runtime_generation','plan_id','body_hash'];
   else fail('INVALID_INPUT',422);
   exact(v,fields);
   if(v.action==='event')validateEvent(v.event);
   if(v.action==='actions')validateAction(v.input);
   if(['plan','clear','exposure'].includes(v.action)&&(!Number.isSafeInteger(v.epoch)||v.epoch<1||!Number.isSafeInteger(v.runtime_generation)||v.runtime_generation<1))fail('INVALID_INPUT',422);
   if(v.action==='exposure'&&(!uuid(v.plan_id)||!/^[a-f0-9]{64}$/.test(v.body_hash)))fail('INVALID_INPUT',422);
   if(v.action==='plan'&&(!uuid(v.request_id)||![60,90,120].includes(v.budget_minutes)||typeof v.include_completed!=='boolean'||typeof v.refresh!=='boolean'))fail('INVALID_INPUT',422);
   if(v.action==='clear'&&(!uuid(v.event_id)||!Number.isSafeInteger(v.expected_revision)||v.expected_revision<0))fail('INVALID_INPUT',422);
   // A dark launch with no ledger must present setup status, not a backend error.
   // Once enrolled, still load real state while disabled so erasure stays available.
   if(v.action==='state'&&!readingOn&&!config.BRAIN_READING_LEDGER_URL)return reply({ok:true,state:null,availability:'not_enabled',policy_enabled:false,daily_loop_enabled:false});
   const s=service();const {action,...input}=v;
   const result=await s[action](identity.userId,action==='event'?v.event:action==='actions'?v.input:input);
   // Display only (knowledge loop item 5): each planned article's Brain verdict. Never part of the
   // stored plan or its ranking; a failed read leaves the plan unchanged.
   if(action==='plan'&&machineBadges&&Array.isArray(result?.plan?.selected)&&result.plan.selected.length){try{const annotated=await machineBadges(identity.userId,result.plan.selected);if(Array.isArray(annotated)&&annotated.length===result.plan.selected.length)result.plan.selected=annotated;}catch{}}if(action==='state'&&!readingOn)result.policy_enabled=false;if(action==='state')result.daily_loop_enabled=dailyLoopOn;return reply(result);
  }catch(error){
   const code=typeof error.code==='string'&&/^[A-Z_]{1,64}$/.test(error.code)?error.code:'READING_UNAVAILABLE';
   return reply({ok:false,code},error.status||503);
  }
 };
}
