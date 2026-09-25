import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createService} from '../app/api/lib/brain-reading/service.js';
import {initial} from '../app/api/lib/brain-reading/state.js';
const user=randomUUID();
const unavailable=()=>Object.assign(new Error('READING_UNAVAILABLE'),{code:'READING_UNAVAILABLE',status:503});
const canonical=v=>v&&typeof v==='object'?(Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))):v;
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
// In-memory stand-in for brain_reading_access. It keeps the SQL guarantees the
// service relies on: one account row lock, the event_id lookup happens before
// the write_revision compare, and replay never re-applies.
function fakeDb(){
 const account={write_revision:0,state:initial()},events=new Map(),calls=[];
 let lock=Promise.resolve();
 function handle(action,input){
  calls.push(action);
  if(action==='restore')return {ok:true};
  if(action==='state')return {ok:true,state:structuredClone(account.state),write_revision:account.write_revision,runtime_generation:1,generation:1,artifact:'a',policy_enabled:true};
  if(action==='event'){const ev=events.get(input.event_id.toLowerCase());return {ok:true,record:ev?.record??null,input:ev?.input};}
  if(action==='apply'){
   const id=input.event_id.toLowerCase(),ev=events.get(id);
   if(ev)return same(ev.input,input.input)?{ok:true,record:ev.record,replayed:true}:{ok:false,code:'EVENT_CONFLICT'};
   if(account.write_revision!==input.write_revision)return {ok:false,code:'REVISION_CONFLICT'};
   events.set(id,{input:structuredClone(input.input),record:structuredClone(input.record)});
   account.state=structuredClone(input.state);account.write_revision++;
   return {ok:true,record:input.record,replayed:false};
  }
  throw new Error(`unexpected ${action}`);
 }
 const db={account,events,calls,
  // Serialized like the FOR UPDATE row lock; each service await point still interleaves.
  rpc:(u,action,input)=>{if(u!==user)throw new Error('wrong user');const run=lock.then(()=>handle(action,input));lock=run.catch(()=>{});return run;}};
 return db;
}
const ledger={generation:1,latest:async()=>1,advance:async()=>1};
const service=rpc=>createService({rpc,ledger,now:()=>'2026-09-25T00:00:00.000Z'});
const topic=(target='ai-engineering',value='more',expected_revision=0)=>({event_id:randomUUID(),epoch:1,runtime_generation:1,type:'topic_set',target,value,expected_revision,plan_id:null});

it('a retry with the same event_id after an unknown-result apply replays the committed record without applying twice',async()=>{
 const db=fakeDb();let failOnce=true;
 const s=service(async(u,action,input)=>{const r=await db.rpc(u,action,input);if(action==='apply'&&failOnce){failOnce=false;throw unavailable();}return r;});
 const e=topic();
 await expect(s.event(user,e)).rejects.toMatchObject({code:'READING_UNAVAILABLE',status:503});
 expect(db.account.state.profile.revision).toBe(1); // committed although the client never heard
 const retry=await s.event(user,e);
 expect(retry).toMatchObject({ok:true,replayed:true});
 expect(retry.record.event.event_id).toBe(e.event_id);
 expect(db.calls.filter(a=>a==='apply')).toHaveLength(1);
 expect(db.account.state.profile.revision).toBe(1);
 expect(db.account.state.profile.topics).toEqual([{topic_id:'ai-engineering',value:'more'}]);
});
it('a retry that reuses the event_id with a different payload is refused and changes nothing',async()=>{
 const db=fakeDb();const s=service(db.rpc);const e=topic();
 await s.event(user,e);
 await expect(s.event(user,{...e,value:'less'})).rejects.toMatchObject({code:'EVENT_CONFLICT'});
 expect(db.calls.filter(a=>a==='apply')).toHaveLength(1);
 expect(db.account.state.profile.topics).toEqual([{topic_id:'ai-engineering',value:'more'}]);
});
it('stored input returned with different jsonb key order still counts as the same event',async()=>{
 const db=fakeDb();
 const s=service(async(u,action,input)=>{const r=await db.rpc(u,action,input);
  if(action==='event'&&r.input)r.input=Object.fromEntries(Object.entries(r.input).reverse());return r;});
 const q={text:'q',keywords:['k'],topic_ids:[],expires_at:'2027-01-01T00:00:00.000Z',deadline:null,time_sensitive:false};
 const e={...topic(randomUUID(),q)};e.type='question_set';
 await s.event(user,e);
 const retry=await s.event(user,e);
 expect(retry.replayed).toBe(true);
 expect(db.calls.filter(a=>a==='apply')).toHaveLength(1);
});
it('two concurrent submissions of one event_id both succeed and the state advances once',async()=>{
 const db=fakeDb();const s=service(db.rpc);const e=topic();
 const [a,b]=await Promise.all([s.event(user,e),s.event(user,e)]);
 expect([a.replayed,b.replayed].sort()).toEqual([false,true]);
 expect(a.record).toEqual(b.record);
 expect(db.events.size).toBe(1);
 expect(db.account.state.profile.revision).toBe(1);
 expect(db.account.write_revision).toBe(1);
});
it('a retry whose first attempt never committed does not apply silently once the revision moved on',async()=>{
 const db=fakeDb();let dropApply=true;
 const s=service(async(u,action,input)=>{if(action==='apply'&&dropApply){dropApply=false;throw unavailable();}return db.rpc(u,action,input);});
 const a=topic('ai-engineering','more',0);
 await expect(s.event(user,a)).rejects.toMatchObject({code:'READING_UNAVAILABLE'});
 expect(db.events.size).toBe(0);
 await s.event(user,topic('knowledge-systems','less',0));
 await expect(s.event(user,a)).rejects.toMatchObject({code:'REVISION_CONFLICT'});
 expect(db.account.state.profile.topics).toEqual([{topic_id:'knowledge-systems',value:'less'}]);
 expect(db.events.size).toBe(1);
});
it('two concurrent different events at the same revision let exactly one through',async()=>{
 const db=fakeDb();const s=service(db.rpc);
 const results=await Promise.allSettled([s.event(user,topic('ai-engineering','more',0)),s.event(user,topic('investment-research','neutral',0))]);
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 expect(results.find(r=>r.status==='rejected').reason).toMatchObject({code:'REVISION_CONFLICT'});
 expect(db.account.state.profile.revision).toBe(1);
});
it('runtime and epoch fences reject before any state is read or written',async()=>{
 const db=fakeDb();const s=service(db.rpc);
 await expect(s.event(user,{...topic(),runtime_generation:2})).rejects.toMatchObject({code:'RUNTIME_STALE'});
 expect(db.calls).toEqual([]);
 await expect(s.event(user,{...topic(),epoch:2})).rejects.toMatchObject({code:'EPOCH_STALE'});
 expect(db.calls).toEqual(['restore']);
 expect(db.events.size).toBe(0);
});
