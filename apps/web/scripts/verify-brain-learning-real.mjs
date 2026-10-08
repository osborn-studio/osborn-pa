import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
export async function verifyLearningReal({sql,q,rpc,fixture,read,service,BASELINE,CANDIDATE,MANIFEST_HASH}) {
 const owner=randomUUID();sql(`insert into auth.users values(${q(owner)});create table public.learning_test_policy_backup as table brain_reading_private.policy`);
 try {
  for(let i=0;i<60;i++)fixture(owner,`Synthetic agent knowledge source ${i}`);
  await service.state(owner);
  const sources=read('snapshot',{epoch:1},owner).sources;
  assert.equal(sources.length,60);
  sql(`update brain_reading_private.policy set operator_id=${q(owner)},traffic_class='personal',artifact=${q(BASELINE)},enabled=true`);
  const learning=(a,input)=>JSON.parse(sql(rpc('brain_learning_access',[q(owner),q(a),q(JSON.stringify({runtime_generation:1,bundled_artifacts:[BASELINE,CANDIDATE],...input}))])));
  let generation=Number(sql('select generation from brain_reading_private.policy'));
  learning('configure',{enabled:true,generation,request_id:randomUUID()});generation++;
  for(const [arm,artifact] of [[0,BASELINE],[1,CANDIDATE]]) {
   const plan=randomUUID(),selected=sources.slice(arm*30,arm*30+30),pins=selected.map(x=>({canonical_id:x.canonical_id,version_id:x.version_id,body_hash:x.body_hash,title_hash:x.title_hash,capture_epoch:x.capture_epoch}));
   sql(`insert into brain_reading_private.plan(user_id,epoch,id,request,result,pins,profile_revision,presentation_revision,generation) values(${q(owner)},1,${q(plan)},'{}',${q(JSON.stringify({policy_artifact:artifact,selected:pins}))},${q(JSON.stringify(pins))},0,0,${generation})`);
   for(let i=0;i<selected.length;i++) {
    const body=selected[i].body_hash;
    assert.equal(learning('exposure',{epoch:1,plan_id:plan,body_hash:body}).ok,true);
    assert.equal(learning('exposure',{epoch:1,plan_id:plan,body_hash:body}).ok,true);
    await service.event(owner,{event_id:randomUUID(),epoch:1,runtime_generation:1,type:'article_value',target:body,value:i<(arm?28:2)?'useful':'not_useful',expected_revision:0,plan_id:plan});
   }
  }
  assert.equal(sql(`select count(*) from brain_reading_private.exposure where user_id=${q(owner)}`),'60');
  const promoted=learning('evaluate',{generation,request_id:randomUUID(),manifest_hash:MANIFEST_HASH});assert.equal(promoted.decision,'promote');assert.equal(promoted.applied,false);assert.equal(promoted.recommended,CANDIDATE);assert.equal(promoted.active,BASELINE);
  assert.equal(sql('select artifact from brain_reading_private.policy'),BASELINE);
  // The owner applies a recommendation through the gated activation path.
  assert.equal(JSON.parse(sql(rpc('brain_policy_access',[q(owner),q('activate'),q(JSON.stringify({request_id:randomUUID(),reason:'owner_reviewed',generation,runtime_generation:1,target:CANDIDATE,actor_kind:'control_bearer',manifest_hash:MANIFEST_HASH}))]))).ok,true);generation++;
  // New real reducer events reverse the evidence; superseded old events drop out.
  const previous=JSON.parse(sql(`select jsonb_agg(input) from brain_reading_private.event where user_id=${q(owner)}`));
  for(const e of previous)await service.event(owner,{...e,event_id:randomUUID(),expected_revision:1,value:e.value==='useful'?'not_useful':'useful'});
  const rolled=learning('evaluate',{generation,request_id:randomUUID(),manifest_hash:MANIFEST_HASH});assert.equal(rolled.decision,'rollback');assert.equal(rolled.applied,false);assert.equal(rolled.recommended,BASELINE);assert.equal(rolled.active,CANDIDATE);
  assert.equal(learning('evaluate',{generation:rolled.generation,request_id:randomUUID(),manifest_hash:MANIFEST_HASH,bundled_artifacts:[BASELINE]}).code,'POLICY_NOT_BUNDLED');
  sql(`update brain_reading_private.policy set artifact=${q(CANDIDATE)}`);
  const acct=await service.state(owner);
  await service.clear(owner,{epoch:1,runtime_generation:1,event_id:randomUUID(),expected_revision:acct.state.profile.revision});
  assert.equal(sql(`select count(*) from brain_reading_private.exposure where user_id=${q(owner)}`),'0');
  assert.equal(sql(`select count(*) from brain_reading_private.policy_operation where actor=${q(owner)} and receipt->>'criteria_version'='explicit-outcomes/1'`),'0');
  assert.equal(sql('select artifact from brain_reading_private.policy'),BASELINE);
  assert.equal(learning('status',{}).learning_disabled_reason,'owner_epoch_reset');
  console.log('PASS: W4b real migrations + canonical source authorization + real reducer events, 60 sources, exposure dedupe, recommend-only promotion via owner activation, recommend-only rollback, bundle rejection, clear erasure');
 }finally{
  sql('delete from brain_reading_private.policy;insert into brain_reading_private.policy select * from public.learning_test_policy_backup;drop table public.learning_test_policy_backup;update brain_reading_private.learning_config set enabled=false');
 }
}
