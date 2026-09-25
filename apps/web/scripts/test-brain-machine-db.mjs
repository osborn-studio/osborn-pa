import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only. No application environment, credentials,
// external provider, or production database. Same harness pattern as write-fence.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_brain_machine_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding:'utf8', env, maxBuffer:16*1024*1024, stdio:['pipe','pipe','pipe'] }).trim();
const sql = input => call(database, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], {encoding:'utf8',env})).stdout.trim();
const file = path => readFileSync(new URL(path,import.meta.url),'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern=/permission denied/) => {
  let failure; try { sql(statement); } catch(error) { failure=error; }
  assert.ok(failure,'Expected SQL failure'); assert.match(String(failure.stderr || failure.message),pattern);
};
const user=randomUUID(), other=randomUUID();
const migration='../../../supabase/migrations/20260923180000_brain_machine_analysis.sql';
const rollback='../../../supabase/rollbacks/20260923180000_brain_machine_analysis.sql';
const rpc = (name, params) => `SET ROLE service_role; SELECT public.${name}(${params.join(',')});`;
const snapshot=()=>sql(`SET timezone='UTC'; SELECT jsonb_build_object('saved',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM saved_urls s),'queue',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q),'imports',(SELECT jsonb_agg(to_jsonb(i) ORDER BY saved_url_id) FROM knowledge_legacy_import i),'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM knowledge_content_revision r),'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM content_item i))`);
let created=false;
try {
  call('postgres',`CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created=true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(user)}),(${q(other)});
    CREATE TABLE public.workspace(id uuid PRIMARY KEY);
    CREATE FUNCTION public.my_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;
    CREATE FUNCTION public.my_writable_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;`);
  sql(file('fixtures/knowledge-legacy-catalog-20260920.sql'));
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const name of ['20260913160000_knowledge_foundation.sql','20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql','20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql','20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/'+name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  for (const name of ['20260913164500_knowledge_queue_status.sql','20260913165000_knowledge_capture.sql',
    '20260920150000_knowledge_extraction_jobs.sql','20260920160000_knowledge_legacy_backfill.sql',
    '20260920170000_knowledge_legacy_capture.sql','20260921000000_knowledge_materialization.sql',
    '20260921010000_knowledge_legacy_write_fence.sql']) sql(file('../../../supabase/migrations/'+name));
  sql(file(migration));
  sql(file("../../../supabase/migrations/20260924220000_brain_jev_grants.sql"));
  sql(file('../../../supabase/migrations/20260925010000_brain_feedback_pending.sql'));
  sql(file('../../../supabase/migrations/20260925010000_brain_feedback_pending.sql'));
  const grantRls=file("../../../supabase/migrations/20260925130000_jev_grant_rls.sql");
  sql(grantRls);sql(grantRls);
  assert.equal(sql("SELECT rolsuper FROM pg_roles WHERE rolname='service_role'"),'f');
  assert.equal(sql("SELECT count(*)=2 AND bool_and(relrowsecurity AND NOT relforcerowsecurity AND relowner=(SELECT proowner FROM pg_proc WHERE oid='public.brain_jev_access(uuid,text,jsonb)'::regprocedure)) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='brain_machine_private' AND c.relname IN ('jev_grant','jev_revocation')"),'t');

  const pending=(who=user)=>JSON.parse(sql(rpc('brain_machine_feedback_pending',[q(who),q('feedback_pending'),q('{}')])));
  for(const role of ['anon','authenticated']) fails(`SET ROLE ${role}; SELECT public.brain_machine_feedback_pending(${q(user)},'feedback_pending','{}')`);
  assert.equal(pending().events.length,0);
  const accessSql=(action,input,who=user)=>rpc('brain_machine_access',[q(who),q(action),q(JSON.stringify(input))]);
  const access=(...args)=>JSON.parse(sql(accessSql(...args)));
  function fixture(who=user,body='Synthetic 原文 😀') {
    const saved=randomUUID(),url=`https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'Title',${q(body)})`);
    const fingerprint=sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    assert.equal(JSON.parse(sql(rpc('knowledge_legacy_import_apply',[q(who),q(saved),q(fingerprint),q(url),sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}),1)`)]))).ok,true);
    return {saved,body,...access('source',{saved_id:saved},who)};
  }
  const first=fixture(),foreign=fixture(other);
  assert.equal(access('source',{saved_id:first.saved},other).code,'BRAIN_NOT_FOUND');
  for(const role of ['anon','authenticated','service_role']) {
    fails(`SET ROLE ${role}; SELECT * FROM brain_machine_private.job`);
    if(role!=='service_role') fails(accessSql('source',{saved_id:first.saved}).replace('SET ROLE service_role',`SET ROLE ${role}`));
  }
  const before=snapshot();
  const enqueue={authorization_id:randomUUID(),saved_id:first.saved,pins:first.pins,model:'deepseek-flash',authorize_external_processing:true};
  assert.equal(access('enqueue',{...enqueue,authorize_external_processing:false}).code,'BRAIN_AUTHORIZATION_REQUIRED');
  const job=access('enqueue',enqueue).job;
  assert.equal(access('enqueue',enqueue).job.id,job.id);
  const req={request_id:randomUUID()};
  const claims=await Promise.all([parallelSql(accessSql('claim',req)),parallelSql(accessSql('claim',req))]);
  assert.equal(JSON.parse(claims[0]).job_id,job.id);assert.deepEqual(JSON.parse(claims[0]),JSON.parse(claims[1]));
  const execution={job_id:job.id,execution_id:randomUUID()};
  const starts=await Promise.all([parallelSql(accessSql('start',execution)),parallelSql(accessSql('start',execution))]);
  assert.deepEqual(JSON.parse(starts[0]),JSON.parse(starts[1]));assert.equal(JSON.parse(starts[0]).execution_id,execution.execution_id);
  assert.equal(access('start',{...execution,execution_id:randomUUID()}).code,'BRAIN_START_CONFLICT','rewound Brain cannot start a second execution');
  const shadowSql=(action,input,who=user)=>rpc('brain_jev_access',[q(who),q(action),q(JSON.stringify(input))]);
  const shadow=(...args)=>JSON.parse(sql(shadowSql(...args)));
  const gi={grant_id:randomUUID(),job_id:job.id};
  assert.equal(shadow('shadow_check',gi).code,'BRAIN_NOT_FOUND','no implicit DeepSeek grant');
  const consent={...gi,pins:first.pins,authorize_typesafe:true};
  assert.equal(shadow('shadow_authorize',{...consent,authorize_typesafe:false}).code,'BRAIN_AUTHORIZATION_REQUIRED');
  assert.equal(shadow('shadow_authorize',{...consent,pins:{...first.pins,body_hash:'f'.repeat(64)}}).code,'BRAIN_AUTHORIZATION_REQUIRED');
  const grant=shadow('shadow_authorize',consent).grant;
  assert.equal(grant.provider,'typesafe');assert.equal(grant.purpose,'evidence_shadow');
  assert.equal(shadow('shadow_authorize',consent).grant.expires_at,grant.expires_at,'replay never extends expiry');
  assert.equal(shadow('shadow_check',gi).grant.id,grant.id);
  const duplicateGi={grant_id:randomUUID(),job_id:job.id};
  assert.equal(shadow('shadow_authorize',{...consent,...duplicateGi}).code,'BRAIN_SOURCE_OR_GRANT_HELD','only one live grant per job');
  assert.equal(shadow('shadow_check',gi,other).code,'BRAIN_NOT_FOUND');
  assert.equal(shadow('shadow_check',{...gi,extra:true}).code,'BRAIN_INVALID_INPUT');
  for(const role of ['anon','authenticated','service_role']) {
    fails(`SET ROLE ${role}; SELECT * FROM brain_machine_private.jev_grant`);
    if(role!=='service_role')fails(shadowSql('shadow_check',gi).replace('SET ROLE service_role',`SET ROLE ${role}`));
  }
  fails('TRUNCATE brain_machine_private.jev_grant CASCADE',/BRAIN_IMMUTABLE/);
  fails('TRUNCATE brain_machine_private.jev_revocation',/BRAIN_IMMUTABLE/);
  fails(`UPDATE brain_machine_private.jev_grant SET expires_at=now() WHERE id=${q(grant.id)}`,/BRAIN_IMMUTABLE/);
  const revocations=await Promise.all([parallelSql(shadowSql('shadow_revoke',gi)),parallelSql(shadowSql('shadow_revoke',gi))]);
  assert.deepEqual(JSON.parse(revocations[0]),JSON.parse(revocations[1]));
  assert.equal(shadow('shadow_check',gi).code,'BRAIN_SOURCE_OR_GRANT_HELD');
  assert.equal(shadow('shadow_check',duplicateGi).code,'BRAIN_NOT_FOUND','revoke cannot leave a second live grant');
  assert.equal(shadow('shadow_authorize',consent).code,'BRAIN_SOURCE_OR_GRANT_HELD','old grant cannot reactivate');
  let activeGi={grant_id:randomUUID(),job_id:job.id};
  assert.equal(shadow('shadow_authorize',{...consent,...activeGi}).ok,true);
  assert.equal(shadow('shadow_revoke',activeGi).ok,true);
  const racers=[{grant_id:randomUUID(),job_id:job.id},{grant_id:randomUUID(),job_id:job.id}];
  const outcomes=(await Promise.all(racers.map(ids=>parallelSql(shadowSql('shadow_authorize',{...consent,...ids}))))).map(JSON.parse);
  assert.equal(outcomes.filter(x=>x.ok).length,1,'simultaneous new IDs yield one live grant');
  assert.equal(outcomes.filter(x=>x.code==='BRAIN_SOURCE_OR_GRANT_HELD').length,1);
  activeGi=racers[outcomes.findIndex(x=>x.ok)];

  const changedGrant=JSON.parse(sql(`BEGIN; UPDATE saved_urls SET content='Changed source' WHERE id=${q(first.saved)}; ${shadowSql('shadow_check',activeGi)} ROLLBACK;`));
  assert.equal(changedGrant.code,'BRAIN_SOURCE_OR_GRANT_HELD','raw source drift denies Jev');
  const changedEpoch=JSON.parse(sql(`BEGIN; UPDATE knowledge_capture_account SET capture_epoch=capture_epoch+1 WHERE user_id=${q(user)}; ${shadowSql('shadow_check',activeGi)} ROLLBACK;`));
  assert.equal(changedEpoch.code,'BRAIN_SOURCE_OR_GRANT_HELD','capture epoch invalidates grant');
  const expiredId=randomUUID();sql(`INSERT INTO brain_machine_private.jev_grant(id,user_id,job_id,pins,created_at,expires_at) VALUES(${q(expiredId)},${q(user)},${q(job.id)},${q(JSON.stringify(first.pins))},now()-interval '2 hours',now()-interval '1 hour')`);
  assert.equal(shadow('shadow_check',{...gi,grant_id:expiredId}).code,'BRAIN_SOURCE_OR_GRANT_HELD','own grant expiry denies');


  const emptyReq={request_id:randomUUID()};assert.equal(access('claim',emptyReq).job,null);
  const {DIMENSIONS,analysisDigest}=await import('../app/api/lib/brain-cloud/contract.js');
  const quote={quote:first.body,byte_start:0,byte_end:Buffer.byteLength(first.body)};
  const analysis={protocol:'pa-brain-machine/1',job_id:job.id,pins:first.pins,provider:'deepseek-api',model:'deepseek-flash',producer_commit:'a'.repeat(40),generated_at:new Date().toISOString(),review_status:'unreviewed',semantic_support:'unchecked',source_completeness:'unknown',cost_usd:null,cost_basis:'unknown',receipt_hashes:{score:'b'.repeat(64),curate:'c'.repeat(64)},summary:'Synthetic test only',topics:['test'],next_actions:[],conclusion:'read',dimensions:DIMENSIONS.map(id=>({id,value:1,reason:'Test',evidence:{kind:'source',...quote}})),claims:[{text:'Test',...quote,epistemic_type:'source_claim'}]};
  const publication={job_id:job.id,analysis,digest:analysisDigest(analysis)};
  assert.equal(access('publish',{...publication,analysis:{...analysis,review_status:'accepted'}}).code,'BRAIN_INVALID_ANALYSIS');
  const bad=structuredClone(analysis);bad.dimensions[0].evidence.byte_end-=1;
  assert.equal(access('publish',{...publication,analysis:bad}).code,'BRAIN_INVALID_ANALYSIS');
  const pubs=await Promise.all([parallelSql(accessSql('publish',publication)),parallelSql(accessSql('publish',publication))]);
  const published=JSON.parse(pubs[0]);assert.equal(published.ok,true);assert.deepEqual(JSON.parse(pubs[1]),published);
  assert.equal(access('publish',{...publication,digest:'d'.repeat(64)}).code,'BRAIN_PUBLICATION_CONFLICT');
  assert.deepEqual(access('load',{saved_id:first.saved}).artifact,analysis);
  const feedback={job_id:job.id,event_id:randomUUID(),expected_revision:0,value:'useful'};
  const f=access('feedback',feedback);assert.equal(f.feedback.revision,1);assert.deepEqual(access('feedback',feedback),f);
  assert.equal(access('feedback',{...feedback,event_id:randomUUID(),value:'needs_correction'}).code,'BRAIN_FEEDBACK_CONFLICT');
  assert.equal(access('feedback',{...feedback,value:'not_useful'}).code,'BRAIN_EVENT_CONFLICT');
  assert.equal(access('feedback_outbox',{job_id:job.id}).events.length,1);
  const ack={job_id:job.id,event_id:feedback.event_id,receipt_id:randomUUID()};
  assert.equal(access('feedback_ack',ack).ok,true);assert.deepEqual(access('feedback_ack',ack),access('feedback_ack',ack));
  assert.equal(access('feedback_outbox',{job_id:job.id}).events.length,0);
  assert.equal(access('feedback_ack',{...ack,receipt_id:randomUUID()}).code,'BRAIN_RECEIPT_CONFLICT');
  assert.equal(access('load',{saved_id:first.saved}).feedback_delivery,'acknowledged');
  assert.equal(snapshot(),before,'machine workflow never changes originals, mappings, queues or canonical revisions');
  fails(`UPDATE brain_machine_private.result SET digest='x'`,/BRAIN_IMMUTABLE/);
  const second=fixture();const secondJob=access('enqueue',{...enqueue,authorization_id:randomUUID(),saved_id:second.saved,pins:second.pins}).job;
  const secondClaim=access('claim',emptyReq);assert.equal(secondClaim.job.id,secondJob.id);
  sql(`UPDATE saved_urls SET content='Changed original' WHERE id=${q(second.saved)}`);
  assert.equal(access('job',{job_id:secondJob.id}).code,'BRAIN_SOURCE_OR_GRANT_HELD');
  sql(`UPDATE brain_machine_private.job SET expires_at=now()-interval '1 second' WHERE id=${q(job.id)}`);
  assert.deepEqual(access('load',{saved_id:first.saved}).artifact,analysis,'processing expiry does not expire a published result');
  assert.deepEqual(access('publish',publication),published);
  assert.equal(shadow('shadow_check',activeGi).code,'BRAIN_SOURCE_OR_GRANT_HELD','parent expiry denies Jev');
  assert.equal(access('revoke',{job_id:job.id}).ok,true);
  assert.equal(shadow('shadow_check',activeGi).code,'BRAIN_SOURCE_OR_GRANT_HELD');
  assert.equal(access('load',{saved_id:first.saved}).artifact,null);
  assert.deepEqual(access('publish',publication),published,'immutable receipt survives revocation without returning content');
  assert.equal(access('feedback_outbox',{job_id:job.id}).ok,true,'recorded feedback remains deliverable after revoke');
  assert.equal(access('feedback_ack',ack).ok,true,'metadata acknowledgement remains replayable after revoke');
  assert.equal(access('enqueue',enqueue).job.id,job.id,'replayed consent cannot reauthorize a revoked job');
  const renewed=access('enqueue',{...enqueue,authorization_id:randomUUID()}).job;assert.notEqual(renewed.id,job.id,'new explicit consent creates a fresh job after revoke');
  assert.equal(access('claim',{request_id:randomUUID()}).job.id,renewed.id);
  assert.equal(access('report',{job_id:renewed.id,error_code:'outcome_unknown'}).state,'failed');
  assert.equal(access('report',{job_id:renewed.id,error_code:'outcome_unknown'}).state,'failed');
  assert.equal(access('claim',{request_id:randomUUID()}).job,null,'unknown model result is never automatically retried');
  const third=fixture();const tj=access('enqueue',{...enqueue,authorization_id:randomUUID(),saved_id:third.saved,pins:third.pins}).job;
  sql(`UPDATE brain_machine_private.job SET expires_at=now()-interval '1 second' WHERE id=${q(tj.id)}`);
  assert.equal(access('claim',{request_id:randomUUID()}).job,null);
  assert.equal(access('claim',{request_id:randomUUID()}).job,null,'held work is not silently re-leased');
  const fourth=fixture();access('enqueue',{...enqueue,authorization_id:randomUUID(),saved_id:fourth.saved,pins:fourth.pins});
  sql(`UPDATE knowledge_capture_account SET capture_epoch=capture_epoch+1 WHERE user_id=${q(user)}`);
  assert.equal(access('claim',{request_id:randomUUID()}).code,'BRAIN_SOURCE_OR_GRANT_HELD','capture epoch changes stop previously granted work');
  const fifth=fixture();sql(`UPDATE content_item SET identity_state='conflict' WHERE id=${q(fifth.pins.item_id)}`);
  assert.equal(access('source',{saved_id:fifth.saved}).code,'BRAIN_SOURCE_CONFLICT');
  fails(`BEGIN ISOLATION LEVEL REPEATABLE READ; ${accessSql('load',{saved_id:first.saved})}`,/BRAIN_READ_COMMITTED_REQUIRED/);
  const {parseCapture}=await import('../app/api/lib/knowledge/capture-contract.js');
  const epoch=Number(sql(`SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}`));
  const capture=parseCapture({type:'url',content:'https://synthetic.test/machine-new-capture',channel:'web',capture:{contract_version:2,client_event_uuid:randomUUID(),capture_epoch:epoch,captured_at:new Date().toISOString(),capture_timezone:'UTC',intent:'import',processing_mode:'async',supplied_body:{format:'text',text:first.body,coverage:'unknown'}}});
  const captured=JSON.parse(sql(rpc('knowledge_capture_legacy',[q(user),q(JSON.stringify(capture)),q(JSON.stringify({strategy:'auto',title:'New capture'}))])));
  const ns=access('reader_source',{saved_id:captured.canonical.id});
  assert.equal(ns.body,first.body);assert.notEqual(sql(`SELECT content FROM saved_urls WHERE id=${q(captured.canonical.id)}`),ns.body,'canonical Reader must not use the legacy placeholder');
  const nj=access('enqueue',{...enqueue,authorization_id:randomUUID(),saved_id:captured.canonical.id,pins:ns.pins}).job;
  assert.equal(access('claim',{request_id:randomUUID()}).job.id,nj.id);
  assert.equal(access('start',{job_id:nj.id,execution_id:randomUUID()}).ok,true);
  const na={...analysis,job_id:nj.id,pins:ns.pins};
  assert.equal(access('publish',{job_id:nj.id,analysis:na,digest:analysisDigest(na)}).ok,true);
  assert.deepEqual(access('load',{saved_id:captured.canonical.id}).artifact,na,'new captures can publish and display without a legacy-import row');
  const long=fixture(user,'x'.repeat(262145));
  const longRead=access('reader_source',{saved_id:long.saved});assert.equal(longRead.body.length,262145);assert.equal(longRead.eligible,false,'reading is independent of the model body cap');
  const stateBeforeRead=sql('SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM brain_machine_private.job j');
  const writer=parallelSql(`BEGIN; SELECT 1 FROM knowledge_capture_account WHERE user_id=${q(user)} FOR UPDATE; SELECT pg_sleep(2); COMMIT;`);
  for(let n=0;n<100;n++){
   if(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; SELECT 1 FROM knowledge_capture_account%' AND wait_event='PgSleep'`)==='1')break;
   if(n===99)throw new Error('writer did not acquire test lock');await new Promise(r=>setTimeout(r,10));
  }
  assert.equal(JSON.parse(sql(`SET statement_timeout='1s'; ${accessSql('reader_source',{saved_id:long.saved})}`)).body.length,262145,'reader projection does not wait for the account write lock');
  await writer;
  assert.equal(sql('SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM brain_machine_private.job j'),stateBeforeRead,'reader projection makes no job-state writes');
  // Thousand article pool, sparse feedback, deterministic bounded draining, and foreign owner isolation.
  sql(`INSERT INTO brain_machine_private.job(id,user_id,saved_id,pins,model,expires_at,state)
    SELECT gen_random_uuid(),${q(user)},gen_random_uuid(),jsonb_build_object('synthetic',n),'deepseek-flash',now()+interval '1 day','failed' FROM generate_series(1,1000) n;
    INSERT INTO brain_machine_private.feedback(event_id,user_id,job_id,revision,value)
    SELECT gen_random_uuid(),user_id,id,1,'useful' FROM brain_machine_private.job WHERE user_id=${q(user)} AND error_code IS NULL AND state='failed' ORDER BY id LIMIT 25;`);
  assert.equal(pending(other).events.length,0);
  const page=pending().events;
  assert.equal(page.length,20); assert.deepEqual(pending().events,page,'lost response never advances a cursor');
  for(const event of page) assert.equal(access('feedback_ack',{job_id:event.job_id,event_id:event.event_id,receipt_id:randomUUID()}).ok,true);
  assert.equal(pending().events.length,5,'ACK drains only delivered events');
  const replay=(after,who=user)=>JSON.parse(sql(rpc('brain_machine_feedback_pending',[q(who),q('feedback_replay'),q(JSON.stringify({after_event_id:after}))])));
  const restored=replay(null).events;assert.equal(restored.length,20);
  assert.ok(restored.every(e=>e.receipt_id),'recovery exports existing receipts without re-ACK');
  assert.equal(replay(restored.at(-1).event_id).events.length,1);
  assert.equal(replay(null,other).events.length,0);
  assert.deepEqual(replay(null).events,restored,'recovery reads never consume remote receipt history');
  sql(file('../../../supabase/rollbacks/20260925010000_brain_feedback_pending.sql'));
  fails(rpc('brain_machine_feedback_pending',[q(user),q('feedback_pending'),q('{}')]),/does not exist/);
  sql(file('../../../supabase/rollbacks/20260924220000_brain_jev_grants.sql'));
  fails(shadowSql('shadow_check',activeGi));
  assert.equal(sql('SELECT count(*) FROM brain_machine_private.jev_revocation'),'2');
  sql(file('../../../supabase/rollbacks/20260923180000_brain_machine_analysis.sql'));
  fails(accessSql('load',{saved_id:first.saved}));
  assert.equal(sql('SELECT count(*) FROM brain_machine_private.result'),'2','rollback retains publication evidence');
  assert.equal(sql('SELECT count(*) FROM brain_machine_private.feedback_receipt'),'21','rollback retains durable receipts');
  console.log('PASS: PostgreSQL source isolation, concurrent claim/publication replay, immutable artifacts, CAS feedback, outbox receipts, stale/withdrawn source holds, unchanged originals.');
} finally { if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`); }
