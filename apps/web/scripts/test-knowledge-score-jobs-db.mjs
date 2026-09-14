import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { hashBody, scoreArticleRevision } from '../app/api/lib/knowledge/article-quality/index.js';

// This harness cannot accept a URL, alternate host/port, existing database or
// libpq service configuration. Every fixture and migration is disposable/local.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1')
  || (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3';
env.PGCLIENTENCODING = 'UTF8';
const db = `pa_score_test_${randomUUID().replaceAll('-', '')}`;
const args = database => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', database];
const call = (database, input) => execFileSync('psql', args(database), { input, encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(db, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(db), '-c', input], { encoding: 'utf8', env })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${quote(JSON.stringify(value))}::jsonb`;
const frozenOriginalTitle = revision => typeof revision?.source_metadata?.original_title === 'string'
  ? revision.source_metadata.original_title : '';
const fails = (statement, expected = /SCORE_LEASE_LOST/) => {
  let error;
  try { sql(statement); } catch (caught) { error = caught; }
  assert.ok(error, 'SQL unexpectedly succeeded');
  assert.match(String(error.stderr || error.message), expected);
};
const users = [randomUUID(), randomUUID()];
const itemIds = [randomUUID(), randomUUID()];
const revisionIds = [randomUUID(), randomUUID()];
const revisions = users.map((user_id, i) => ({ id: revisionIds[i], user_id, item_id: itemIds[i],
  body_text: '技术研究与实验证据。'.repeat(100), format: 'markdown', language: 'zh', domain: 'technology',
  extraction_state: 'complete', extractor_version: 'local-test',
  source_metadata: { content_kind: 'original', article_format: 'longform', ...(i ? {} : { original_title: '原始标题' }) },
}));
const enqueue = (i = 0, kind = 'score', revision = revisionIds[i]) => {
  const id = randomUUID();
  sql(`INSERT INTO public.knowledge_job(id,user_id,item_id,revision_id,kind,dedupe_key)
    VALUES('${id}','${users[i]}','${itemIds[i]}',${revision ? quote(revision) : 'null'},'${kind}','${id}')`);
  return id;
};
const claimSql = (size = 5, seconds = 60) => `SET ROLE service_role; SELECT public.knowledge_score_jobs_claim(${size},${seconds});`;
const claim = (size = 5, seconds = 60) => JSON.parse(sql(claimSql(size, seconds)));
const fenced = (fn, job, extra = '') => `SET ROLE service_role; SELECT public.knowledge_score_job_${fn}('${job.job_id}','${job.lease_token}'${extra});`;
const complete = (job, result) => fenced('complete', job, `,${json(result)}`);
const expire = job => sql(`UPDATE public.knowledge_job SET lease_until=clock_timestamp()-interval '1 second' WHERE id='${job.job_id}'`);
const cancelAll = () => sql(`UPDATE public.knowledge_job SET state='cancelled',lease_token=null,lease_until=null WHERE state IN ('ready','leased','retry_wait')`);
const state = id => sql(`SELECT state FROM public.knowledge_job WHERE id='${id}'`);
const migrationPath = '../../../supabase/migrations/20260913162000_knowledge_score_jobs.sql';
const rollbackPath = '../../../supabase/rollbacks/20260913162000_knowledge_score_jobs.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  assert.equal(sql('SHOW server_encoding'), 'UTF8');
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES('${users[0]}'),('${users[1]}');`);
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  sql(file('../../../supabase/migrations/20260913160000_knowledge_foundation.sql'));
  // Confirm the foundation itself does not install the score worker RPC.
  if (!sql(`SELECT to_regprocedure('public.knowledge_score_jobs_claim(integer,integer)')`)) {
    console.log('Baseline: score RPC absent; applying the scoped migration next.');
  }
  sql(file(migrationPath)); sql(file(migrationPath));
  sql(file(rollbackPath)); sql(file(migrationPath));
  for (const r of revisions) {
    sql(`INSERT INTO public.content_item(id,canonical_id,user_id,title_norm) VALUES('${r.item_id}','${r.item_id}','${r.user_id}','mutable title');
      INSERT INTO public.knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,language,domain,extraction_state,extractor_version,source_metadata)
      VALUES('${r.id}','${r.user_id}','${r.item_id}',${quote(r.body_text)},'${hashBody(r.body_text)}','${r.format}','${r.language}','${r.domain}','${r.extraction_state}','local-test',${json(r.source_metadata)});
      UPDATE public.content_item SET current_revision_id='${r.id}' WHERE id='${r.item_id}';`);
  }
  const originals = sql('SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.knowledge_content_revision r');
  fails(`INSERT INTO public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key) VALUES('${users[0]}','${itemIds[1]}','${revisionIds[1]}','score','cross-user')`, /foreign key/);
  fails(`INSERT INTO public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key) VALUES('${users[0]}','${itemIds[0]}','${revisionIds[1]}','score','cross-revision')`, /foreign key/);
  for (const role of ['anon', 'authenticated']) {
    // All RPCs, including the internal lock helper, must have no PUBLIC execute.
    const names = JSON.parse(sql(`SELECT jsonb_agg(p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'knowledge_score_%'`));
    for (const name of names) assert.equal(sql(`SELECT has_function_privilege('${role}',${quote(name)},'EXECUTE')`), 'f');
    fails(`SET ROLE ${role}; SELECT public.knowledge_score_jobs_claim()`, /permission denied/);
  }
  const a = enqueue(0); const b = enqueue(1); const extraction = enqueue(0, 'extract');
  const jobs = claim(); assert.equal(jobs.length, 2); assert.equal(state(extraction), 'ready');
  for (const job of jobs) {
    const r = JSON.parse(sql(fenced('input', job)));
    assert.equal(r.id, job.job_id === a ? revisionIds[0] : revisionIds[1]);
    assert.equal(r.user_id, job.job_id === a ? users[0] : users[1]);
  }
  fails(fenced('input', { ...jobs[0], lease_token: jobs[1].lease_token }));
  fails(fenced('input', { ...jobs[0], job_id: extraction }));
  const job = jobs.find(j => j.job_id === a);
  const result = scoreArticleRevision(revisions[0]);
  assert.equal(result.adapter_version, 'pa-article-quality-2');
  const invalidSnapshots = [
    { ...result, body_hash: 'wrong' }, { ...result, revision_id: revisionIds[1] },
    ...['domain','language','format','title_hash','engine_version','engine_hash','config_version','config_hash','adapter_version','normalization_version'].map(key => ({ ...result, [key]: 'wrong' })),
    { ...result, score: 111 }, { ...result, score: '80' }, { ...result, max_score: 100 },
    { ...result, level: 'wrong' }, { ...result, applicability: 'not_applicable' },
    { ...result, details: null }, { ...result, fast_rejected: null },
    { ...result, user_id: users[1] }, { ...result, item_id: itemIds[1] },
    Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'language')),
  ];
  for (const invalid of invalidSnapshots) {
    fails(complete(job, invalid), /INVALID_SCORE_SNAPSHOT/);
    assert.equal(state(a), 'leased'); assert.equal(sql('SELECT count(*) FROM public.knowledge_rule_score'), '0');
  }
  // Force a failure after the score INSERT to prove both writes roll back.
  sql(`CREATE FUNCTION public.test_reject_completion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.state='succeeded' THEN RAISE EXCEPTION 'INJECTED_COMPLETION_FAILURE'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER test_reject_completion BEFORE UPDATE ON public.knowledge_job
      FOR EACH ROW EXECUTE FUNCTION public.test_reject_completion();`);
  fails(complete(job, result), /INJECTED_COMPLETION_FAILURE/);
  assert.equal(state(a), 'leased'); assert.equal(sql('SELECT count(*) FROM public.knowledge_rule_score'), '0');
  sql('DROP TRIGGER test_reject_completion ON public.knowledge_job; DROP FUNCTION public.test_reject_completion()');
  // Expiry while executing INSERT or the final job UPDATE must roll back both
  // writes. The UPDATE trigger catches checks made only before a slow write.
  for (const table of ['knowledge_rule_score', 'knowledge_job']) {
    sql(`CREATE FUNCTION public.test_delay_completion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      PERFORM pg_sleep(1.2); RETURN NEW; END $$;
      CREATE TRIGGER test_delay_completion BEFORE ${table === 'knowledge_job' ? 'UPDATE' : 'INSERT'} ON public.${table}
        FOR EACH ROW ${table === 'knowledge_job' ? "WHEN (NEW.state='succeeded')" : ''}
        EXECUTE FUNCTION public.test_delay_completion();`);
    sql(fenced('renew', job, ',1'));
    fails(complete(job, result));
    assert.equal(state(a), 'leased');
    assert.equal(sql('SELECT count(*) FROM public.knowledge_rule_score'), '0');
    sql(`DROP TRIGGER test_delay_completion ON public.${table}; DROP FUNCTION public.test_delay_completion()`);
    // Test-only deadline reset retains the same fence; production recovery is
    // tested separately below and always issues a new UUID.
    sql(`UPDATE public.knowledge_job SET lease_until=clock_timestamp()+interval '60 seconds' WHERE id='${a}'`);
  }
  // An item title edit cannot change score identity; the original title is frozen.
  sql(`UPDATE public.content_item SET title_norm='标题后来被修改' WHERE id='${itemIds[0]}'`);
  assert.equal(sql(fenced('renew', job, ',500')), 't');
  assert.equal(sql(`SELECT lease_until<=clock_timestamp()+interval '60 seconds' FROM public.knowledge_job WHERE id='${a}'`), 't');
  const stored = JSON.parse(sql(complete(job, result))); assert.deepEqual(stored, result);
  assert.equal(state(a), 'succeeded'); assert.deepEqual(JSON.parse(sql(complete(job, result))), result);
  fails(complete({ ...job, lease_token: randomUUID() }, result));
  fails(fenced('input', job));
  assert.deepEqual(JSON.parse(sql(`SELECT result_snapshot FROM public.knowledge_rule_score WHERE user_id='${users[0]}'`)), result);
  assert.equal(sql(`SELECT score::text||':'||level FROM public.knowledge_rule_score WHERE user_id='${users[0]}'`), `${result.score}:${result.level}`);
  sql(`UPDATE public.knowledge_job SET score_completed_until=clock_timestamp()-interval '1 second' WHERE id='${a}'`);
  fails(complete(job, result));
  const second = jobs.find(j => j.job_id === b);
  assert.deepEqual(JSON.parse(sql(complete(second, scoreArticleRevision(revisions[1])))), scoreArticleRevision(revisions[1]));
  fails(file(rollbackPath), /nonempty/);
  cancelAll();
  // A locked first row must be skipped, not waited on. Separate real sessions.
  const lockedId = enqueue(); const unlockedId = enqueue(1);
  const locker = parallelSql(`BEGIN; SELECT id FROM public.knowledge_job WHERE id='${lockedId}' FOR UPDATE; SELECT pg_sleep(1); COMMIT;`);
  // Observe the lock holder's actual pg_sleep state, rather than assuming startup timing.
  for (let i = 0; i < 100; i++) {
    if (sql(`SELECT count(*) FROM pg_stat_activity WHERE datname='${db}' AND wait_event='PgSleep'`) === '1') break;
    await new Promise(resolve => setTimeout(resolve, 10));
    if (i === 99) assert.fail('Lock holder did not become ready');
  }
  const skipped = JSON.parse(await parallelSql(`SET statement_timeout='500ms'; ${claimSql(1)}`));
  assert.equal(skipped[0].job_id, unlockedId); await locker; cancelAll();
  // Ten simultaneous claimers cannot receive the same job/token.
  for (let i = 0; i < 20; i++) enqueue(i % 2);
  const claims = (await Promise.all(Array.from({ length: 10 }, () => parallelSql(claimSql(500,500))))).map(JSON.parse);
  assert.ok(claims.every(batch => batch.length <= 5));
  const all = claims.flat(); assert.equal(all.length, 20);
  assert.equal(new Set(all.map(j => j.job_id)).size, 20); assert.equal(new Set(all.map(j => j.lease_token)).size, 20);
  assert.equal(sql(`SELECT bool_and(lease_until > clock_timestamp() AND lease_until <= clock_timestamp()+interval '60 seconds') FROM public.knowledge_job WHERE state='leased'`), 't');
  cancelAll();
  // Invalid/no-revision score targets are retired without claiming extraction.
  const missingId = enqueue(0, 'score', null); assert.equal(claim().length, 0); assert.equal(state(missingId), 'cancelled');
  const unsupportedId = enqueue(); sql(`UPDATE public.knowledge_job SET payload_version=2 WHERE id='${unsupportedId}'`);
  assert.equal(claim().length, 0); assert.equal(state(unsupportedId), 'dead');
  const retryId = enqueue(); const old = claim(1)[0]; expire(old);
  for (const fn of ['input','renew','fail']) fails(fenced(fn, old));
  fails(complete(old, result));
  const fresh = claim(1)[0]; assert.equal(fresh.job_id, retryId); assert.notEqual(fresh.lease_token, old.lease_token);
  for (const fn of ['input','renew','fail']) fails(fenced(fn, old));
  fails(complete(old, result));
  sql(fenced('fail', fresh, `,'arbitrary private text'`)); assert.equal(state(retryId), 'retry_wait');
  assert.equal(sql(`SELECT error_code FROM public.knowledge_job WHERE id='${retryId}'`), 'SCORE_WORKER_FAILED');
  assert.equal(sql(`SELECT next_run_at BETWEEN clock_timestamp()+interval '239 seconds' AND clock_timestamp()+interval '360 seconds' FROM public.knowledge_job WHERE id='${retryId}'`), 't');
  assert.equal(claim().length, 0);
  for (let attempt = 3; attempt <= 5; attempt++) {
    sql(`UPDATE public.knowledge_job SET next_run_at=clock_timestamp()-interval '1 second' WHERE id='${retryId}'`);
    const current = claim(1)[0]; sql(fenced('fail', current));
    assert.equal(state(retryId), attempt === 5 ? 'dead' : 'retry_wait');
    const [minimum, maximum] = attempt === 3 ? [1440,2160] : [5760,7200];
    assert.equal(sql(`SELECT next_run_at BETWEEN clock_timestamp()+make_interval(secs=>${minimum}-1)
      AND clock_timestamp()+make_interval(secs=>${maximum}) FROM public.knowledge_job WHERE id='${retryId}'`), 't');
  }
  assert.equal(claim().length, 0);
  const expiredId = enqueue(); const terminal = claim(1)[0];
  sql(`UPDATE public.knowledge_job SET attempts=5 WHERE id='${expiredId}'`); expire(terminal);
  assert.equal(claim().length, 0); assert.equal(state(expiredId), 'dead');
  // New immutable fixtures cover fast rejection and each non-applicable gate.
  const cases = [
    { source_metadata: { ...revisions[0].source_metadata, original_title: '早报' } },
    { body_text: '短文' }, { extraction_state: 'partial' },
    { source_metadata: {} }, { body_text: '\uFEFF\u2000 \n' },
    { language: 'en' }, { language: null }, { domain: null }, { domain: 'unknown' },
    { format: 'transcript' }, { source_metadata: { content_kind: 'original' } },
    { source_metadata: { ...revisions[0].source_metadata, original_title: 42 } },
    ...[null, true, {}, ['早报']].map(original_title => ({ source_metadata: { ...revisions[0].source_metadata, original_title } })),
  ];
  for (const patch of cases) {
    const r = { ...revisions[0], ...patch, id: randomUUID() };
    sql(`INSERT INTO public.knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,language,domain,extraction_state,extractor_version,source_metadata)
      VALUES('${r.id}','${r.user_id}','${r.item_id}',${quote(r.body_text)},'${hashBody(r.body_text)}',${quote(r.format)},
        ${r.language === null ? 'null' : quote(r.language)},${r.domain === null ? 'null' : quote(r.domain)},${quote(r.extraction_state)},'local-test',${json(r.source_metadata)})`);
    const fixtureId = enqueue(0, 'score', r.id); const fixtureJob = claim(1)[0]; assert.equal(fixtureJob.job_id, fixtureId);
    const snapshot = scoreArticleRevision(r);
    assert.equal(snapshot.title_hash, hashBody(frozenOriginalTitle(r)));
    assert.deepEqual(JSON.parse(sql(complete(fixtureJob, snapshot))), snapshot);
    if (snapshot.applicability === 'not_applicable') {
      assert.equal(sql(`SELECT score IS NULL AND level IS NULL FROM public.knowledge_rule_score WHERE revision_id='${r.id}'`), 't');
    }
  }
  // Duplicate jobs share one exact score without overwriting any metadata.
  const duplicateId = enqueue(); const duplicateJob = claim(1)[0];
  assert.deepEqual(JSON.parse(sql(complete(duplicateJob, result))), result); assert.equal(state(duplicateId), 'succeeded');
  assert.equal(sql(`SELECT count(*) FROM public.knowledge_rule_score WHERE revision_id='${revisionIds[0]}'`), '1');
  const conflictId = enqueue(); const conflictJob = claim(1)[0];
  fails(complete(conflictJob, { ...result, details: { changed: true } }), /SCORE_RESULT_CONFLICT/);
  assert.equal(state(conflictId), 'leased'); cancelAll();
  // The immutable stored body_hash must itself agree with the original bytes.
  const badRevision = randomUUID();
  sql(`INSERT INTO public.knowledge_content_revision SELECT '${badRevision}',user_id,item_id,body_text,'incorrect',format,language,domain,
    extraction_state,extractor_version,source_metadata,created_at FROM public.knowledge_content_revision WHERE id='${revisionIds[0]}'`);
  enqueue(0, 'score', badRevision); const badJob = claim(1)[0];
  fails(complete(badJob, scoreArticleRevision({ ...revisions[0], id: badRevision })), /INVALID_SCORE_SNAPSHOT/);
  cancelAll();
  const removedId = enqueue(); const removed = claim(1)[0];
  sql(`UPDATE public.content_item SET removed_at=clock_timestamp() WHERE id='${itemIds[0]}'`);
  for (const fn of ['input','renew','fail']) fails(fenced(fn, removed));
  fails(complete(removed, result)); fails(complete(duplicateJob, result)); expire(removed); claim(); assert.equal(state(removedId), 'cancelled');
  assert.equal(sql(`SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.knowledge_content_revision r WHERE id IN ('${revisionIds[0]}','${revisionIds[1]}')`), originals);
  console.log(JSON.stringify({ passed: true, database: 'disposable-local', checks: [
    'migration replay and empty rollback','service-role-only RPCs','two-user ownership',
    'score-only claims','SKIP LOCKED','10 concurrent claimers','batch/lease caps',
    'snapshot identity and shape rejection with atomic rollback','expiry during INSERT and UPDATE',
    'UTF8 template0 database','original title identity including non-string metadata',
    'all metadata and scalar persistence','idempotent completion','expired/superseded fencing',
    'retry backoff and dead limit','removed item cancellation','immutable revisions',
  ] }));
} catch (error) {
  if (!created) console.error('LOCAL_POSTGRES_UNAVAILABLE: real DB validation did not run; parent osstack verifier must run this harness on 127.0.0.1:55439.');
  throw error;
} finally {
  if (created) call('postgres', `DROP DATABASE ${db} WITH (FORCE)`);
}
