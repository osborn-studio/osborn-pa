import {createHmac} from 'node:crypto';
import {fail} from './state.js';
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
 async function call(user,action,extra={}) {
  const subject=createHmac('sha256',key).update(`pa-personal-v1:${user}`).digest('hex');
  let response,data;
  try {
   response=await fetchImpl(endpoint,{method:'POST',redirect:'error',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({protocol:'brain-deletion-ledger/1',action,subject,namespace_id:namespace,runtime_generation:generation,...extra}),signal:AbortSignal.timeout(5000),cache:'no-store'});
   const reader=response.body?.getReader();if(!reader)fail('LEDGER_UNAVAILABLE',503);const parts=[];let size=0;
   try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096)fail('LEDGER_UNAVAILABLE',503);parts.push(Buffer.from(value));}data=JSON.parse(Buffer.concat(parts).toString('utf8'));}finally{reader.cancel().catch(()=>{});try{reader.releaseLock();}catch{}}
  }catch{fail('LEDGER_UNAVAILABLE',503);}
  if(!response.ok||!data||typeof data!=='object'||Array.isArray(data)||data.protocol!=='brain-deletion-ledger/1'||data.subject!==subject||data.namespace_id!==namespace||!Number.isSafeInteger(data.epoch)||data.epoch<1||data.runtime_generation!==generation||data.durable!==true||!Number.isSafeInteger(data.retention_days)||data.retention_days<days||typeof data.receipt!=='string'||!data.receipt)fail('LEDGER_UNAVAILABLE',503);
  if(action==='advance'&&(data.epoch!==extra.epoch||data.operation_id!==extra.operation_id))fail('LEDGER_UNAVAILABLE',503);
  return data.epoch;
 }
 return {generation,latest:user=>call(user,'latest'),advance:(user,epoch,operation_id)=>call(user,'advance',{epoch,expected_prev_epoch:epoch-1,operation_id})};
}
