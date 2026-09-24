import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createPolicyControl,preflight} from '../app/api/lib/brain-reading/control.js';
export async function verifyPolicyControl({sql,parallelSql,q,rpc,read,ra,user,other,ledger,MANIFEST_HASH,CANDIDATE,BASELINE}){
 const command=(u,a,i)=>rpc('brain_policy_access',[q(u),q(a),q(JSON.stringify(i))]);
 const control=async(u,a,i)=>JSON.parse(await parallelSql(command(u,a,i)));
 const service=createPolicyControl({control,reading:async(u,a,i)=>JSON.parse(await parallelSql(ra(a,i,u))),ledger});
 assert.equal(await preflight(),true);
 assert.equal((await control(other,'status',{runtime_generation:1})).code,'OPERATOR_REQUIRED');
 let status=await service(user,{action:'status'});
 sql('UPDATE brain_reading_private.policy SET traffic_class=null');
 assert.equal((await control(user,'shadow_snapshot',{runtime_generation:1,epoch:1,manifest_hash:MANIFEST_HASH,budget_minutes:90})).code,'TRAFFIC_CLASS_REQUIRED');
 sql("UPDATE brain_reading_private.policy SET traffic_class='synthetic'");
 assert.equal(status.compatible,true);assert.equal(status.active,BASELINE);
 const before=JSON.stringify(read('state',{epoch:1}));
 const shadow={action:'shadow',request_id:randomUUID(),epoch:1,runtime_generation:1,generation:status.generation,budget_minutes:90};
 const result=await service(user,shadow);
 assert.equal(Object.keys(result.metrics).length,9);assert.equal(result.metrics.model_calls,0);
 assert.deepEqual((await service(user,shadow)).metrics,result.metrics);
 assert.equal(JSON.stringify(read('state',{epoch:1})),before,'shadow cannot change live reducer state');
 assert.equal(sql(`SELECT count(*) FROM brain_reading_private.policy_shadow WHERE user_id=${q(user)}`),'1');
 let revoked;
 const revoking=createPolicyControl({ledger,reading:async(u,a,i)=>JSON.parse(await parallelSql(ra(a,i,u))),control:async(u,a,i)=>{
  if(a==='shadow_commit'){revoked=sql(`SELECT brain_reading_private.source_authorized(${q(u)},${q(JSON.stringify(i.pins[0]))}::jsonb)->>'saved_id'`);sql(`UPDATE saved_urls SET archived_at=now() WHERE id=${q(revoked)}`);}
  return control(u,a,i);
 }});
 await assert.rejects(revoking(user,{...shadow,request_id:randomUUID()}),/SOURCE_CONFLICT/);
 sql(`UPDATE saved_urls SET archived_at=null WHERE id=${q(revoked)}`);
 const disposable=randomUUID();sql(`INSERT INTO auth.users VALUES(${q(disposable)}); UPDATE brain_reading_private.policy SET operator_id=${q(disposable)}; INSERT INTO brain_reading_private.policy_shadow VALUES(${q(disposable)},1,${q(randomUUID())},'{}','{}','synthetic',now()); DELETE FROM auth.users WHERE id=${q(disposable)}`);
 assert.equal(sql('SELECT operator_id IS NULL FROM brain_reading_private.policy'),'t');
 assert.equal(sql(`SELECT count(*) FROM brain_reading_private.policy_shadow WHERE user_id=${q(disposable)}`),'0');
 sql(`UPDATE brain_reading_private.policy SET operator_id=${q(user)}`);
 const activation={action:'activate',request_id:randomUUID(),reason:'owner_reviewed',generation:status.generation,runtime_generation:1,target:CANDIDATE};
 const active=await service(user,activation);assert.equal(active.active,CANDIDATE);
 assert.deepEqual(await service(user,activation),active,'activation receipt is idempotent');
 await assert.rejects(service(user,{...activation,target:BASELINE}),/EVENT_CONFLICT/);
 await assert.rejects(service(user,{...activation,request_id:randomUUID()}),/REVISION_CONFLICT/);
 const rollback={action:'rollback',request_id:randomUUID(),reason:'baseline_recovery',generation:active.generation,runtime_generation:1};
 const back=await service(user,rollback);assert.equal(back.active,BASELINE);
 const twice=await service(user,{...rollback,request_id:randomUUID(),generation:back.generation});assert.equal(twice.active,BASELINE);
 const paused=await service(user,{action:'pause',request_id:randomUUID(),reason:'owner_emergency'});assert.equal(paused.enabled,false);
 const switched=await service(user,{...activation,request_id:randomUUID(),generation:paused.generation});assert.equal(switched.enabled,false);
 assert.equal((await service(user,{...rollback,request_id:randomUUID(),generation:switched.generation})).active,BASELINE);
 status=await service(user,{action:'status'});
 const race=await Promise.allSettled([0,1].map(()=>service(user,{...activation,request_id:randomUUID(),generation:status.generation})));
 assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
 const snap=read('state',{epoch:1});
 assert.equal(read('load',{epoch:1}).code,'POLICY_DISABLED','pause hides cached plans');
 // SQL rejects stale generation and a non-registry manifest, even for service_role.
 assert.equal((await control(user,'shadow_commit',{...shadow,request_id:randomUUID(),manifest_hash:MANIFEST_HASH,write_revision:snap.write_revision,pins:[],metrics:result.metrics})).code,'REVISION_CONFLICT');
 assert.equal((await control(user,'activate',{...activation,request_id:randomUUID(),actor_kind:'control_bearer',manifest_hash:'0'.repeat(64)})).code,'DEPLOYMENT_MISMATCH');
 // Restore fixture baseline for subsequent independent deletion/recovery cases.
 sql(`UPDATE brain_reading_private.policy SET artifact=${q(BASELINE)},enabled=true`);
 console.log('PASS: policy control real SQL/isolated workers, shadow isolation, registry, owner, CAS, idempotency, rollback and pause');
}
