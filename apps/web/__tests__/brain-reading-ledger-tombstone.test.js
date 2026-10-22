import {describe,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {deletionLedger,ledgerSubject,tombstoneHash,TOMBSTONE_GENESIS,TOMBSTONE_NAMESPACE} from '../app/api/lib/brain-reading/ledger.js';

const NS='00000000-0000-4000-8000-000000000001';
const KEY='s'.repeat(32);
const env={BRAIN_READING_LEDGER_URL:'https://ledger.test/v1',BRAIN_READING_LEDGER_TOKEN:'test-only',BRAIN_READING_LEDGER_INDEX_KEY:KEY,BRAIN_READING_LEDGER_VERIFIED:'on',BRAIN_READING_BACKUP_WINDOW_DAYS:'30',BRAIN_READING_RUNTIME_GENERATION:'1',BRAIN_READING_LEDGER_NAMESPACE:NS};
const hex=c=>c.repeat(64);
const iso=n=>`2026-10-21T09:48:${String(n%60).padStart(2,'0')}.${String(100000+n).padStart(6,'0')}Z`;

// A faithful in-memory model of the ledger's tombstone actions (replay before CAS, ledger-hash CAS, gapless seq).
function fakeLedger(overrides={}) {
 const rows=[];
 const record=r=>({seq:r.seq,namespace:r.namespace,op_id:r.op_id,subject:r.subject,prev_head_hash:r.prev_head_hash,log_head_hash:r.log_head_hash,hash:r.hash,created_at:r.created_at,receipt:r.receipt});
 const head=()=>rows.at(-1);
 const calls=[];
 const fetchImpl=async(url,init)=>{
  const body=JSON.parse(init.body);calls.push(body);
  const base={protocol:'brain-deletion-ledger/1',namespace_id:NS,runtime_generation:1,durable:true};
  const send=(data,status=200)=>Response.json(data,{status});
  if(overrides.respond){const r=overrides.respond(body,{rows,base});if(r)return r;}
  if(body.action==='tombstone_append'){
   const found=rows.find(r=>r.namespace===body.namespace&&r.op_id===body.op_id);
   if(found){
    if(found.subject!==body.subject||found.log_head_hash!==body.log_head_hash)return send({error:'LEDGER_CONFLICT'},409);
    return send({...base,replayed:true,...record(found)});
   }
   if((head()?.hash??TOMBSTONE_GENESIS)!==body.expected_prev_head_hash)return send({error:'LEDGER_CONFLICT'},409);
   const r={seq:rows.length+1,namespace:body.namespace,op_id:body.op_id,subject:body.subject,prev_head_hash:body.expected_prev_head_hash,log_head_hash:body.log_head_hash,created_at:iso(rows.length+1),receipt:'rcpt-'+randomUUID()};
   r.hash=tombstoneHash(r);rows.push(r);
   return send({...base,replayed:false,...record(r)});
  }
  if(body.action==='tombstone_head')return send({...base,max_seq:rows.length,hash:head()?.hash??TOMBSTONE_GENESIS,log_head_hash:head()?.log_head_hash??TOMBSTONE_GENESIS});
  if(body.action==='tombstone_chain'){
   const page=rows.filter(r=>r.seq>body.since_seq).slice(0,3);
   return send({...base,max_seq:rows.length,entries:page.map(record),truncated:page.length===3&&body.since_seq+3<rows.length});
  }
  return send({error:'INVALID_REQUEST'},400);
 };
 return {fetchImpl,rows,calls};
}

describe('tombstone hash contract',()=>{
 it('matches the ledger SQL vector (Brain repo tests/deletion-ledger/tombstone-chain.test.ts)',()=>{
  expect(tombstoneHash({seq:7,namespace:'brain-erase',op_id:'11111111-2222-4333-8444-555555555555',subject:hex('a'),prev_head_hash:hex('b'),log_head_hash:hex('c'),created_at:'2026-10-21T09:48:38.226943Z'}))
   .toBe('66425cc563472c31f561059a8ca7e47d922c7133f18a605530d1e11e04c66eac');
 });
 it('subject is the same HMAC the epoch calls use',async()=>{
  const user=randomUUID(),f=fakeLedger(),l=deletionLedger(env,f.fetchImpl);
  await l.latest(user).catch(()=>{});
  expect(f.calls[0].subject).toBe(ledgerSubject(KEY,user));
 });
});

describe('appendTombstone / tombstoneHead / tombstoneChain',()=>{
 it('appends at genesis, binds subject = HMAC(user), replays after the head moved, and conflicts on stale CAS',async()=>{
  const f=fakeLedger(),l=deletionLedger(env,f.fetchImpl),a=randomUUID(),b=randomUUID(),opA=randomUUID(),opB=randomUUID();
  expect(await l.tombstoneHead()).toEqual({max_seq:0,hash:TOMBSTONE_GENESIS,log_head_hash:TOMBSTONE_GENESIS});
  const first=await l.appendTombstone(a,opA,TOMBSTONE_GENESIS,hex('1'));
  expect(first).toMatchObject({seq:1,op_id:opA,subject:ledgerSubject(KEY,a),prev_head_hash:TOMBSTONE_GENESIS,log_head_hash:hex('1'),replayed:false});
  expect(f.calls.at(-1)).toMatchObject({action:'tombstone_append',namespace:TOMBSTONE_NAMESPACE,op_id:opA,subject:ledgerSubject(KEY,a),expected_prev_head_hash:TOMBSTONE_GENESIS,log_head_hash:hex('1'),namespace_id:NS,runtime_generation:1});
  const head=await l.tombstoneHead();
  expect(head).toEqual({max_seq:1,hash:first.hash,log_head_hash:hex('1')});
  const second=await l.appendTombstone(b,opB,head.hash,hex('2'));
  expect(second.seq).toBe(2);
  // lost acknowledgement: the retry carries the OLD expected head and still gets the original record
  const replay=await l.appendTombstone(a,opA,TOMBSTONE_GENESIS,hex('1'));
  expect(replay).toEqual({...first,replayed:true});
  // different content under the same op, and a stale CAS for a new op
  await expect(l.appendTombstone(a,opA,TOMBSTONE_GENESIS,hex('9'))).rejects.toMatchObject({code:'LEDGER_CONFLICT',status:409});
  await expect(l.appendTombstone(b,randomUUID(),first.hash,hex('3'))).rejects.toMatchObject({code:'LEDGER_CONFLICT',status:409});
  await expect(l.appendTombstone(a,'not-a-uuid',TOMBSTONE_GENESIS,hex('1'))).rejects.toMatchObject({code:'INVALID_INPUT'});
 });
 it('pages the chain, verifies continuity and every hash locally',async()=>{
  const f=fakeLedger(),l=deletionLedger(env,f.fetchImpl);
  let prev=TOMBSTONE_GENESIS;
  for(let i=0;i<5;i++)prev=(await l.appendTombstone(randomUUID(),randomUUID(),prev,hex(String(i)))).hash;
  const p1=await l.tombstoneChain(0);
  expect(p1.entries.map(e=>e.seq)).toEqual([1,2,3]);expect(p1.truncated).toBe(true);
  const p2=await l.tombstoneChain(3);
  expect(p2.entries.map(e=>e.seq)).toEqual([4,5]);expect(p2.truncated).toBe(false);
  expect((await l.tombstoneChain(5)).entries).toEqual([]);
  await expect(l.tombstoneChain(-1)).rejects.toMatchObject({code:'INVALID_INPUT'});
 });
 it('refuses tampered, gapped or mislinked ledger answers',async()=>{
  const seed=async()=>{const f=fakeLedger(),l=deletionLedger(env,f.fetchImpl);let prev=TOMBSTONE_GENESIS;for(let i=0;i<3;i++)prev=(await l.appendTombstone(randomUUID(),randomUUID(),prev,hex(String(i)))).hash;return f.rows;};
  const rows=await seed();
  const via=(mutate)=>{const f=fakeLedger({respond:(b,{base})=>b.action==='tombstone_chain'?Response.json({...base,max_seq:3,truncated:false,entries:mutate(rows.map(r=>({...r})))}):null});return deletionLedger(env,f.fetchImpl);};
  await expect(via(es=>es).tombstoneChain(0)).resolves.toMatchObject({max_seq:3});
  await expect(via(es=>{es[1].log_head_hash=hex('f');return es;}).tombstoneChain(0)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});   // hash no longer recomputes
  await expect(via(es=>[es[0],es[2]]).tombstoneChain(0)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});                                // gap
  await expect(via(es=>es.slice(1)).tombstoneChain(0)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});                                  // does not start at since+1
  await expect(via(es=>{const x=es[1];es[1]={...x,prev_head_hash:hex('9')};es[1].hash=tombstoneHash(es[1]);return es;}).tombstoneChain(0)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'}); // mislinked
  await expect(via(es=>es.slice(0,2)).tombstoneChain(0)).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});                               // silently short
 });
 it('refuses a forged append acknowledgement',async()=>{
  const user=randomUUID(),op=randomUUID();
  const forge=(mutate)=>{const f=fakeLedger({respond:(b,{base})=>{if(b.action!=='tombstone_append')return null;const r={seq:1,namespace:b.namespace,op_id:b.op_id,subject:b.subject,prev_head_hash:b.expected_prev_head_hash,log_head_hash:b.log_head_hash,created_at:iso(1),receipt:'r'};r.hash=tombstoneHash(r);return Response.json({...base,replayed:false,...mutate(r)});}});return deletionLedger(env,f.fetchImpl);};
  await expect(forge(r=>r).appendTombstone(user,op,TOMBSTONE_GENESIS,hex('1'))).resolves.toMatchObject({seq:1});
  const other=(k,v)=>r=>{const x={...r,[k]:v};x.hash=tombstoneHash(x);return x;};
  await expect(forge(other('subject',hex('0'))).appendTombstone(user,op,TOMBSTONE_GENESIS,hex('1'))).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
  await expect(forge(other('op_id',randomUUID())).appendTombstone(user,op,TOMBSTONE_GENESIS,hex('1'))).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
  await expect(forge(other('log_head_hash',hex('7'))).appendTombstone(user,op,TOMBSTONE_GENESIS,hex('1'))).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
  await expect(forge(other('prev_head_hash',hex('8'))).appendTombstone(user,op,TOMBSTONE_GENESIS,hex('1'))).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});   // fresh append must extend OUR head
  await expect(forge(r=>({...r,hash:hex('0')})).appendTombstone(user,op,TOMBSTONE_GENESIS,hex('1'))).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
 });
 it('maps outages and wrong namespace/generation to LEDGER_UNAVAILABLE',async()=>{
  const l=m=>deletionLedger(env,async()=>m());
  await expect(l(()=>{throw new Error('secret');}).tombstoneHead()).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
  await expect(l(()=>Response.json({error:'RESTORE_GATE_CLOSED'},{status:409})).tombstoneHead()).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
  await expect(l(()=>Response.json({protocol:'brain-deletion-ledger/1',namespace_id:randomUUID(),runtime_generation:1,durable:true,max_seq:0,hash:TOMBSTONE_GENESIS,log_head_hash:TOMBSTONE_GENESIS})).tombstoneHead()).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
  await expect(l(()=>Response.json({protocol:'brain-deletion-ledger/1',namespace_id:NS,runtime_generation:2,durable:true,max_seq:0,hash:TOMBSTONE_GENESIS,log_head_hash:TOMBSTONE_GENESIS})).tombstoneHead()).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
  await expect(l(()=>Response.json({protocol:'brain-deletion-ledger/1',namespace_id:NS,runtime_generation:1,durable:true,max_seq:0,hash:hex('1'),log_head_hash:TOMBSTONE_GENESIS})).tombstoneHead()).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});   // empty chain must be genesis
  await expect(l(()=>Response.json({padding:'x'.repeat(5000)})).tombstoneHead()).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE'});
 });
});

describe('verifyTombstone',()=>{
 async function setup() {
  const f=fakeLedger(),l=deletionLedger(env,f.fetchImpl),a=randomUUID(),b=randomUUID(),opA=randomUUID(),opB=randomUUID();
  const ea=await l.appendTombstone(a,opA,TOMBSTONE_GENESIS,hex('1'));
  const eb=await l.appendTombstone(b,opB,ea.hash,hex('2'));
  return {l,a,b,opA,opB,ea,eb};
 }
 it('accepts the exact tuple',async()=>{
  const {l,a,opA,ea,eb,b,opB}=await setup();
  expect(await l.verifyTombstone({user:a,opId:opA,seq:ea.seq,logHeadHash:ea.log_head_hash,receipt:ea.receipt})).toEqual({ok:true});
  expect(await l.verifyTombstone({user:b,opId:opB,seq:eb.seq,logHeadHash:eb.log_head_hash,receipt:eb.receipt})).toEqual({ok:true});
 });
 it('rejects every part of the tuple, including cross-tenant substitution',async()=>{
  const {l,a,b,opA,opB,ea,eb}=await setup();
  const v=(o)=>l.verifyTombstone({user:a,opId:opA,seq:ea.seq,logHeadHash:ea.log_head_hash,receipt:ea.receipt,...o});
  // A's seq/receipt submitted for B's op (and B's user): subject or op differs
  expect(await v({user:b})).toEqual({ok:false,code:'TOMBSTONE_SUBJECT_MISMATCH'});
  expect(await v({opId:opB})).toEqual({ok:false,code:'TOMBSTONE_OP_MISMATCH'});
  expect(await l.verifyTombstone({user:b,opId:opB,seq:ea.seq,logHeadHash:ea.log_head_hash,receipt:ea.receipt})).toEqual({ok:false,code:'TOMBSTONE_SUBJECT_MISMATCH'});
  expect(await l.verifyTombstone({user:a,opId:opA,seq:eb.seq,logHeadHash:eb.log_head_hash,receipt:eb.receipt})).toEqual({ok:false,code:'TOMBSTONE_SUBJECT_MISMATCH'});
  expect(await v({logHeadHash:hex('9')})).toEqual({ok:false,code:'TOMBSTONE_LOG_MISMATCH'});
  expect(await v({receipt:eb.receipt})).toEqual({ok:false,code:'TOMBSTONE_RECEIPT_MISMATCH'});
  expect(await v({seq:99})).toEqual({ok:false,code:'TOMBSTONE_NOT_FOUND'});
  expect(await v({seq:0})).toEqual({ok:false,code:'TOMBSTONE_NOT_FOUND'});
  expect(await v({seq:1.5})).toEqual({ok:false,code:'TOMBSTONE_NOT_FOUND'});
 });
 it('an unreachable ledger is an error, not a verdict',async()=>{
  const l=deletionLedger(env,async()=>{throw new Error('down');});
  await expect(l.verifyTombstone({user:randomUUID(),opId:randomUUID(),seq:1,logHeadHash:hex('1'),receipt:'r'})).rejects.toMatchObject({code:'LEDGER_UNAVAILABLE',status:503});
 });
});
