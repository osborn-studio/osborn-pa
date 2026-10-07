import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-brain-machine-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves knowledge_lifecycle_convert (knowledge loop item 6): the Reader actionize lifecycle works
// under an active legacy write fence through one exact permit, idempotently and owner-scoped.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_lifecycle_convert_test_${randomUUID().replaceAll('-', '')}`;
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
const migration = '../../../supabase/migrations/20261007160000_knowledge_lifecycle_convert.sql';
const rollback = '../../../supabase/rollbacks/20261007160000_knowledge_lifecycle_convert.sql';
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
  const convertSql = (saved, corpus, who = user, role = 'service_role') =>
    `SET ROLE ${role}; SELECT public.knowledge_lifecycle_convert(${q(who)}::uuid, ${q(saved)}::uuid, ${corpus});`;
  const convert = (saved, corpus, who) => JSON.parse(sql(convertSql(saved, corpus, who)));
  const row = saved => JSON.parse(sql(`SELECT json_build_object('action_state',action_state,'corpus_state',corpus_state,'actionized_at',actionized_at,'title',title) FROM saved_urls WHERE id=${q(saved)}`));
  function fixture(who = user) {
    const saved = randomUUID(), url = `https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'Title','Synthetic 原文')`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    const epoch = sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}),1)`);
    assert.equal(JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(who)},${q(saved)},${q(fingerprint)},${q(url)},${epoch})`)).ok, true);
    return saved;
  }
  for (const role of ['anon', 'authenticated']) fails(convertSql(randomUUID(), false, user, role));
  // Pre-fence behaviour on the other account (a changed row would block this account's activation:
  // the fence refuses to activate over rows changed since import).
  const a = fixture(other), b = fixture(), foreign = fixture();

  // Without a fence: marks converted; add_to_corpus also sets corpus ready; replays change nothing.
  let r = convert(a, false, other);
  assert.equal(r.ok, true); assert.equal(r.changed, true);
  const first = row(a);
  assert.deepEqual([first.action_state, first.corpus_state], ['converted', 'pending']);
  assert.deepEqual(convert(a, false, other).changed, false);
  r = convert(a, true, other);
  assert.equal(r.changed, true);
  assert.deepEqual([row(a).corpus_state, row(a).actionized_at], ['ready', first.actionized_at], 'first conversion time is kept');
  assert.equal(convert(a, true, other).changed, false);
  assert.deepEqual(convert(randomUUID(), false, other), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(convert(foreign, false, other), { ok: false, code: 'NOT_FOUND' }, 'owner-scoped');
  fails(`SET ROLE service_role; SELECT public.knowledge_lifecycle_convert(null, ${q(a)}::uuid, false)`, /INVALID_INPUT/);

  // Under an active fence: the permitted command works, direct writes are refused, other columns stay.
  sql(`INSERT INTO knowledge_legacy_write_policies(user_id,activated_capture_epoch) SELECT ${q(user)},capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}`);
  fails(`UPDATE saved_urls SET action_state='converted' WHERE id=${q(b)}`, /KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const before = JSON.parse(sql(`SELECT to_jsonb(s) FROM saved_urls s WHERE id=${q(b)}`));
  r = convert(b, true);
  assert.equal(r.ok, true); assert.equal(r.changed, true);
  const after = JSON.parse(sql(`SELECT to_jsonb(s) FROM saved_urls s WHERE id=${q(b)}`));
  assert.deepEqual([after.action_state, after.corpus_state], ['converted', 'ready']);
  const unchanged = obj => { const { action_state, corpus_state, actionized_at, bridge_revision, ...rest } = obj; return rest; };
  assert.deepEqual(unchanged(after), unchanged(before), 'only the lifecycle columns change');
  assert.equal(convert(b, true).changed, false);
  assert.equal(sql('SELECT count(*) FROM knowledge_fence_private.write_context'), '0', 'no permit is left behind');

  sql(file(rollback));
  fails(convertSql(a, false), /does not exist/);
  console.log('PASS: knowledge_lifecycle_convert works under an active fence through one exact permit, idempotent, owner-scoped, service-only.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
