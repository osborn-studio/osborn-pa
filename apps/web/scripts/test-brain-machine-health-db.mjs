import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-brain-machine-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves brain_machine_health (PA-side stall alert) counts only live waiting work, reports the
// latest runtime activity, is owner-scoped, exposes no content and is service-only.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_machine_health_test_${randomUUID().replaceAll('-', '')}`;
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
const migration = '../../../supabase/migrations/20261006120000_brain_machine_health.sql';
const rollback = '../../../supabase/rollbacks/20261006120000_brain_machine_health.sql';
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
  const healthSql = (who = user, role = 'service_role') => `SET ROLE ${role}; SELECT public.brain_machine_health(${q(who)}::uuid);`;
  const health = (who) => JSON.parse(sql(healthSql(who)));
  function fixture(who = user, body = 'Synthetic 原文') {
    const saved = randomUUID(), url = `https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'Title',${q(body)})`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    const epoch = sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}),1)`);
    assert.equal(JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(who)},${q(saved)},${q(fingerprint)},${q(url)},${epoch})`)).ok, true);
    const source = access('source', { saved_id: saved }, who);
    return access('enqueue', { authorization_id: randomUUID(), saved_id: saved, pins: source.pins, model: 'deepseek-flash', authorize_external_processing: true }, who).job.id;
  }
  for (const role of ['anon', 'authenticated']) fails(healthSql(user, role));
  fails(`SET ROLE service_role; SELECT public.brain_machine_health(NULL)`, /INVALID_INPUT/);

  let h = health();
  assert.equal(h.waiting, 0); assert.equal(h.oldest_waiting_at, null); assert.equal(h.last_activity_at, null);

  const a = fixture(), b = fixture(), c = fixture(), d = fixture(), foreign = fixture(other);
  sql(`UPDATE brain_machine_private.job SET authorized_at=clock_timestamp()-interval '9 hours' WHERE id=${q(a)}`);
  sql(`UPDATE brain_machine_private.job SET state='revoked', revoked_at=clock_timestamp() WHERE id=${q(c)}`);
  sql(`UPDATE brain_machine_private.job SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=${q(d)}`);
  h = health();
  assert.equal(h.waiting, 2, 'pending a and b; revoked and expired work is not waiting; other users excluded');
  assert.ok(Date.parse(h.oldest_waiting_at) < Date.now() - 8 * 3600e3, 'oldest waiting is the 9-hour-old job');
  assert.equal(h.last_activity_at, null, 'no claim, start or result yet');

  sql(`UPDATE brain_machine_private.job SET state='claimed', claimed_at=clock_timestamp()-interval '2 hours' WHERE id=${q(b)}`);
  h = health();
  assert.equal(h.waiting, 2, 'claimed work still waits');
  assert.ok(Math.abs(Date.parse(h.last_activity_at) - (Date.now() - 2 * 3600e3)) < 60e3, 'claim counts as activity');
  sql(`INSERT INTO brain_machine_private.execution(job_id,execution_id,started_at) VALUES(${q(b)},${q(randomUUID())},clock_timestamp()-interval '1 hour')`);
  sql(`INSERT INTO brain_machine_private.result(job_id,payload,digest,created_at) VALUES(${q(b)},'{"summary":"private summary"}'::jsonb,repeat('a',64),clock_timestamp()-interval '30 minutes')`);
  sql(`UPDATE brain_machine_private.job SET state='published' WHERE id=${q(b)}`);
  h = health();
  assert.equal(h.waiting, 1);
  assert.ok(Math.abs(Date.parse(h.last_activity_at) - (Date.now() - 30 * 60e3)) < 60e3, 'latest of claim, start and result');
  assert.equal(JSON.stringify(h).includes('private summary'), false, 'no content leaves the database');
  assert.equal(health(other).waiting, 1, 'owner-scoped');
  assert.ok(foreign);

  sql(file(rollback));
  fails(healthSql(), /does not exist/);
  console.log('PASS: brain_machine_health counts live waiting work and runtime activity, owner-scoped, content-free, service-only.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
