import {createHash,timingSafeEqual} from 'node:crypto';
import {canonicalize} from '../bridge/json.js';
export const PROTOCOL='pa-brain-machine/1';
export const DIMENSIONS=['relevance','verifiability','novelty','freshness','explanatory_depth','actionability','corroboration','attention_return'];
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH=/^[0-9a-f]{64}$/;
export function fail(code){const e=new Error(code);e.code=code;throw e;}
const need=(condition,code='invalid_analysis')=>{if(!condition)fail(code);};
export const hash=value=>createHash('sha256').update(value).digest('hex');
export const analysisDigest=value=>hash(canonicalize(value));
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
 need(result.protocol===PROTOCOL&&source.recipe===PROTOCOL&&UUID.test(result.job_id)&&result.job_id===source.job_id);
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
export function authorizeWorker(request,{token,owner,inbox,integration}){
 need(typeof token==='string'&&/^[A-Za-z0-9._-]{32,256}$/.test(token)&&UUID.test(owner||'')&&token!==inbox&&token!==integration,'worker_not_configured');
 const match=/^Bearer ([A-Za-z0-9._-]{32,256})$/.exec(request.headers.get('authorization')||'');
 need(match&&timingSafeEqual(Buffer.from(hash(match[1]),'hex'),Buffer.from(hash(token),'hex')),'scope_denied');
 return owner;
}
