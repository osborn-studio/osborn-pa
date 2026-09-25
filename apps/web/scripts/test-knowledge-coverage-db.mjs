import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { extractPublicArticle, createStaticTransport } from '../app/api/lib/knowledge/public-extractor.js';
import { runExtractBatch } from './knowledge-extract-worker.mjs';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';
import { hashBody, scoreArticleRevision } from '../app/api/lib/knowledge/article-quality/index.js';
import { scoreAvailableArticleRevision } from '../app/api/lib/knowledge/article-quality/coverage.js';
import { runCoverageBatch, reconcileCoverage } from './knowledge-coverage-worker.mjs';
import { runScoreBatch } from './knowledge-score-worker.mjs';

// Disposable local PostgreSQL only. Synthetic canonical/capture records;
// the workers use psql-backed RPCs, with no external publisher or LLM calls.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_coverage_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/private/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], { encoding: 'utf8', env })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${quote(JSON.stringify(value))}::jsonb`;
const fails = (statement, pattern) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const users = [randomUUID(), randomUUID()];
const input = (url, body) => ({
  type: 'url', content: url, title: 'client title', channel: 'web', capture: {
    contract_version: 2, capture_epoch: 1, client_event_uuid: randomUUID(), captured_at: '2026-09-20T01:00:00Z',
    capture_timezone: 'America/Los_Angeles', intent: 'manual',
    ...(body === undefined ? {} : { supplied_body: { format: 'markdown', text: body, coverage: 'full_page' } }),
  },
});
const normalized = value => parseCapture(value, { now: new Date('2026-09-20T02:00:00Z') });
const capture = (value, user = users[0]) => JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_capture(${quote(user)}::uuid,${json(normalized(value))},'manual');`));

// Named-argument RPC shim over psql so the REAL worker modules run unchanged.
const literal = value => value === null || value === undefined ? 'null'
  : typeof value === 'number' ? String(value) : typeof value === 'boolean' ? String(value)
  : typeof value === 'object' ? json(value)
  : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? `${quote(value)}::uuid` : quote(value);
const rpcSql = (name, params = {}) => `SET ROLE service_role; SELECT to_json(public.${name}(${Object.entries(params).map(([key, value]) => `${key} => ${literal(value)}`).join(',')}));`;
const rpc = async (name, params) => {
  try { return { data: JSON.parse(sql(rpcSql(name, params))), error: null }; }
  catch { return { data: null, error: { message: 'rpc failed' } }; }
};
const rpcNow = (name, params) => JSON.parse(sql(rpcSql(name, params)));
const rpcFails = (name, params, pattern = /SCORE_LEASE_LOST/) => fails(rpcSql(name, params), pattern);
const claim = (size = 5, seconds = 60) => rpcNow('knowledge_coverage_jobs_claim', { p_batch_size: size, p_lease_seconds: seconds });
const fence = job => ({ p_job_id: job.job_id, p_lease_token: job.lease_token });
const row = (table,id) => JSON.parse(sql(`SELECT row_to_json(r) FROM ${table} r WHERE id=${quote(id)}`));
const count = (table,where='true') => Number(sql(`SELECT count(*) FROM ${table} WHERE ${where}`));
const cancelAll = () => sql(`UPDATE knowledge_job SET state='cancelled',lease_token=null,lease_until=null WHERE state IN ('ready','leased','retry_wait')`);
const expire = job => sql(`UPDATE knowledge_job SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${quote(job.job_id)}`);
const complete = (job,result) => rpcNow('knowledge_coverage_job_complete',{...fence(job),p_result:result});
const badComplete = (job,result,pattern=/INVALID_SCORE_SNAPSHOT/) => rpcFails('knowledge_coverage_job_complete',{...fence(job),p_result:result},pattern);
const setGate = (user,on) => sql(`INSERT INTO knowledge_capture_account(user_id,coverage_enabled) VALUES(${quote(user)},${on}) ON CONFLICT(user_id) DO UPDATE SET coverage_enabled=excluded.coverage_enabled`);
const reconcile = (user=users[0],after=null,limit=5) => rpcNow('knowledge_coverage_reconcile',{p_user:user,p_after:after,p_limit:limit});
const fixture = (patch={}, user=users[0], item=null) => {
  const id=item || randomUUID();
  if (!item) sql(`INSERT INTO content_item(id,canonical_id,user_id,title_norm) VALUES('${id}','${id}','${user}','mutable title')`);
  const r={id:randomUUID(),user_id:user,item_id:id,body_text:'技术研究与实验证据。'.repeat(100),format:'markdown',language:'zh',domain:'technology',extraction_state:'complete',extractor_version:'fixture',source_metadata:{original_title:'原始标题',content_kind:'original',article_format:'longform'},...patch};
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,language,domain,extraction_state,extractor_version,source_metadata)
    VALUES('${r.id}','${user}','${id}',${quote(r.body_text)},'${hashBody(r.body_text)}',${quote(r.format)},${literal(r.language)},${literal(r.domain)},${quote(r.extraction_state)},'fixture',${json(r.source_metadata)});
    UPDATE content_item SET current_revision_id='${r.id}' WHERE id='${id}'`);
  return r;
};
const migration='../../../supabase/migrations/20260921060000_knowledge_coverage_jobs.sql';
const statusCheck = "CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'synced'::text, 'failed'::text, 'waiting_for_body'::text])))";
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  assert.equal(sql('SHOW server_encoding'), 'UTF8');
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES (${quote(users[0])}),(${quote(users[1])});
    CREATE TABLE saved_urls(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),url text NOT NULL UNIQUE,user_id uuid NOT NULL,
      created_at timestamptz DEFAULT now(),obsidian_path text,title text,content text,source_type text,channel text,tags text[],author text);
    CREATE TABLE articles_queue(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),title text NOT NULL,content text NOT NULL,
      folder text NOT NULL,filename text NOT NULL,user_id uuid NOT NULL,source_url text,status text DEFAULT 'pending',
      tags text[],input_type text CHECK(input_type IN ('article','note_clip')),channel text,retry_count integer DEFAULT 0,
      CONSTRAINT articles_queue_status_check ${statusCheck});`);
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const name of ['20260913160000_knowledge_foundation.sql', '20260913161000_knowledge_reader_commands.sql', '20260913162000_knowledge_score_jobs.sql',
    '20260913163000_knowledge_activity.sql', '20260913163500_knowledge_revision_hash_guard.sql', '20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  sql(file('../../../supabase/migrations/20260913165000_knowledge_capture.sql'));

  sql(file('../../../supabase/migrations/20260920150000_knowledge_extraction_jobs.sql'));
  sql(file(migration)); sql(file(migration));
  assert.equal(sql(`SELECT column_default FROM information_schema.columns WHERE table_name='knowledge_capture_account' AND column_name='coverage_enabled'`),'false');
  for (const role of ['anon','authenticated']) {
    const names=JSON.parse(sql(`SELECT jsonb_agg(p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'knowledge_coverage_%'`));
    for(const name of names) assert.equal(sql(`SELECT has_function_privilege('${role}',${quote(name)},'EXECUTE')`),'f');
    fails(`SET ROLE ${role}; SELECT knowledge_coverage_reconcile('${users[0]}')`,/permission denied/);
  }
  const historical=fixture(); const foreign=fixture({},users[1]);
  assert.equal(count('knowledge_job'),0); assert.equal(reconcile().enabled,false); assert.equal(claim().length,0);
  setGate(users[0],true);
  assert.equal(reconcile().enqueued,1); assert.equal(reconcile().enqueued,0);
  assert.equal(count('knowledge_job',`user_id='${users[1]}'`),0);
  // v2 defaults still enqueue and the unchanged real worker can consume them.
  sql(`INSERT INTO knowledge_job(user_id,item_id,revision_id,kind,dedupe_key) VALUES('${users[0]}','${historical.item_id}','${historical.id}','score','legacy-v2')`);
  assert.deepEqual(await runScoreBatch({rpc}),{claimed:1,succeeded:1,failed:0});
  assert.equal(count('knowledge_job',`score_recipe='pa-article-quality-3' AND state='ready'`),1);
  const job=claim()[0];
  assert.equal(row('knowledge_job',job.job_id).revision_id,historical.id);
  rpcFails('knowledge_score_job_input',fence(job),/SCORE_LEASE_LOST/);
  rpcFails('knowledge_score_job_complete',{...fence(job),p_result:scoreArticleRevision(historical)},/SCORE_LEASE_LOST/);
  sql(`UPDATE content_item SET title_norm='changed UI title' WHERE id='${historical.item_id}'`);
  const result=scoreAvailableArticleRevision(historical);
  const invalid=[...['revision_id','body_hash','title_hash','domain','language','format','engine_hash','config_hash','engine_version','config_version','adapter_version','normalization_version','language_coverage','category_match','quality_basis','applicability','scoring_state','reason_code'].map(k=>({...result,[k]:'wrong'})),
    {...result,score:111},{...result,score:'80'},{...result,level:'S'},{...result,max_score:100},
    {...result,coverage_limitations:['unverified_content']},{...result,fast_rejected:true},{...result,profile:'finance'},
    {...result,user_id:users[1]},{...result,details:null},{...result,details:{}},
    {...result,details:{...result.details,depth:{...result.details.depth,chars:1}}},
    {...result,details:{...result.details,data_indicators:{score:10,max:10,count:0}}},
    {...result,details:{...result.details,research_value:{score:30,max:30,tiers:{}}}},
    {...result,details:{...result.details,extra:{score:0,max:0}}},
    Object.fromEntries(Object.entries(result).filter(([k])=>k!=='language'))];
  for(const bad of invalid) badComplete(job,bad);
  assert.equal(count('knowledge_rule_score'),1); // only v2
  // Gate disabling fences an in-flight lease and leaves work durable for re-enable.
  setGate(users[0],false); badComplete(job,result,/SCORE_LEASE_LOST/); assert.equal(claim().length,0);
  setGate(users[0],true);
  assert.deepEqual(complete(job,result),result); assert.deepEqual(complete(job,result),result);
  badComplete(job,{...result,score:110});
  assert.equal(count('knowledge_rule_score',`revision_id='${historical.id}'`),2);
  assert.deepEqual(row('knowledge_rule_score',sql(`SELECT id FROM knowledge_rule_score WHERE normalization_version='original-utf8-identity-1'`)).result_snapshot,scoreArticleRevision(historical));
  // Automatic pointer publication, two owners, real worker, exact available text.
  setGate(users[1],true); const partial=fixture({language:'en',domain:'unknown',extraction_state:'partial',source_metadata:{}});
  const other=fixture({language:'ja'},users[1]);
  // The load-control default leases one job per execution slot. Both owners
  // must still be processed, across two batches, without preleasing the queue.
  assert.deepEqual(await runCoverageBatch({rpc}),{claimed:1,succeeded:1,failed:0});
  assert.equal(count('knowledge_rule_score',`revision_id IN ('${partial.id}','${other.id}')`),1);
  assert.deepEqual(await runCoverageBatch({rpc}),{claimed:1,succeeded:1,failed:0});
  for(const r of [partial,other]) assert.deepEqual(JSON.parse(sql(`SELECT result_snapshot FROM knowledge_rule_score WHERE revision_id='${r.id}'`)),scoreAvailableArticleRevision(r));
  // Full pinned profiles, fuzzy ordering, fast rejection, bodylessness and malformed metadata.
  const cases=[...['finance','biopharma','technology','socio-political','linguistics','mindset','Clinical tech','AI','unknown',null].map(domain=>({domain})),
    {body_text:'short'}, {body_text:'😀'.repeat(110)}, {body_text:''},{body_text:'\uFEFF\u2000 \n'},
    {source_metadata:{original_title:'早报',content_kind:'original'}},
    ...['summary','translation','link_only','placeholder','unknown'].map(content_kind=>({source_metadata:{content_kind}})),
    {extraction_state:'link_only'}, {format:'html'}, {source_metadata:{content_kind:42}},
    {source_metadata:{original_title:42}},{source_metadata:{article_format:{}}},{source_metadata:{article_format:'podcast'}},
    {source_metadata:{original_title:null,content_kind:null}},{extraction_state:'failed'},{extraction_state:'blocked'}];
  for(const patch of cases){
    const r=fixture(patch); const j=claim()[0]; const expected=scoreAvailableArticleRevision(r);
    assert.deepEqual(complete(j,expected),expected);
    if(expected.score===null) assert.equal(sql(`SELECT score IS NULL AND level IS NULL FROM knowledge_rule_score WHERE revision_id='${r.id}'`),'t');
  }
  // Real capture SQL publishes unverified revisions; duplicates do not fan out jobs.
  const capInput=input('https://coverage.synthetic.test/article','Available English text. '.repeat(60));
  const captured=capture(capInput); const capItem=captured.canonical.content_item_id;
  const jobsBefore=count('knowledge_job'); capture(capInput); assert.equal(count('knowledge_job'),jobsBefore);
  assert.equal(count('knowledge_job',`item_id='${capItem}' AND score_recipe='pa-article-quality-3'`),1);
  assert.equal((await runCoverageBatch({rpc})).succeeded,1);
  const noBody=capture(input('https://coverage.synthetic.test/no-body'));
  assert.equal(noBody.canonical.revision_id,null);
  assert.equal(count('knowledge_job',`item_id='${noBody.canonical.content_item_id}' AND score_recipe='pa-article-quality-3'`),0);
  assert.equal(count('knowledge_rule_score',`revision_id IN (SELECT id FROM knowledge_content_revision WHERE item_id='${noBody.canonical.content_item_id}')`),0);
  // The existing extraction worker publishes a new pointer and queues BOTH recipes.
  // A synthetic static transport supplies HTML; no DNS/network request is made.
  sql(`UPDATE knowledge_job SET state='cancelled',lease_token=null,lease_until=null WHERE kind='extract'`);
  const extractUrl='https://coverage.example-fixture.com/extracted';
  const extractedCapture=capture(input(extractUrl));
  const html='<html lang="zh-CN"><head><title>合成技术研究</title></head><body><article>'+Array.from({length:7},()=>'<p>'+ '技术研究与方法论，包含实验证据和数据。'.repeat(30)+'</p>').join('')+'</article></body></html>';
  const transport=createStaticTransport({[extractUrl]:{body:html}});
  const extract=url=>extractPublicArticle(url,{transport,lookup:(_host,_options,cb)=>cb(null,[{address:'93.184.216.34',family:4}])});
  assert.equal((await runExtractBatch({rpc,extract,domain:'technology'})).complete,1);
  const extracted=row('content_item',extractedCapture.canonical.content_item_id);
  assert.ok(extracted.current_revision_id);
  assert.equal(count('knowledge_job',`revision_id='${extracted.current_revision_id}' AND kind='score'`),2);
  assert.equal((await runScoreBatch({rpc})).succeeded,1); assert.equal((await runCoverageBatch({rpc})).succeeded,1);
  // Stale current revision and removed item cannot commit, including receipt replay.
  const stale=fixture(); const staleJob=claim()[0]; const fresh=fixture({body_text:'New revision body. '.repeat(80)},users[0],stale.item_id);
  badComplete(staleJob,scoreAvailableArticleRevision(stale),/SCORE_LEASE_LOST/);
  expire(staleJob); const freshJob=claim()[0]; assert.equal(row('knowledge_job',staleJob.job_id).state,'cancelled');
  assert.equal(row('knowledge_job',freshJob.job_id).revision_id,fresh.id); complete(freshJob,scoreAvailableArticleRevision(fresh));
  sql(`UPDATE content_item SET removed_at=now() WHERE id='${fresh.item_id}'`);
  badComplete(freshJob,scoreAvailableArticleRevision(fresh),/SCORE_LEASE_LOST/);
  const removed=fixture(); const removedJob=claim()[0]; sql(`UPDATE content_item SET removed_at=now() WHERE id='${removed.item_id}'`);
  badComplete(removedJob,scoreAvailableArticleRevision(removed),/SCORE_LEASE_LOST/); expire(removedJob); claim();
  assert.equal(row('knowledge_job',removedJob.job_id).state,'cancelled');
  sql(`UPDATE content_item SET removed_at=null WHERE id='${removed.item_id}'`); assert.equal(claim()[0].job_id,removedJob.job_id); cancelAll();
  // Duplicate recipe jobs converge on a single exact stored score; no overwrite.
  const dup=fixture(); const dupJob=claim()[0]; complete(dupJob,scoreAvailableArticleRevision(dup));
  sql(`INSERT INTO knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,score_recipe) VALUES('${users[0]}','${dup.item_id}','${dup.id}','score','duplicate-fixture','pa-article-quality-3')`);
  const dupAgain=claim()[0]; complete(dupAgain,scoreAvailableArticleRevision(dup));
  assert.equal(count('knowledge_rule_score',`revision_id='${dup.id}'`),1);
  fails(`UPDATE knowledge_content_revision SET body_text='changed' WHERE id='${dup.id}'`,/immutable/);
  // Retry, replacement lease and terminal attempt bound.
  const retry=fixture(); const old=claim()[0]; expire(old); const newer=claim()[0]; assert.notEqual(old.lease_token,newer.lease_token);
  for(const fn of ['input','renew','fail']) rpcFails('knowledge_coverage_job_'+fn,fence(old),/SCORE_LEASE_LOST/);
  badComplete(old,scoreAvailableArticleRevision(retry),/SCORE_LEASE_LOST/);
  rpcNow('knowledge_coverage_job_fail',{...fence(newer),p_error_code:'SECRET'}); assert.equal(row('knowledge_job',newer.job_id).error_code,'SCORE_WORKER_FAILED');
  assert.equal(claim().length,0);
  for(let attempt=3;attempt<=5;attempt++){
    sql(`UPDATE knowledge_job SET next_run_at=now()-interval '1 second' WHERE id='${newer.job_id}'`);
    const j=claim()[0]; rpcNow('knowledge_coverage_job_fail',fence(j)); assert.equal(row('knowledge_job',j.job_id).state,attempt===5?'dead':'retry_wait');
  }
  let deadCursor=null,deadSeen=0;
  do { const page=await reconcileCoverage({rpc,userId:users[0],after:deadCursor});deadSeen+=page.dead_jobs;deadCursor=page.next_cursor; } while(deadCursor);
  assert.equal(deadSeen,1,'bounded sweep must report exhausted jobs, not imply full coverage');
  cancelAll(); // The sweep may revive unrelated cancelled current-revision fixtures.
  // Foreign owner/revision injection is blocked by composite FKs.
  fails(`INSERT INTO knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,score_recipe) VALUES('${users[0]}','${foreign.item_id}','${foreign.id}','score','foreign','pa-article-quality-3')`,/foreign key/);
  assert.equal(rpcNow('knowledge_coverage_enqueue',{p_user:users[0],p_item:foreign.item_id}),false);
  fails(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version)
    VALUES('${randomUUID()}','${users[0]}','${historical.item_id}','body','spoofed','text','partial','fixture')`,/knowledge_revision_body_hash_matches/);
  // A real removal transaction winning the item lock fences a waiting commit.
  const racing=fixture(); const racingJob=claim()[0];
  assert.equal(row('knowledge_job',racingJob.job_id).revision_id,racing.id);
  const remover=parallelSql(`BEGIN; SELECT id FROM content_item WHERE id='${racing.item_id}' FOR UPDATE;
    SELECT pg_sleep(1); UPDATE content_item SET removed_at=now() WHERE id='${racing.item_id}'; COMMIT;`);
  for(let i=0;i<100;i++){
    if(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname='${database}' AND wait_event='PgSleep'`)==='1') break;
    await new Promise(resolve=>setTimeout(resolve,10)); if(i===99) assert.fail('remover did not acquire item lock');
  }
  await assert.rejects(parallelSql(rpcSql('knowledge_coverage_job_complete',{...fence(racingJob),p_result:scoreAvailableArticleRevision(racing)})),/SCORE_LEASE_LOST/);
  await remover; assert.equal(count('knowledge_rule_score',`revision_id='${racing.id}'`),0); cancelAll();
  // Historical keyset sweep has a hard five-row bound and never touches another owner.
  setGate(users[0],false); const history=Array.from({length:9},()=>fixture({extraction_state:'partial'})); setGate(users[0],true);
  let cursor=null; let pages=0; do {
    const sweep=await reconcileCoverage({rpc,userId:users[0],after:cursor,limit:500}); assert.ok(sweep.scanned<=5);
    cursor=sweep.next_cursor; pages++; assert.ok(pages<100);
  } while(cursor);
  for(const r of history) assert.equal(count('knowledge_job',`revision_id='${r.id}' AND score_recipe='pa-article-quality-3'`),1);
  cancelAll();
  // Two concurrent claimers use SKIP LOCKED; no duplicate job/fence.
  for(let i=0;i<8;i++) fixture();
  const claimed=(await Promise.all([parallelSql(rpcSql('knowledge_coverage_jobs_claim',{p_batch_size:500})),parallelSql(rpcSql('knowledge_coverage_jobs_claim',{p_batch_size:500}))])).map(JSON.parse);
  assert.ok(claimed.every(a=>a.length<=5)); assert.equal(new Set(claimed.flat().map(j=>j.job_id)).size,8);
  cancelAll();
  // Expiry during final writes must roll back both score and receipt.
  const slow=fixture(); let slowJob=claim()[0];
  for(const table of ['knowledge_rule_score','knowledge_job']){
    sql(`CREATE FUNCTION test_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.2); RETURN NEW; END $$;
      CREATE TRIGGER test_delay BEFORE ${table==='knowledge_job'?'UPDATE':'INSERT'} ON ${table} FOR EACH ROW ${table==='knowledge_job'?"WHEN (NEW.state='succeeded')":''} EXECUTE FUNCTION test_delay()`);
    rpcNow('knowledge_coverage_job_renew',{...fence(slowJob),p_lease_seconds:1}); badComplete(slowJob,scoreAvailableArticleRevision(slow),/SCORE_LEASE_LOST/);
    assert.equal(count('knowledge_rule_score',`revision_id='${slow.id}'`),0); assert.equal(row('knowledge_job',slowJob.job_id).state,'leased');
    sql(`DROP TRIGGER test_delay ON ${table}; DROP FUNCTION test_delay()`); slowJob=claim()[0];
  }
  complete(slowJob,scoreAvailableArticleRevision(slow));
  console.log(JSON.stringify({passed:true,database:'disposable-local',cases:cases.length,checks:['migration replay','default off and gate fencing','v2 real worker compatibility','v3 recipe isolation','two owners','all profiles and partial/foreign text','malformed metadata/result spoofing','actual body/title hashes','automatic capture and duplicate','bodyless null','stale/removed revision','historical keyset bounds','retry and lease fencing','concurrent claims','atomic expiry rollback']}));
} catch(error){
  console.error(error.stderr?.toString() || error.stack); process.exitCode=1;
} finally {
  if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
}
