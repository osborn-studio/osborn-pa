import {createHash,timingSafeEqual} from 'node:crypto';
import {canonicalize} from '../bridge/json.js';
import {isTokenShape,lookupBrainWorkerPrincipal,brainWorkerPrincipalsRegistered} from '../auth/api-token.js';
// `recipe` (what an analysis is) and the transport version (how a worker talks to PA) are different
// things: the recipe stays 'pa-brain-machine/1' in the database check and in every result.
export const RECIPE='pa-brain-machine/1';
export const TRANSPORT_VERSIONS=Object.freeze([1,2]);
export const DIMENSIONS=['relevance','verifiability','novelty','freshness','explanatory_depth','actionability','corroboration','attention_return'];
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH=/^[0-9a-f]{64}$/;
export function fail(code){const e=new Error(code);e.code=code;throw e;}
const need=(condition,code='invalid_analysis')=>{if(!condition)fail(code);};
export const hash=value=>createHash('sha256').update(value).digest('hex');
// Protocol 1: sha256(canonical(analysis)). Protocol 2 (usage supplied): sha256(canonical({analysis, usage})),
// so a replay that only changes the usage no longer matches the stored digest.
export const analysisDigest=(value,usage)=>hash(canonicalize(usage===undefined?value:{analysis:value,usage}));
// The usage on its own, for the append-only usage table and every path that compares usage.
export const usageDigest=usage=>hash(canonicalize(usage));
const COUNT=/^[0-9]{1,15}$/;
const count=value=>Number.isSafeInteger(value)&&value>=0&&COUNT.test(String(value));
/** Protocol 2 usage: {calls:[{input_tokens,output_tokens,cost_micro_cny}], total_micro_cny, basis_version}; the calls sum to the total. */
export function validateUsage(usage,basisVersion){
 exact(usage,['calls','total_micro_cny','basis_version'],'USAGE_INVALID');
 const bad=()=>fail('USAGE_INVALID');
 if(typeof usage.basis_version!=='string'||usage.basis_version.length<1||usage.basis_version.length>64||(basisVersion!=null&&usage.basis_version!==basisVersion))bad();
 if(!count(usage.total_micro_cny)||!Array.isArray(usage.calls)||usage.calls.length>64)bad();
 let sum=0;
 for(const call of usage.calls){exact(call,['input_tokens','output_tokens','cost_micro_cny'],'USAGE_INVALID');if(!count(call.input_tokens)||!count(call.output_tokens)||!count(call.cost_micro_cny))bad();sum+=call.cost_micro_cny;}
 if(sum!==usage.total_micro_cny)bad();
 return usage;
}
const text=(value,max)=>typeof value==='string'&&value.isWellFormed()&&!value.includes('\0')&&value.trim().length>0&&value.length<=max;
export function exact(value,keys,code='invalid_analysis'){
 need(value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('|')===[...keys].sort().join('|'),code);
}
export function validatePins(pins){
 exact(pins,['saved_id','item_id','revision_id','body_hash','capture_epoch','workspace_id'],'invalid_source');
 need(['saved_id','item_id','revision_id'].every(k=>UUID.test(pins[k]))&&HASH.test(pins.body_hash)&&Number.isSafeInteger(pins.capture_epoch)&&pins.capture_epoch>=0&&(pins.workspace_id===null||UUID.test(pins.workspace_id)),'invalid_source');
 return pins;
}
function quoteSpan(value,body){
 need(text(value.quote,16384)&&Number.isSafeInteger(value.byte_start)&&Number.isSafeInteger(value.byte_end)&&value.byte_start>=0&&value.byte_end>value.byte_start&&value.byte_end<=body.length);
 need(body.subarray(value.byte_start,value.byte_end).equals(Buffer.from(value.quote,'utf8')),'citation_invalid');
}
export function validateAnalysis(result,source){
 validatePins(source.pins);
 need(typeof source.body==='string'&&Buffer.byteLength(source.body)<=262144&&hash(source.body)===source.pins.body_hash,'source_conflict');
 exact(result,['protocol','job_id','pins','provider','model','producer_commit','generated_at','review_status','semantic_support','source_completeness','cost_usd','cost_basis','receipt_hashes','summary','topics','next_actions','conclusion','dimensions','claims']);
 need(Buffer.byteLength(canonicalize(result))<=1048576,'input_limit');
 need(result.protocol===RECIPE&&source.recipe===RECIPE&&UUID.test(result.job_id)&&result.job_id===source.job_id);
 validatePins(result.pins);need(canonicalize(result.pins)===canonicalize(source.pins),'source_conflict');
 need(result.provider==='deepseek-api'&&['deepseek-flash','deepseek-v4-pro'].includes(result.model)&&result.model===source.model&&/^[0-9a-f]{40}$/.test(result.producer_commit));
 need(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(result.generated_at)&&Number.isFinite(Date.parse(result.generated_at))&&Date.parse(result.generated_at)<=Date.now()+300000&&new Date(result.generated_at).toISOString()===result.generated_at.replace(/Z$/,result.generated_at.includes('.')?'Z':'.000Z'));
 need(result.review_status==='unreviewed'&&result.semantic_support==='unchecked'&&['unknown','partial'].includes(result.source_completeness)&&result.cost_usd===null&&result.cost_basis==='unknown');
 exact(result.receipt_hashes,['score','curate']);need(HASH.test(result.receipt_hashes.score)&&HASH.test(result.receipt_hashes.curate));
 need(text(result.summary,16384)&&Array.isArray(result.topics)&&result.topics.length<=32&&result.topics.every(x=>text(x,128))&&Array.isArray(result.next_actions)&&result.next_actions.length<=32&&result.next_actions.every(x=>text(x,2048)));
 need(['read','defer','investigate','unknown'].includes(result.conclusion));
 need(Array.isArray(result.dimensions)&&result.dimensions.length===8);
 const body=Buffer.from(source.body,'utf8');
 for(const [index,d] of result.dimensions.entries()){
  exact(d,['id','value','reason','evidence']);need(d.id===DIMENSIONS[index]&&[0,1,2,3,null].includes(d.value)&&text(d.reason,4096));
  if(d.evidence?.kind==='source'){
   exact(d.evidence,['kind','quote','byte_start','byte_end']);quoteSpan(d.evidence,body);
  }else{
   exact(d.evidence,['kind','basis']);need(d.evidence.kind==='metadata'&&text(d.evidence.basis,8192));
  }
 }
 need(Array.isArray(result.claims)&&result.claims.length<=128);
 for(const claim of result.claims){
  exact(claim,['text','quote','byte_start','byte_end','epistemic_type']);need(text(claim.text,4096)&&['source_claim','interpretation','implication'].includes(claim.epistemic_type));quoteSpan(claim,body);
 }
 return result;
}
const BEARER=/^Bearer ([A-Za-z0-9._-]{32,256})$/;
const bearerOf=request=>BEARER.exec(request.headers.get('authorization')||'')?.[1]||null;
const sameSecret=(a,b)=>timingSafeEqual(Buffer.from(hash(a),'hex'),Buffer.from(hash(b),'hex'));
// Once any brain_worker principal has ever been registered the environment token never works again.
// Only that "closed forever" answer is cached; "still open" is asked of the database every time.
let legacyClosed=false;
export const __resetWorkerAuthForTests=()=>{legacyClosed=false;};
/**
 * A worker request's principal: `{principalId, users, legacy}` where `users` is its tenant scope.
 * A registered `brain_worker` service principal (any number of tenants) is the normal credential. The
 * environment token is only the migration-period owner credential: it is accepted while no brain_worker
 * principal was ever registered (revoked ones count), checked live on every use. A revoked principal, a
 * failed lookup or a failed registration check is scope_denied, never a fall back.
 * deps: token/owner/inbox/integration (env values), supabase (service client factory),
 * resolvePrincipal / registered / observe (injectable).
 */
export async function authorizeWorker(request,{token,owner,inbox,integration,supabase,resolvePrincipal,registered,observe}={}){
 const bearer=bearerOf(request);
 need(bearer,'scope_denied');
 if(isTokenShape(bearer)){
  const resolve=resolvePrincipal??(await import('../auth/resolve-user.js')).resolveWorkerPrincipal;
  const found=await resolve(request,{getServiceSupabaseImpl:supabase});
  if(found?.ok===true)return {principalId:found.principalId,users:found.users,legacy:false};
  need(found?.code==='NOT_FOUND','scope_denied');
 }
 need(typeof token==='string'&&token!=='','scope_denied');
 need(/^[A-Za-z0-9._-]{32,256}$/.test(token)&&UUID.test(owner||'')&&token!==inbox&&token!==integration,'worker_not_configured');
 need(sameSecret(bearer,token),'scope_denied');
 need(!legacyClosed,'scope_denied');
 let any;
 try{any=await (registered??(async()=>(await brainWorkerPrincipalsRegistered(await supabase())).registered))();}catch{any=undefined;}
 if(any===true)legacyClosed=true;
 need(any===false,'scope_denied');
 try{observe?.();}catch{}
 return {principalId:null,users:[owner.toLowerCase()],legacy:true};
}
/**
 * The erase channel's principal: found by token hash directly, revoked principals allowed (the last
 * tenant's deletion revokes the principal that must still deliver its receipt). Not a general credential:
 * no flag, grant or tenant scope is consulted here.
 */
export async function authorizeEraseChannel(request,{supabase,lookup}={}){
 const bearer=bearerOf(request);
 need(bearer&&isTokenShape(bearer),'scope_denied');
 let found;
 try{found=await (lookup??(async()=>lookupBrainWorkerPrincipal(await supabase(),bearer)))();}catch{found=null;}
 need(found?.ok===true,'scope_denied');
 return {principalId:found.id};
}
