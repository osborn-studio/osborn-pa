import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
if(process.argv.length!==2 || process.env.PGHOST && process.env.PGHOST!=='127.0.0.1' || process.env.PGPORT && process.env.PGPORT!=='55439')throw Error('LOCAL_ONLY');
const db='pa_learning_test_'+randomUUID().replaceAll('-','');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));env.PGCONNECT_TIMEOUT='3';env.PGPASSFILE='/tmp/'+db+'.none';
const sql=(s,d=db)=>execFileSync('psql',['-X','-w','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','55439',...(process.env.PGUSER?['-U',process.env.PGUSER]:[]),'-d',d],{input:s,env,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const q=v=>`'${String(v).replaceAll("'","''")}'`,j=v=>q(JSON.stringify(v))+'::jsonb';
const user=randomUUID(),other=randomUUID(),base='a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02',candidate='3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae';
const call=(a,v={},who=user)=>JSON.parse(sql(`set role service_role;select public.brain_learning_access(${q(who)},${q(a)},${j({runtime_generation:1,bundled_artifacts:[base,candidate],...v})});`));
let made=false;
try{
 sql(`create database ${db}`,'postgres');made=true;
 sql(`DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
 sql(`create schema auth;create table auth.users(id uuid primary key);insert into auth.users values(${q(user)}),(${q(other)});
 create schema brain_reading_private;
 create table brain_reading_private.policy(singleton bool primary key,operator_id uuid,runtime_generation bigint,generation bigint,artifact text,enabled bool,traffic_class text,manifest_hash text,last_good text);
 insert into brain_reading_private.policy values(true,${q(user)},1,1,${q(base)},true,'personal','manifest',${q(base)});
 create table brain_reading_private.account(user_id uuid primary key,epoch bigint,runtime_generation bigint,clearing uuid,state jsonb);
 insert into brain_reading_private.account values(${q(user)},1,1,null,'{"profile":{"personalization_enabled":true},"targets":{}}');
 create table brain_reading_private.plan(user_id uuid,epoch bigint,id uuid,result jsonb,pins jsonb,served_at timestamptz);
 create table brain_reading_private.event(user_id uuid,epoch bigint,id uuid,input jsonb,created_at timestamptz);
 create table brain_reading_private.policy_operation(actor uuid,runtime_generation bigint,id uuid,request jsonb,receipt jsonb,created_at timestamptz);
 create function brain_reading_private.source_authorized(uuid,jsonb) returns jsonb language sql as $$select case when $2->>'authorized'='true' then '{}'::jsonb else null end$$;`);
 sql(readFileSync(new URL('../../../supabase/migrations/20260924130000_brain_policy_learning.sql',import.meta.url),'utf8'));
 sql(readFileSync(new URL('../../../supabase/migrations/20261008140000_brain_learning_recommend.sql',import.meta.url),'utf8'));
 assert.equal(call('status').learning_enabled,false);assert.equal(call('status',{},other).learning_enabled,false);
 assert.equal(call('evaluate').code,'LEARNING_DISABLED');call('configure',{enabled:true,generation:1,request_id:randomUUID()});
 let generation=2;
 const evaluate=()=>call('evaluate',{generation,request_id:randomUUID(),manifest_hash:'manifest'});
 assert.equal(evaluate().decision,'hold');
 const targets={};let first;
 for(const [variant,artifact] of [[0,base],[1,candidate]])for(let i=0;i<30;i++){
  const hash=(variant*30+i+1).toString(16).padStart(64,'0'),plan=randomUUID(),id=randomUUID(),value=i<(variant?28:2)?'useful':'not_useful';
  targets[JSON.stringify(['article_value',hash])]=id;
  sql(`insert into brain_reading_private.plan values(${q(user)},1,${q(plan)},${j({policy_artifact:artifact,selected:[{body_hash:hash}]})},${j([{body_hash:hash,authorized:true}])},now()-interval '3 hours');
   insert into brain_reading_private.exposure values(${q(user)},1,${q(plan)},${q(hash)},now()-interval '2 hours');
   insert into brain_reading_private.event values(${q(user)},1,${q(id)},${j({type:'article_value',plan_id:plan,target:hash,value})},now());`);
  first||={epoch:1,plan_id:plan,body_hash:hash};
 }
 sql(`update brain_reading_private.account set state=jsonb_set(state,'{targets}',${j(targets)})`);
 // Recommend only: the learner never writes the policy; the owner applies it through activate.
 const r=evaluate();assert.equal(r.decision,'promote');assert.equal(r.applied,false);assert.equal(r.recommended,candidate);assert.equal(r.active,base);assert.equal(r.generation,2);
 assert.equal(sql('select artifact||generation from brain_reading_private.policy'),base+'2');
 assert.deepEqual(call('status').learning_recommendation,{decision:'promote',from:base,target:candidate,request_id:r.request_id,created_at:call('status').learning_recommendation.created_at});
 assert.equal(call('status',{},other).learning_recommendation,null);
 // Simulates the owner's reviewed activation; the old recommendation no longer applies.
 sql(`update brain_reading_private.policy set artifact=${q(candidate)},generation=3`);generation=3;
 assert.equal(call('status').learning_recommendation,null);
 assert.equal(call('exposure',first).ok,true);assert.equal(sql('select count(*) from brain_reading_private.exposure'),'60');
 sql(`update brain_reading_private.event set input=jsonb_set(input,'{value}',case when input->>'value'='useful' then '"not_useful"'::jsonb else '"useful"'::jsonb end)`);
 const rollback=evaluate();assert.equal(rollback.decision,'rollback');assert.equal(rollback.applied,false);assert.equal(rollback.recommended,base);assert.equal(rollback.active,candidate);
 assert.equal(sql('select artifact from brain_reading_private.policy'),candidate);assert.equal(call('status').learning_recommendation.target,base);
 // A later hold supersedes the recommendation, and pruning that hold after 30 days must not revive it.
 sql("update brain_reading_private.account set state=jsonb_set(state,'{targets}','{}')");
 assert.equal(evaluate().decision,'hold');assert.equal(call('status').learning_recommendation,null);
 sql("update brain_reading_private.policy_operation set created_at=created_at-interval '31 days' where receipt ? 'applied'");
 sql('set role service_role;select public.brain_learning_prune()');
 assert.equal(sql("select count(*) from brain_reading_private.policy_operation where receipt->>'decision'='hold' and receipt ? 'applied'"),'0');
 assert.equal(call('status').learning_recommendation,null);
 sql(`update brain_reading_private.account set state=jsonb_set(state,'{targets}',${j(targets)})`);
 sql("update brain_reading_private.policy set traffic_class='synthetic'");assert.equal(evaluate().code,'LEARNING_DISABLED');
 sql("update brain_reading_private.policy set traffic_class='personal';update brain_reading_private.account set state=jsonb_set(state,'{targets}','{}')");assert.equal(evaluate().decision,'hold');
 sql(`update brain_reading_private.policy set artifact=${q(candidate)};update brain_reading_private.account set epoch=2`);
 assert.equal(sql('select artifact from brain_reading_private.policy'),base);assert.equal(call('status').learning_disabled_reason,'owner_epoch_reset');assert.equal(call('status').learning_enabled,false);
 assert.equal(sql('select count(*) from brain_reading_private.exposure'),'0');
 assert.equal(sql("select count(*) from brain_reading_private.policy_operation where receipt->>'criteria_version'='explicit-outcomes/1'"),'0');
 assert.throws(()=>sql(`set role authenticated;select public.brain_learning_access(${q(user)},'status','{}')`));
 console.log('PASS: default off, owner ACL, empty hold, explicit outcomes, deduped exposure, recommend-only promotion and rollback, stale recommendation hidden, synthetic rejection, undo exclusion, epoch fence');
}finally{if(made)sql(`drop database ${db}`,'postgres');}
