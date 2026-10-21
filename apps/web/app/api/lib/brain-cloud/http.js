import { parseStrict } from '../bridge/json.js';
import { UUID, exact, fail, validatePins, validateAnalysis, validateUsage, analysisDigest, usageDigest, authorizeWorker, authorizeEraseChannel } from './contract.js';
import { BRAIN_MODELS, currentBrainModel } from './model.js';
import { featureEnabled, flagMode } from '../auth/feature-flag.js';
import { observePrincipal } from '../auth/principal-observation.js';
const fields = {
 shadow_authorize:['grant_id','job_id','pins','authorize_typesafe'], shadow_revoke:['grant_id','job_id'], shadow_check:['grant_id','job_id'],
 source:['saved_id'], enqueue:['saved_id','pins','model','authorize_external_processing','authorization_id'],
 load:['saved_id'], revoke:['job_id'], feedback:['job_id','event_id','expected_revision','value'],
 start:['job_id','execution_id'], report:['job_id','error_code'], claim:['request_id'], job:['job_id'], publish:['job_id','analysis','digest'],
 feedback_replay:['after_event_id'], feedback_pending:[], feedback_outbox:['job_id'], feedback_ack:['job_id','event_id','receipt_id'],
 usage_report:['job_id'],
 // The erase channel (handled before any worker authorization): see eraseChannel().
 erase_pending:[], erase_receipt:['op_id','user_id','seq','log_head_hash','receipt','aborted_jobs'],
};
const eraseActions=new Set(['erase_pending','erase_receipt']);
const workerActions=new Set(['shadow_check','start','claim','job','publish','report','usage_report','feedback_replay','feedback_pending','feedback_outbox','feedback_ack']);
// Protocol 2 only: usage_report; attempt on the actions that act on one attempt; usage on the ones that account for it.
const attemptActions=new Set(['start','report','publish','usage_report']);
const usageActions=new Set(['publish','usage_report']);
const REPORT_CODES=['invalid_source','provider_auth','quota','outcome_unknown','validation','dependency_unavailable'];
// Codes SQL or the contract may return to the caller as they are (everything else becomes source_unavailable).
const PASS_CODE=/^(?:BRAIN_[A-Z_]+|SPEND_[A-Z_]+|ATTEMPT_MISMATCH|USAGE_INVALID|USAGE_CONFLICT|BOUND_SOURCE_MISMATCH|ABORTED_JOB_MISMATCH|SETTLE_FAILED)$/;
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}});
async function input(request) {
 if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')fail('json_required');
 const reader=request.body?.getReader();if(!reader)fail('invalid_request');
 const chunks=[];let size=0;const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
 let abort;const stopped=new Promise((_,reject)=>{abort=()=>reject(Object.assign(new Error('request_cancelled'),{code:'request_cancelled'}));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
 try {for(;;){const {done,value}=await Promise.race([reader.read(),stopped]);if(done)break;size+=value.length;if(size>1100000)fail('input_limit');chunks.push(Buffer.from(value));}return parseStrict(Buffer.concat(chunks));}
 finally {signal.removeEventListener('abort',abort);reader.cancel().catch(()=>{});reader.releaseLock();}
}
function protocolOf(request) {
 const value=request.headers.get('x-pa-machine-protocol');
 if(value===null||value==='1')return 1;
 if(value==='2')return 2;
 return fail('invalid_request');
}
const canonicalUuid=value=>typeof value==='string'&&UUID.test(value)?value.toLowerCase():null;
const boundShape=(micro,version)=>Number.isSafeInteger(micro)&&micro>0&&micro<=1e15&&typeof version==='string'&&version.length>=1&&version.length<=64&&version.isWellFormed();
const HASH=/^[0-9a-f]{64}$/;
/**
 * The exact key set of a worker body for this protocol. `claim` and `report` have optional parts that
 * are validated here: a claim may carry the model and (protocol 2) the cost bound it was priced under;
 * a bound_exceeded report carries the worker's new bound.
 */
function workerKeys(action,body,protocol) {
 const keys=['action',...fields[action]];
 if(protocol===2){
  keys.push('user_id');
  if(attemptActions.has(action))keys.push('attempt');
  if(usageActions.has(action))keys.push('usage');
  if(action==='report'&&body.error_code==='bound_exceeded')keys.push('bound_micro_cny','bound_version');
 }
 if(action==='claim'){
  if(Object.hasOwn(body,'model')){
   if(!BRAIN_MODELS.includes(body.model))fail('invalid_request');
   keys.push('model');
   if(protocol===2&&(Object.hasOwn(body,'bound_micro_cny')||Object.hasOwn(body,'bound_version'))){
    if(!boundShape(body.bound_micro_cny,body.bound_version))fail('invalid_request');
    keys.push('bound_micro_cny','bound_version');
   }
  }
 }
 return keys;
}
/** Canonical-JSON digest of a usage for the append-only usage table, computed here because SQL cannot canonicalize. */
function withUsageDigest(item) {
 if(item.usage===undefined)return item;
 validateUsage(item.usage,null);
 return {...item,usage_digest:usageDigest(item.usage)};
}
/**
 * erase_pending / erase_receipt (second-user Phase 3 §3.1, §5). Dispatched before authorizeWorker, the
 * BRAIN_MACHINE_ENABLED flag and the grant checks: a deletion must complete after the feature grant was
 * removed, the flag switched off and the worker principal revoked. Authority is only "this bearer is a
 * brain_worker principal" (revoked allowed); the operation itself is limited by the database to that
 * principal's own erase ops, and a receipt additionally needs a ledger-verified tombstone.
 * The database side (brain_erase_pending / brain_erase_receipt) and the ledger's verifyTombstone are the
 * deletion-ledger package's (P3-d / spec §5); until they are merged these operations answer
 * machine_unavailable rather than guessing.
 */
async function eraseChannel({request,body,action,protocol,config,supabase,ledger}) {
 if(protocol!==2)fail('protocol_required');
 const {principalId}=await authorizeEraseChannel(request,{supabase});
 const sb=await supabase();
 const call=async(name,args)=>{
  const {data,error}=await sb.rpc(name,args);
  if(error||!data||typeof data.ok!=='boolean')fail('machine_unavailable');
  if(!data.ok)fail(PASS_CODE.test(data.code||'')?data.code:'source_unavailable');
  return data;
 };
 if(action==='erase_pending'){
  exact(body,['action'],'invalid_request');
  return call('brain_erase_pending',{p_principal_id:principalId});
 }
 exact(body,['action',...fields.erase_receipt],'invalid_request');
 const user=canonicalUuid(body.user_id);
 if(!user||!canonicalUuid(body.op_id)||!Number.isSafeInteger(body.seq)||body.seq<1||!HASH.test(body.log_head_hash)
  ||typeof body.receipt!=='string'||!body.receipt.isWellFormed()||body.receipt.length<1||body.receipt.length>16384
  ||!Array.isArray(body.aborted_jobs)||body.aborted_jobs.length>256)fail('invalid_request');
 const aborted=body.aborted_jobs.map(item=>{
  if(item===null||typeof item!=='object'||Array.isArray(item)||!Object.keys(item).every(k=>['job_id','attempt','usage'].includes(k))
   ||!canonicalUuid(item.job_id)||!Number.isSafeInteger(item.attempt)||item.attempt<1)fail('invalid_request');
  return withUsageDigest({...item});
 });
 // The tombstone must exist on the deletion ledger for exactly this user, operation, sequence and head.
 const l=ledger??(await import('../brain-reading/ledger.js')).deletionLedger(config);
 if(typeof l?.verifyTombstone!=='function')fail('machine_unavailable');
 let verified;
 try{verified=await l.verifyTombstone({user,opId:body.op_id.toLowerCase(),seq:body.seq,logHeadHash:body.log_head_hash,receipt:body.receipt});}
 catch{fail('machine_unavailable');}
 if(verified?.ok!==true){
  const code=typeof verified?.code==='string'&&/^[A-Za-z0-9_]{1,64}$/.test(verified.code)?verified.code:'tombstone_invalid';
  fail(/unavailable/i.test(code)?'machine_unavailable':'tombstone_invalid');
 }
 return call('brain_erase_receipt',{p_principal_id:principalId,p_op_id:body.op_id.toLowerCase(),p_user_id:user,p_seq:body.seq,p_log_head_hash:body.log_head_hash,p_receipt:body.receipt,p_aborted_jobs:aborted});
}
export function createHandler({worker=false,env,authenticate,supabase,ledger,featureDeps,workerAuth={}}) {
 return async request=>{
  let protocol=1,echo=null;
  try {
   const config=env();
   if(worker)protocol=protocolOf(request);
   let user,identity,principal,body;
   if(worker){
    if(request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin))fail('origin_rejected');
    body=await input(request);
    if(eraseActions.has(body?.action))return reply(await eraseChannel({request,body,action:body.action,protocol,config,supabase,ledger}));
    if(!flagMode('BRAIN_MACHINE_ENABLED',config))fail('machine_disabled');
    principal=await authorizeWorker(request,{token:config.BRAIN_MACHINE_WORKER_TOKEN,owner:config.OWNER_USER_ID,inbox:config.INBOX_TOKEN,integration:config.INTEGRATION_TOKEN,
     supabase,observe:()=>observePrincipal(request,'legacy_brain_worker'),...workerAuth});
    if(protocol===1){
     // Protocol 1 has no tenant field: only a worker whose whole scope is the owner may use it.
     const owner=canonicalUuid(config.OWNER_USER_ID);
     if(!owner||principal.users.length!==1||principal.users[0]!==owner)fail('protocol_required');
     user=owner;
    }else{
     user=canonicalUuid(body?.user_id);
     if(!user)fail('invalid_request');
     if(!principal.users.includes(user))fail('scope_denied');
    }
    echo=user;
   } else {
    if(!flagMode('BRAIN_MACHINE_ENABLED',config))fail('machine_disabled');
    if(request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin))fail('origin_rejected');
    identity=await authenticate(request);user=identity.userId;
    if(!UUID.test(user||'')||!['session','integration_token'].includes(identity.source))fail('scope_denied');
   }
   if(!(await featureEnabled('BRAIN_MACHINE_ENABLED',user,config,featureDeps)))fail('machine_disabled');
   if(!worker)body=await input(request);
   const action=body?.action;
   if(!Object.hasOwn(fields,action)||eraseActions.has(action)||worker!==workerActions.has(action)||(protocol===1&&action==='usage_report'))fail('invalid_request');
   const claimExtras=['model','bound_micro_cny','bound_version'];
   const keys=worker?workerKeys(action,body,protocol):['action',...fields[action]];
   exact(body,keys,'invalid_request');
   for(const key of ['saved_id','job_id','event_id','request_id','receipt_id','authorization_id','execution_id','grant_id'])if(Object.hasOwn(body,key)&&!UUID.test(body[key]))fail('invalid_request');
   if(protocol===2&&attemptActions.has(action)&&(!Number.isSafeInteger(body.attempt)||body.attempt<1||body.attempt>999999999))fail('invalid_request');
   if(action.startsWith('shadow_')&&action!=='shadow_revoke'&&!(await featureEnabled('BRAIN_JEV_GRANTS_ENABLED',user,config,featureDeps)))fail('machine_disabled');
   if(['shadow_authorize','shadow_revoke'].includes(action)&&identity.source!=='session')fail('session_required');
   if(action==='shadow_authorize'){validatePins(body.pins);if(body.authorize_typesafe!==true)fail('invalid_request');}
   if(action==='feedback_replay'&&body.after_event_id!==null&&(typeof body.after_event_id!=='string'||!UUID.test(body.after_event_id)))fail('invalid_request');
   if(action==='feedback'&&identity.source!=='session')fail('session_required');
   if(action==='enqueue') {validatePins(body.pins);if(body.saved_id!==body.pins.saved_id||body.authorize_external_processing!==true||!(body.model==='auto'||BRAIN_MODELS.includes(body.model)))fail('invalid_request');}
   if(action==='feedback'&&(!Number.isSafeInteger(body.expected_revision)||body.expected_revision<0||!['useful','not_useful','needs_correction'].includes(body.value)))fail('invalid_request');
   if(action==='report'&&!(REPORT_CODES.includes(body.error_code)||(protocol===2&&body.error_code==='bound_exceeded'&&boundShape(body.bound_micro_cny,body.bound_version))))fail('invalid_request');
   const sb=await supabase();
   const rpc=async(action,input)=>{
    const {data,error}=await sb.rpc(['feedback_pending','feedback_replay'].includes(action)?'brain_machine_feedback_pending':action.startsWith('shadow_')?'brain_jev_access':'brain_machine_access',{p_user:user,p_action:action,p_input:input});
    if(error||!data||typeof data.ok!=='boolean')fail('machine_unavailable');
    if(!data.ok){
     const code=PASS_CODE.test(data.code||'')?data.code:'source_unavailable';
     throw Object.assign(new Error(code),{code,...(code==='SPEND_LIMIT'&&Number.isSafeInteger(data.limit_micro_cny)?{extra:{limit_micro_cny:data.limit_micro_cny}}:{})});
    }
    return data;
   };
   // A worker reports its configured model (and, protocol 2, its cost bound) on claim; older workers send none.
   if(action==='claim'&&Object.hasOwn(body,'model')){
    // Best effort: a lost report never blocks work; the next claim reports again.
    const report={model:body.model,...(Object.hasOwn(body,'bound_micro_cny')?{bound_micro_cny:body.bound_micro_cny,bound_version:body.bound_version}:{})};
    try{await sb.rpc('brain_machine_model',{p_user:user,p_action:'report',p_input:report});}catch{}
   }
   const {action:_,user_id:__,...rest}=body;
   const payload=Object.fromEntries(Object.entries(rest).filter(([key])=>!(action==='claim'&&claimExtras.includes(key))));
   // "auto": the model the cloud worker last reported, so a switched Brain does not hold the job.
   if(action==='enqueue'&&payload.model==='auto')payload.model=await currentBrainModel(sb,user,payload.authorization_id);
   if(action==='publish') {
    const usage=protocol===2?body.usage:undefined;
    if(analysisDigest(body.analysis,usage)!==body.digest)fail('digest_conflict');
    let source;
    try {source=await rpc('job',{job_id:body.job_id});}
    catch(error){if(error.code!=='BRAIN_SOURCE_OR_GRANT_HELD')throw error;}
    if(protocol===2&&source&&Number.isSafeInteger(source.attempt)&&source.attempt!==body.attempt)fail('ATTEMPT_MISMATCH');
    // After a hold only SQL's exact immutable replay path can return a receipt.
    if(source)validateAnalysis(body.analysis,source);
    if(protocol===2){validateUsage(usage,source?.bound_version??null);payload.usage_digest=usageDigest(usage);}
   }
   if(action==='usage_report'){validateUsage(body.usage,null);payload.usage_digest=usageDigest(body.usage);}
   const result=await rpc(action,payload);
   if(action==='publish'&&(!UUID.test(result.receipt_id||'')||result.job_id!==body.job_id||result.digest!==body.digest))fail('receipt_invalid');
   if(protocol===1&&['claim','job'].includes(action)){
    // Protocol 1 never learns about attempts or bounds.
    for(const k of ['attempt','bound_micro_cny','bound_version'])delete result[k];
    if(result.job&&typeof result.job==='object')for(const k of ['attempt','bound_micro_cny','bound_version'])delete result.job[k];
   }
   return reply(protocol===2?{...result,user_id:user}:result);
  } catch(error) {
   const candidate=error.code;
   const code=typeof candidate==='string'&&(PASS_CODE.test(candidate)||/^[a-z_]{1,64}$/.test(candidate))?candidate:'machine_unavailable';
   const status=['scope_denied','session_required','origin_rejected'].includes(code)?403:
    ['machine_disabled','worker_not_configured','machine_unavailable','receipt_invalid'].includes(code)?503:
    code==='BRAIN_NOT_FOUND'?404:code==='BRAIN_INVALID_INPUT'||code==='BRAIN_INVALID_ACTION'?400:code==='input_limit'?413:code==='json_required'?415:code==='request_cancelled'?408:
    code==='SPEND_LIMIT'?429:code==='SPEND_LIMIT_MISSING'?403:
    code.startsWith('BRAIN_')||code.startsWith('SPEND_')||['source_conflict','digest_conflict','source_unavailable','protocol_required','tombstone_invalid','ATTEMPT_MISMATCH','USAGE_INVALID','USAGE_CONFLICT','BOUND_SOURCE_MISMATCH','ABORTED_JOB_MISMATCH','SETTLE_FAILED'].includes(code)?409:400;
   // No provider, database or authentication error details reach the client.
   return reply({ok:false,code,...(error.extra||{}),...(protocol===2&&echo?{user_id:echo}:{})},status);
  }
 };
}
