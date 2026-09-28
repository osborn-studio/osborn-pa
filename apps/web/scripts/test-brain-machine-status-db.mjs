import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-brain-machine-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves brain_machine_article_status (Reader list badges) shows only what `load` would show:
// the latest job per article, results only while the job is live and its pins match the source.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_machine_status_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], { encoding: 'utf8', env })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern = /permission denied/) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const access = (action, input, who = user) =>
  JSON.parse(sql(`SET ROLE service_role; SELECT public.brain_machine_access(${q(who)},${q(action)},${q(JSON.stringify(input))});`));
const user = randomUUID(), other = randomUUID();
const migration = '../../../supabase/migrations/20260928130000_brain_machine_article_status.sql';
const rollback = '../../../supabase/rollbacks/20260928130000_brain_machine_article_status.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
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
  for (const name of ['20260913160000_knowledge_foundation.sql', '20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql', '20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql', '20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  for (const name of ['20260913164500_knowledge_queue_status.sql', '20260913165000_knowledge_capture.sql',
    '20260920150000_knowledge_extraction_jobs.sql', '20260920160000_knowledge_legacy_backfill.sql',
    '20260920170000_knowledge_legacy_capture.sql', '20260921000000_knowledge_materialization.sql',
    '20260921010000_knowledge_legacy_write_fence.sql', '20260923180000_brain_machine_analysis.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file(migration)); sql(file(migration));
  const statusSql = (ids, who = user, role = 'service_role') =>
    `SET ROLE ${role}; SELECT public.brain_machine_article_status(${q(who)}::uuid, ARRAY[${ids.map(i => `${q(i)}::uuid`).join(',')}]::uuid[]);`;
  const status = (ids, who) => Object.fromEntries(JSON.parse(sql(statusSql(ids, who))).map(r => [r.saved_id, r]));
  function fixture(who = user, body = 'Synthetic 原文') {
    const saved = randomUUID(), url = `https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'Title',${q(body)})`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    const epoch = sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}),1)`);
    assert.equal(JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(who)},${q(saved)},${q(fingerprint)},${q(url)},${epoch})`)).ok, true);
    const source = access('source', { saved_id: saved }, who);
    const job = access('enqueue', { authorization_id: randomUUID(), saved_id: saved, pins: source.pins, model: 'deepseek-flash', authorize_external_processing: true }, who).job;
    return { saved, job: job.id };
  }
  const payload = (conclusion, values) => JSON.stringify({ conclusion, summary: 'private summary', dimensions: values.map((value, i) => ({ id: `d${i}`, value })) });
  const publish = (job, conclusion, values) => {
    sql(`INSERT INTO brain_machine_private.result(job_id,payload,digest) VALUES(${q(job)},${q(payload(conclusion, values))}::jsonb,repeat('a',64))`);
    sql(`UPDATE brain_machine_private.job SET state='published' WHERE id=${q(job)}`);
  };
  for (const role of ['anon', 'authenticated']) fails(statusSql([randomUUID()], user, role));

  const a = fixture(), b = fixture(), c = fixture(), d = fixture(), foreign = fixture(other);
  const unknown = randomUUID();
  let s = status([a.saved, b.saved, unknown]);
  assert.deepEqual(s[a.saved], { saved_id: a.saved, state: 'pending', conclusion: null, values: null });
  assert.equal(s[unknown], undefined, 'articles without a job are absent');

  publish(a.job, 'read', [3, 2, 2, 3, 2, 1, 2, null]);
  s = status([a.saved]);
  assert.deepEqual(s[a.saved], { saved_id: a.saved, state: 'published', conclusion: 'read', values: [3, 2, 2, 3, 2, 1, 2, null] });
  assert.equal(JSON.stringify(s).includes('private summary'), false, 'only the score inputs leave the database');

  publish(b.job, 'defer', [1, 1, 1, 1, 1, 1, 1, 1]);
  sql(`UPDATE brain_machine_private.job SET state='revoked', revoked_at=now() WHERE id=${q(b.job)}`);
  sql(`UPDATE brain_machine_private.job SET state='held' WHERE id=${q(c.job)}`);
  publish(d.job, 'read', [3, 3, 3, 3, 3, 3, 3, 3]);
  sql(`UPDATE content_item SET removed_at=now() WHERE saved_url_id=${q(d.saved)}`);
  s = status([b.saved, c.saved, d.saved]);
  assert.deepEqual(s[b.saved], { saved_id: b.saved, state: 'revoked', conclusion: null, values: null });
  assert.deepEqual(s[c.saved], { saved_id: c.saved, state: 'held', conclusion: null, values: null });
  assert.deepEqual(s[d.saved], { saved_id: d.saved, state: 'stale', conclusion: null, values: null }, 'a changed or removed source hides the result');

  // An unclaimed job past its expiry can no longer run: shown as stopped, not in progress.
  const x = fixture();
  sql(`UPDATE brain_machine_private.job SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=${q(x.job)}`);
  assert.deepEqual(status([x.saved])[x.saved], { saved_id: x.saved, state: 'held', conclusion: null, values: null });
  assert.equal(sql(`SELECT state FROM brain_machine_private.job WHERE id=${q(x.job)}`), 'pending', 'projection only; the reader writes nothing');

  // A changed legacy body with unchanged revision ids is rejected by load, so no score either.
  const e = fixture();
  publish(e.job, 'read', [3, 3, 3, 3, 3, 3, 3, 3]);
  assert.equal(status([e.saved])[e.saved].state, 'published');
  sql(`UPDATE saved_urls SET content='edited after publication' WHERE id=${q(e.saved)}`);
  assert.deepEqual(status([e.saved])[e.saved], { saved_id: e.saved, state: 'stale', conclusion: null, values: null });

  // Re-authorizing after a hold: the latest job wins.
  sql(`UPDATE content_item SET removed_at=null WHERE saved_url_id=${q(d.saved)}`);
  const again = access('enqueue', { authorization_id: randomUUID(), saved_id: c.saved, pins: access('source', { saved_id: c.saved }).pins, model: 'deepseek-flash', authorize_external_processing: true }).job;
  assert.equal(status([c.saved])[c.saved].state, 'pending');
  assert.notEqual(again.id, c.job);

  assert.equal(status([foreign.saved])[foreign.saved], undefined, 'owner-scoped');
  assert.equal(status([foreign.saved], other)[foreign.saved].state, 'pending');
  assert.deepEqual(JSON.parse(sql(statusSql([]))), []);
  fails(statusSql(Array.from({ length: 101 }, () => randomUUID())), /INVALID_INPUT/);

  sql(file(rollback));
  fails(statusSql([a.saved]), /does not exist/);
  console.log('PASS: article status mirrors load visibility (latest job, live + matching pins only), is owner-scoped, bounded and service-only.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
