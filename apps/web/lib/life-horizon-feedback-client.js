// Session-bound, in-memory retry receipts. No durable/background delivery claim.
export function createFeedbackClient(fetchImpl=fetch) {
 let context=null;
 const pending=new Map(),inFlight=new Map();
 async function request(body) {
  const requestContext=context;
  const response=await fetchImpl('/api/life-horizon/v2',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...(context?{'X-LH-Owner':context.ownerScope}:{})},body:JSON.stringify({schemaVersion:2,...body})});
  const data=await response.json();
  if(body.action!=='state' && requestContext!==context) throw Object.assign(new Error('owner_changed'),{status:403});
  if(!response.ok) throw Object.assign(new Error(data.error||'feedback_unavailable'),{status:response.status});
  return data;
 }
 const client={
  async state() { const next=await request({action:'state'});if(!next.available) throw Error('feedback_unavailable');if(context?.ownerScope!==next.ownerScope||context?.epoch!==next.epoch){pending.clear();inFlight.clear();}context=next;return next; },
  async generate(input) { if(!context) throw Error('feedback_unavailable');return request({action:'generate',epoch:context.epoch,...input}); },
  async read(target) { if(!context) throw Error('feedback_unavailable');return request({action:'read',epoch:context.epoch,target}); },
  async submit(target,value) {
   if(!context) throw Error('feedback_unavailable');
   const key=JSON.stringify(target), existing=pending.get(key);
   if(existing && (existing.choice||existing.verdict)!==value) throw Error('retry_pending_action_first');
   if(!existing) {
    const prior=await this.read(target);
    pending.set(key,{action:'feedback',epoch:context.epoch,eventId:crypto.randomUUID(),target,expectedRevision:prior.targetRevision,[target.kind==='daily'?'choice':'verdict']:value});
   }
   try {
    const receipt=await request(pending.get(key));
    if(receipt.status!=='persisted') throw Error('feedback_unavailable');
    pending.delete(key);return receipt;
   } catch(error) {if([400,403,409,410].includes(error.status))pending.delete(key);throw error;}
  },
  async clear() {
   if(!context) throw Error('feedback_unavailable');
   const key='clear';
   if(!pending.has(key))pending.set(key,{action:'clear',epoch:context.epoch,eventId:crypto.randomUUID()});
   const r=await request(pending.get(key));pending.clear();inFlight.clear();context=null;return r;
  },
  reset() {context=null;pending.clear();inFlight.clear();}
 };
 const perform=client.submit.bind(client);
 client.submit=(target,value)=>{
  const key=JSON.stringify(target),running=inFlight.get(key);
  if(running)return running.value===value?running.promise:Promise.reject(Error('retry_pending_action_first'));
  const promise=perform(target,value);inFlight.set(key,{value,promise});
  promise.finally(()=>{if(inFlight.get(key)?.promise===promise)inFlight.delete(key);}).catch(()=>{});
  return promise;
 };
 return client;
}
