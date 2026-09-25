import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createService} from '../app/api/lib/brain-reading/service.js';
import {initial} from '../app/api/lib/brain-reading/state.js';
const user=randomUUID();
const unavailable=()=>Object.assign(new Error('LEDGER_UNAVAILABLE'),{code:'LEDGER_UNAVAILABLE',status:503});
// Mirrors ops/deletion-ledger/functions.sql as seen through PA's ledger client:
// latest = highest tombstone epoch or 1; advance is idempotent per operation_id,
// CAS on the previous epoch, and gated by runtime generation. Faults model the
// two unknown-result shapes: persisted-then-lost and failed-before-persist.
function fakeLedger({generation=1}={}){
 const tombstones=[],calls=[];
 const ledger={generation,dbGeneration:generation,loseReplyAfterPersist:false,failBeforePersist:false,
  current:()=>tombstones.reduce((m,t)=>Math.max(m,t.epoch),1),
  async latest(){calls.push('latest');if(ledger.generation!==ledger.dbGeneration)throw unavailable();return ledger.current();},
  async advance(u,epoch,operation_id){
   calls.push('advance');
   if(ledger.generation!==ledger.dbGeneration)throw unavailable();
   if(ledger.failBeforePersist){ledger.failBeforePersist=false;throw unavailable();}
   const prior=tombstones.find(t=>t.operation_id===operation_id);
   if(prior){if(prior.epoch!==epoch)throw unavailable();}
   else{if(epoch!==ledger.current()+1)throw unavailable();tombstones.push({epoch,operation_id});}
   if(ledger.loseReplyAfterPersist){ledger.loseReplyAfterPersist=false;throw unavailable();}
   return epoch;
  },
  // Operator restore of an older ledger backup: tombstones after `epoch` vanish, namespace stays.
  restoreBackupAt(epoch){for(let i=tombstones.length-1;i>=0;i--)if(tombstones[i].epoch>epoch)tombstones.splice(i,1);},
  calls,tombstones};
 return ledger;
}
// Mirrors the restore / clear_begin / clear_finish / state / event / apply branches of
// brain_reading_access (supabase/migrations/20260924040000_brain_reading_loop.sql).
function fakeAccount(){
 const a={epoch:1,runtime_generation:1,write_revision:0,clearing:null,state:initial()},events=new Map(),calls=[];
 const empty=e=>{const s=initial();s.profile.epoch=e;return s;};
 const rpc=async(u,action,input)=>{
  calls.push(action);const e=input.epoch;
  if(action==='restore'){
   if(e<a.epoch)return {ok:false,code:'LEDGER_BEHIND'};
   if(input.runtime_generation<a.runtime_generation)return {ok:false,code:'RUNTIME_STALE'};
   if(input.runtime_generation>a.runtime_generation){a.runtime_generation=input.runtime_generation;a.write_revision++;}
   if(e>a.epoch){events.clear();a.epoch=e;a.write_revision++;a.clearing=null;a.state=empty(e);}
   return {ok:true};
  }
  if(input.runtime_generation!==a.runtime_generation)return {ok:false,code:'RUNTIME_STALE'};
  if(action==='clear_begin'){
   if(e!==a.epoch)return {ok:false,code:'EPOCH_STALE'};
   if(a.clearing!==null&&a.clearing!==input.event_id)return {ok:false,code:'CLEARING'};
   if(a.clearing===null&&input.expected_revision!==a.state.profile.revision)return {ok:false,code:'REVISION_CONFLICT'};
   a.clearing=input.event_id;return {ok:true,epoch:a.epoch+1};
  }
  if(action==='clear_finish'){
   if(a.epoch===e&&a.clearing===null)return {ok:true,epoch:e};
   if(e!==a.epoch+1||a.clearing!==input.event_id)return {ok:false,code:'CLEAR_CONFLICT'};
   events.clear();a.epoch=e;a.write_revision++;a.clearing=null;a.state=empty(e);return {ok:true,epoch:e};
  }
  if(a.clearing!==null&&action==='state')return {ok:true,runtime_generation:a.runtime_generation,clearing:{event_id:a.clearing,epoch:a.epoch,expected_revision:a.state.profile.revision}};
  if(a.clearing!==null)return {ok:false,code:'CLEARING'};
  if(e!==a.epoch)return {ok:false,code:'EPOCH_STALE'};
  if(action==='state')return {ok:true,state:structuredClone(a.state),write_revision:a.write_revision,runtime_generation:a.runtime_generation,generation:1,artifact:'a',policy_enabled:true};
  if(action==='event'){const ev=events.get(input.event_id);return {ok:true,record:ev?.record??null,input:ev?.input};}
  if(action==='apply'){
   if(events.has(input.event_id))return {ok:true,record:events.get(input.event_id).record,replayed:true};
   if(a.write_revision!==input.write_revision)return {ok:false,code:'REVISION_CONFLICT'};
   events.set(input.event_id,{input:input.input,record:input.record});a.state=structuredClone(input.state);a.write_revision++;
   return {ok:true,record:input.record,replayed:false};
  }
  throw new Error(`unexpected ${action}`);
 };
 return {a,events,calls,rpc,
  // Operator restore of an older PA backup: account and events roll back, the ledger does not.
  restoreBackup(snapshot){a.epoch=snapshot.a.epoch;a.runtime_generation=snapshot.a.runtime_generation;a.write_revision=snapshot.a.write_revision;a.clearing=snapshot.a.clearing;a.state=structuredClone(snapshot.a.state);events.clear();for(const [k,v] of snapshot.events)events.set(k,v);},
  snapshot(){return {a:structuredClone(a),events:new Map([...events].map(([k,v])=>[k,structuredClone(v)]))};}};
}
const topic=(value='more')=>({event_id:randomUUID(),epoch:1,runtime_generation:1,type:'topic_set',target:'ai-engineering',value,expected_revision:0,plan_id:null});
const clearInput=(epoch,expected_revision,event_id=randomUUID())=>({epoch,runtime_generation:1,event_id,expected_revision});
async function seeded(){
 const ledger=fakeLedger(),db=fakeAccount(),s=createService({rpc:db.rpc,ledger,now:()=>'2026-09-25T00:00:00.000Z'});
 await s.event(user,topic());
 expect(db.a.state.profile.topics).toHaveLength(1);
 return {ledger,db,s};
}

it('a clear whose ledger advance persisted but whose reply was lost is completed by the next sync, never rolled back',async()=>{
 const {ledger,db,s}=await seeded();
 ledger.loseReplyAfterPersist=true;
 const clear=clearInput(1,1);
 await expect(s.clear(user,clear)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE',status:503});
 expect(ledger.current()).toBe(2);expect(db.a.epoch).toBe(1);expect(db.a.clearing).toBe(clear.event_id);
 // The browser retries the exact same clear: the ledger is already ahead, so reconciliation wipes first.
 await expect(s.clear(user,clear)).rejects.toMatchObject({code:'EPOCH_STALE'});
 expect(db.a).toMatchObject({epoch:2,clearing:null});expect(db.a.state.profile.topics).toEqual([]);expect(db.events.size).toBe(0);
 expect(db.calls.filter(c=>c==='clear_finish')).toHaveLength(0);
 const state=await s.state(user);
 expect(state.state.profile.epoch).toBe(2);expect(state.clearing).toBeUndefined();
 // Retrying again after reconciliation stays stale rather than opening a second clear.
 await expect(s.clear(user,clear)).rejects.toMatchObject({code:'EPOCH_STALE'});
 expect(ledger.tombstones).toHaveLength(1);
});
it('a clear whose ledger advance failed before persisting resumes with the same event_id and refuses a different one',async()=>{
 const {ledger,db,s}=await seeded();
 ledger.failBeforePersist=true;
 const clear=clearInput(1,1);
 await expect(s.clear(user,clear)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
 expect(ledger.current()).toBe(1);expect(db.a.clearing).toBe(clear.event_id);
 expect((await s.state(user)).clearing).toMatchObject({event_id:clear.event_id,epoch:1});
 await expect(s.clear(user,clearInput(1,1))).rejects.toMatchObject({code:'CLEARING'});
 expect(await s.clear(user,clear)).toMatchObject({ok:true,epoch:2});
 expect(db.a).toMatchObject({epoch:2,clearing:null});expect(db.a.state.profile.topics).toEqual([]);
 expect(ledger.tombstones).toEqual([{epoch:2,operation_id:clear.event_id}]);
});
it('a ledger restored from an older backup fails closed: one re-check, then LEDGER_BEHIND with no state read or write',async()=>{
 const {ledger,db,s}=await seeded();
 expect(await s.clear(user,clearInput(1,1))).toMatchObject({epoch:2});
 ledger.restoreBackupAt(1);
 db.calls.length=0;ledger.calls.length=0;
 await expect(s.state(user)).rejects.toMatchObject({code:'LEDGER_BEHIND'});
 expect(ledger.calls).toEqual(['latest','latest']);
 expect(db.calls).toEqual(['restore','restore']);
 await expect(s.event(user,{...topic(),epoch:2})).rejects.toMatchObject({code:'LEDGER_BEHIND'});
 expect(db.calls.filter(c=>['state','apply','event'].includes(c))).toHaveLength(0);
 expect(db.a.epoch).toBe(2);expect(db.a.state.profile.topics).toEqual([]);
});
it('a PA account restored from an older backup is wiped to the ledger epoch on first contact; cleared preferences never return',async()=>{
 const {ledger,db,s}=await seeded();
 const before=db.snapshot();
 expect(await s.clear(user,clearInput(1,1))).toMatchObject({epoch:2});
 db.restoreBackup(before);
 expect(db.a.state.profile.topics).toHaveLength(1);
 const state=await s.state(user);
 expect(state.state.profile.epoch).toBe(2);expect(state.state.profile.topics).toEqual([]);expect(db.events.size).toBe(0);
 await expect(s.event(user,topic())).rejects.toMatchObject({code:'EPOCH_STALE'});
 expect(ledger.tombstones).toHaveLength(1);
});
it('a ledger that acknowledges a different epoch than the one begun aborts the clear before clear_finish',async()=>{
 const {ledger,db,s}=await seeded();
 const advance=ledger.advance;ledger.advance=async(...args)=>{const epoch=await advance(...args);return epoch+1;};
 await expect(s.clear(user,clearInput(1,1))).rejects.toMatchObject({code:'CLEAR_CONFLICT'});
 expect(db.calls.filter(c=>c==='clear_finish')).toHaveLength(0);
 expect(db.a.epoch).toBe(1);expect(db.a.state.profile.topics).toHaveLength(1);
});
it('an old instance is rejected on both sides: ledger generation mismatch fails before any RPC, and a stale PA generation fails restore',async()=>{
 const {ledger,db,s}=await seeded();
 ledger.dbGeneration=2;db.calls.length=0;
 await expect(s.state(user)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE',status:503});
 await expect(s.clear(user,clearInput(1,1))).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
 expect(db.calls).toEqual([]);
 ledger.dbGeneration=1;db.a.runtime_generation=2;
 await expect(s.state(user)).rejects.toMatchObject({code:'RUNTIME_STALE'});
 expect(db.a.state.profile.topics).toHaveLength(1);
});
