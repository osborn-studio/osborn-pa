import { parseStrict } from '../bridge/json.js';
import { UUID, exact, fail, validatePins, validateAnalysis, analysisDigest, authorizeWorker } from './contract.js';
import { BRAIN_MODELS, currentBrainModel } from './model.js';
import { featureEnabled, flagMode } from '../auth/feature-flag.js';
const fields = {
 shadow_authorize:['grant_id','job_id','pins','authorize_typesafe'], shadow_revoke:['grant_id','job_id'], shadow_check:['grant_id','job_id'],
 source:['saved_id'], enqueue:['saved_id','pins','model','authorize_external_processing','authorization_id'],
 load:['saved_id'], revoke:['job_id'], feedback:['job_id','event_id','expected_revision','value'],
 start:['job_id','execution_id'], report:['job_id','error_code'], claim:['request_id'], job:['job_id'], publish:['job_id','analysis','digest'],
 feedback_replay:['after_event_id'], feedback_pending:[], feedback_outbox:['job_id'], feedback_ack:['job_id','event_id','receipt_id'],
};
const workerActions=new Set(['shadow_check','start','claim','job','publish','report','feedback_replay','feedback_pending','feedback_outbox','feedback_ack']);
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}});
async function input(request) {
 if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')fail('json_required');
 const reader=request.body?.getReader();if(!reader)fail('invalid_request');
 const chunks=[];let size=0;const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
 let abort;const stopped=new Promise((_,reject)=>{abort=()=>reject(Object.assign(new Error('request_cancelled'),{code:'request_cancelled'}));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
 try {for(;;){const {done,value}=await Promise.race([reader.read(),stopped]);if(done)break;size+=value.length;if(size>1100000)fail('input_limit');chunks.push(Buffer.from(value));}return parseStrict(Buffer.concat(chunks));}
 finally {signal.removeEventListener('abort',abort);reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createHandler({worker=false,env,authenticate,supabase}) {
 return async request=>{
  try {
   const config=env();if(!flagMode('BRAIN_MACHINE_ENABLED',config))fail('machine_disabled');
   if(request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.get('origin')&&request.headers.get('origin')!==new URL(request.url).origin))fail('origin_rejected');
   let owner,identity;
   if(worker) owner=authorizeWorker(request,{token:config.BRAIN_MACHINE_WORKER_TOKEN,owner:config.OWNER_USER_ID,inbox:config.INBOX_TOKEN,integration:config.INTEGRATION_TOKEN});
   else {identity=await authenticate(request);owner=identity.userId;if(!UUID.test(owner||'')||owner!==config.OWNER_USER_ID||!['session','integration_token'].includes(identity.source))fail('scope_denied');}
   if(!(await featureEnabled('BRAIN_MACHINE_ENABLED',owner,config)))fail('machine_disabled');
   const body=await input(request),action=body?.action;
   if(!Object.hasOwn(fields,action)||worker!==workerActions.has(action))fail('invalid_request');
   // A worker reports its configured model on claim (item 10); older workers send none.
   const claimModel=action==='claim'&&Object.hasOwn(body,'model');
   if(claimModel&&!BRAIN_MODELS.includes(body.model))fail('invalid_request');
   const {model:reportedModel,...claimBody}=claimModel?body:{model:undefined};
   exact(claimModel?claimBody:body,['action',...fields[action]],'invalid_request');
   for(const key of ['saved_id','job_id','event_id','request_id','receipt_id','authorization_id','execution_id','grant_id'])if(Object.hasOwn(body,key)&&!UUID.test(body[key]))fail('invalid_request');
   if(action.startsWith('shadow_')&&action!=='shadow_revoke'&&!(await featureEnabled('BRAIN_JEV_GRANTS_ENABLED',owner,config)))fail('machine_disabled');
   if(['shadow_authorize','shadow_revoke'].includes(action)&&identity.source!=='session')fail('session_required');
   if(action==='shadow_authorize'){validatePins(body.pins);if(body.authorize_typesafe!==true)fail('invalid_request');}
   if(action==='feedback_replay'&&body.after_event_id!==null&&(typeof body.after_event_id!=='string'||!UUID.test(body.after_event_id)))fail('invalid_request');
   if(action==='feedback'&&identity.source!=='session')fail('session_required');
   if(action==='enqueue') {validatePins(body.pins);if(body.saved_id!==body.pins.saved_id||body.authorize_external_processing!==true||!(body.model==='auto'||BRAIN_MODELS.includes(body.model)))fail('invalid_request');}
   if(action==='feedback'&&(!Number.isSafeInteger(body.expected_revision)||body.expected_revision<0||!['useful','not_useful','needs_correction'].includes(body.value)))fail('invalid_request');
   if(action==='report'&&!['invalid_source','provider_auth','quota','outcome_unknown','validation','dependency_unavailable'].includes(body.error_code))fail('invalid_request');
   const sb=supabase();
   const rpc=async(action,input)=>{
    const {data,error}=await sb.rpc(['feedback_pending','feedback_replay'].includes(action)?'brain_machine_feedback_pending':action.startsWith('shadow_')?'brain_jev_access':'brain_machine_access',{p_user:owner,p_action:action,p_input:input});
    if(error||!data||typeof data.ok!=='boolean')fail('machine_unavailable');
    if(!data.ok)fail(/^BRAIN_[A-Z_]+$/.test(data.code||'')?data.code:'source_unavailable');
    return data;
   };
   if(claimModel){
    // Best effort: a lost report never blocks work; the next claim reports again.
    try{await sb.rpc('brain_machine_model',{p_user:owner,p_action:'report',p_input:{model:reportedModel}});}catch{}
   }
   const {action:_,...payload}=claimModel?claimBody:body;
   // "auto": the model the cloud worker last reported, so a switched Brain does not hold the job.
   if(action==='enqueue'&&payload.model==='auto')payload.model=await currentBrainModel(sb,owner,payload.authorization_id);
   if(action==='publish') {
    if(analysisDigest(body.analysis)!==body.digest)fail('digest_conflict');
    let source;
    try {source=await rpc('job',{job_id:body.job_id});}
    catch(error){if(error.code!=='BRAIN_SOURCE_OR_GRANT_HELD')throw error;}
    // After a hold only SQL's exact immutable replay path can return a receipt.
    if(source)validateAnalysis(body.analysis,source);
   }
   const result=await rpc(action,payload);
   if(action==='publish'&&(!UUID.test(result.receipt_id||'')||result.job_id!==body.job_id||result.digest!==body.digest))fail('receipt_invalid');
   return reply(result);
  } catch(error) {
   const candidate=error.code;
   const code=typeof candidate==='string'&&/^(?:BRAIN_[A-Z_]+|[a-z_]{1,64})$/.test(candidate)?candidate:'machine_unavailable';
   const status=['scope_denied','session_required','origin_rejected'].includes(code)?403:
    ['machine_disabled','worker_not_configured','machine_unavailable','receipt_invalid'].includes(code)?503:
    code==='BRAIN_NOT_FOUND'?404:code==='BRAIN_INVALID_INPUT'||code==='BRAIN_INVALID_ACTION'?400:code==='input_limit'?413:code==='json_required'?415:code==='request_cancelled'?408:
    code.startsWith('BRAIN_')||['source_conflict','digest_conflict','source_unavailable'].includes(code)?409:400;
   // No provider, database or authentication error details reach the client.
   return reply({ok:false,code},status);
  }
 };
}
