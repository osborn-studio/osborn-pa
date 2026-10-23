import {createHash,createHmac} from 'node:crypto';
import {fail} from './state.js';
// Global tombstone chain (P3-d, Brain repo ops/deletion-ledger): the logical namespace PA's erase receipts use; must equal Brain's BRAIN_NAMESPACE (guarded by __tests__/ledger-namespace-contract.test.js).
export const TOMBSTONE_NAMESPACE='brain';
export const TOMBSTONE_GENESIS='0'.repeat(64);
const HEX64=/^[0-9a-f]{64}$/,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
// sha256_hex(utf8(join('\n',[seq,namespace,op_id,subject,prev_head_hash,log_head_hash,created_at]))), the ledger's contract.
export const tombstoneHash=e=>createHash('sha256').update([e.seq,e.namespace,e.op_id,e.subject,e.prev_head_hash,e.log_head_hash,e.created_at].join('\n'),'utf8').digest('hex');
// subject = HMAC(user): the single derivation shared by epoch calls and tombstones.
export const ledgerSubject=(key,user)=>createHmac('sha256',key).update(`pa-personal-v1:${user}`).digest('hex');
// Independent deletion boundary. This client never treats PA's own backup as a ledger.
export function deletionLedger(env, fetchImpl=fetch) {
 const url=env.BRAIN_READING_LEDGER_URL,token=env.BRAIN_READING_LEDGER_TOKEN,key=env.BRAIN_READING_LEDGER_INDEX_KEY;
 if(!url||!token||!key||key.length<32||env.BRAIN_READING_LEDGER_VERIFIED!=='on')fail('LEDGER_NOT_VERIFIED',503);
 const endpoint=new URL(url);
 if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)fail('LEDGER_NOT_VERIFIED',503);
 const namespace=env.BRAIN_READING_LEDGER_NAMESPACE;
 if((env.LH_LEDGER_NAMESPACE && namespace?.toLowerCase()===env.LH_LEDGER_NAMESPACE.toLowerCase()) || (env.LH_LEDGER_INDEX_KEY && key===env.LH_LEDGER_INDEX_KEY))fail('LEDGER_NAMESPACE_CONFLICT',503);
 if(typeof namespace!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(namespace))fail('LEDGER_NOT_VERIFIED',503);
 const days=Number(env.BRAIN_READING_BACKUP_WINDOW_DAYS),generation=Number(env.BRAIN_READING_RUNTIME_GENERATION);
 if(!Number.isSafeInteger(generation)||generation<1)fail('RESTORE_GATE_CLOSED',503);
 if(!Number.isSafeInteger(days)||days<1)fail('LEDGER_NOT_VERIFIED',503);
 // One bounded POST; any transport, size or parse failure is LEDGER_UNAVAILABLE.
 async function exchange(fields,maxBytes) {
  let response,data;
  try {
   response=await fetchImpl(endpoint,{method:'POST',redirect:'error',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({protocol:'brain-deletion-ledger/1',...fields,namespace_id:namespace,runtime_generation:generation}),signal:AbortSignal.timeout(5000),cache:'no-store'});
   const reader=response.body?.getReader();if(!reader)fail('LEDGER_UNAVAILABLE',503);const parts=[];let size=0;
   try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>maxBytes)fail('LEDGER_UNAVAILABLE',503);parts.push(Buffer.from(value));}data=JSON.parse(Buffer.concat(parts).toString('utf8'));}finally{reader.cancel().catch(()=>{});try{reader.releaseLock();}catch{}}
  }catch{fail('LEDGER_UNAVAILABLE',503);}
  return {response,data};
 }
 async function call(user,action,extra={}) {
  const subject=ledgerSubject(key,user);
  const {response,data}=await exchange({action,subject,...extra},4096);
  if(!response.ok||!data||typeof data!=='object'||Array.isArray(data)||data.protocol!=='brain-deletion-ledger/1'||data.subject!==subject||data.namespace_id!==namespace||!Number.isSafeInteger(data.epoch)||data.epoch<1||data.runtime_generation!==generation||data.durable!==true||!Number.isSafeInteger(data.retention_days)||data.retention_days<days||typeof data.receipt!=='string'||!data.receipt)fail('LEDGER_UNAVAILABLE',503);
  if(action==='advance'&&(data.epoch!==extra.epoch||data.operation_id!==extra.operation_id))fail('LEDGER_UNAVAILABLE',503);
  return data.epoch;
 }
 // ── global tombstone chain ──
 // A chain entry is only trusted after its shape and its own hash check out locally.
 function entry(e) {
  if(!e||typeof e!=='object'||Array.isArray(e)||!Number.isSafeInteger(e.seq)||e.seq<1||e.namespace!==TOMBSTONE_NAMESPACE||!UUID.test(e.op_id)||![e.subject,e.prev_head_hash,e.log_head_hash,e.hash].every(h=>typeof h==='string'&&HEX64.test(h))||typeof e.created_at!=='string'||!ISO.test(e.created_at)||typeof e.receipt!=='string'||!e.receipt||e.hash!==tombstoneHash(e))fail('LEDGER_UNAVAILABLE',503);
  return {seq:e.seq,namespace:e.namespace,op_id:e.op_id,subject:e.subject,prev_head_hash:e.prev_head_hash,log_head_hash:e.log_head_hash,hash:e.hash,created_at:e.created_at,receipt:e.receipt};
 }
 function envelope(response,data,conflict=false) {
  if(conflict&&response.status===409&&data?.error==='LEDGER_CONFLICT')fail('LEDGER_CONFLICT',409);
  if(!response.ok||!data||typeof data!=='object'||Array.isArray(data)||data.protocol!=='brain-deletion-ledger/1'||data.namespace_id!==namespace||data.runtime_generation!==generation||data.durable!==true)fail('LEDGER_UNAVAILABLE',503);
 }
 async function tombstoneAppend(user,opId,prevHeadHash,logHeadHash) {
  if(!UUID.test(opId)||!HEX64.test(prevHeadHash)||!HEX64.test(logHeadHash))fail('INVALID_INPUT',422);
  const subject=ledgerSubject(key,user);
  const {response,data}=await exchange({action:'tombstone_append',namespace:TOMBSTONE_NAMESPACE,op_id:opId,subject,expected_prev_head_hash:prevHeadHash,log_head_hash:logHeadHash},4096);
  envelope(response,data,true);
  const e=entry(data);
  if(typeof data.replayed!=='boolean'||e.subject!==subject||e.op_id!==opId||e.log_head_hash!==logHeadHash||(!data.replayed&&e.prev_head_hash!==prevHeadHash))fail('LEDGER_UNAVAILABLE',503);
  return {...e,replayed:data.replayed};
 }
 async function tombstoneHead() {
  const {response,data}=await exchange({action:'tombstone_head'},4096);
  envelope(response,data);
  if(!Number.isSafeInteger(data.max_seq)||data.max_seq<0||!HEX64.test(data.hash)||!HEX64.test(data.log_head_hash)||(data.max_seq===0&&data.hash!==TOMBSTONE_GENESIS))fail('LEDGER_UNAVAILABLE',503);
  return {max_seq:data.max_seq,hash:data.hash,log_head_hash:data.log_head_hash};
 }
 // Entries with seq > sinceSeq, ascending (the ledger pages at 200). Continuity and every hash are re-verified here.
 async function tombstoneChain(sinceSeq=0) {
  if(!Number.isSafeInteger(sinceSeq)||sinceSeq<0)fail('INVALID_INPUT',422);
  const {response,data}=await exchange({action:'tombstone_chain',since_seq:sinceSeq},262144);
  envelope(response,data);
  if(!Array.isArray(data.entries)||!Number.isSafeInteger(data.max_seq)||data.max_seq<0||typeof data.truncated!=='boolean')fail('LEDGER_UNAVAILABLE',503);
  const entries=data.entries.map(entry);
  entries.forEach((e,i)=>{if(e.seq!==sinceSeq+1+i||(i>0&&e.prev_head_hash!==entries[i-1].hash)||(i===0&&sinceSeq===0&&e.prev_head_hash!==TOMBSTONE_GENESIS))fail('LEDGER_UNAVAILABLE',503);});
  if(!data.truncated&&sinceSeq+entries.length!==Math.max(data.max_seq,sinceSeq))fail('LEDGER_UNAVAILABLE',503);
  return {entries,max_seq:data.max_seq,truncated:data.truncated};
 }
 // The receipt tuple: subject (our HMAC), op_id, log_head_hash and receipt must all match the chain entry at seq.
 // A ledger that cannot answer throws LEDGER_UNAVAILABLE (not a verdict); a clean answer is {ok:true}|{ok:false,code}.
 async function verifyTombstone({user,opId,seq,logHeadHash,receipt}) {
  if(!Number.isSafeInteger(seq)||seq<1)return {ok:false,code:'TOMBSTONE_NOT_FOUND'};
  const {entries}=await tombstoneChain(seq-1);
  const e=entries[0];
  if(!e||e.seq!==seq)return {ok:false,code:'TOMBSTONE_NOT_FOUND'};
  if(e.subject!==ledgerSubject(key,user))return {ok:false,code:'TOMBSTONE_SUBJECT_MISMATCH'};
  if(e.op_id!==opId)return {ok:false,code:'TOMBSTONE_OP_MISMATCH'};
  if(e.log_head_hash!==logHeadHash)return {ok:false,code:'TOMBSTONE_LOG_MISMATCH'};
  if(e.receipt!==receipt)return {ok:false,code:'TOMBSTONE_RECEIPT_MISMATCH'};
  return {ok:true};
 }
 return {generation,latest:user=>call(user,'latest'),advance:(user,epoch,operation_id)=>call(user,'advance',{epoch,expected_prev_epoch:epoch-1,operation_id}),
  appendTombstone:tombstoneAppend,tombstoneHead,tombstoneChain,verifyTombstone};
}
