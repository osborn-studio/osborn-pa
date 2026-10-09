import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-brain-machine-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves knowledge_reading_outcome (knowledge loop item 9): before-reading labels are immutable and
// snapshot the visible Brain verdict; after-reading outcomes are editable with validated flags;
// owner-scoped, service-only, reversible.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_reading_outcome_test_${randomUUID().replaceAll('-', '')}`;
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
const migration = '../../../supabase/migrations/20261008130000_knowledge_reading_outcome.sql';
const minRead = '../../../supabase/migrations/20261009100000_knowledge_reading_min_read.sql';
const rollback = '../../../supabase/rollbacks/20261008130000_knowledge_reading_outcome.sql';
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
  sql(file('../../../supabase/migrations/20260928130000_brain_machine_article_status.sql'));
  sql(file(migration)); sql(file(migration)); sql(file(minRead)); sql(file(minRead));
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
  const outcomeSql = (action, input, who = user, role = 'service_role') =>
    `SET ROLE ${role}; SELECT public.knowledge_reading_outcome(${q(who)}::uuid, ${q(action)}, ${q(JSON.stringify(input))}::jsonb);`;
  const outcome = (action, input, who) => JSON.parse(sql(outcomeSql(action, input, who)));
  for (const role of ['anon', 'authenticated']) fails(outcomeSql('get', { saved_id: randomUUID() }, user, role));
  fails(`SET ROLE service_role; SELECT count(*) FROM public.knowledge_reading_outcome`);

  // A published analysis: the before label snapshots exactly what the badge shows.
  const analysed = fixture(); publish(analysed.job, 'read', [3, 2, 2, 1, 3, 2, null, 2]);
  let r = outcome('get', { saved_id: analysed.saved });
  assert.deepEqual(r, { ok: true, outcome: null, counts: { before: 0, after: 0, paired_blind: 0 } });
  r = outcome('before', { saved_id: analysed.saved, label: 'skim', blind: true });
  assert.equal(r.ok, true);
  assert.equal(r.outcome.before_label, 'skim');
  assert.equal(r.outcome.before_blind, true);
  assert.deepEqual(r.counts, { before: 1, after: 0, paired_blind: 0 });
  const snap = JSON.parse(sql(`SELECT before_verdict FROM knowledge_reading_outcome WHERE saved_id=${q(analysed.saved)}`));
  assert.deepEqual(snap, { state: 'published', conclusion: 'read', values: [3, 2, 2, 1, 3, 2, null, 2] });
  // Immutable: a second before label is refused and changes nothing.
  assert.deepEqual(outcome('before', { saved_id: analysed.saved, label: 'worth_reading', blind: false }), { ok: false, code: 'OUTCOME_BEFORE_IMMUTABLE' });
  assert.equal(sql(`SELECT before_label FROM knowledge_reading_outcome WHERE saved_id=${q(analysed.saved)}`), 'skim');

  // After: editable, flags deduplicated and validated, verdict snapshotted again.
  r = outcome('after', { saved_id: analysed.saved, label: 'not_useful', flags: [] });
  assert.equal(r.outcome.after_label, 'not_useful');
  r = outcome('after', { saved_id: analysed.saved, label: 'useful', flags: ['action_taken', 'changed_view', 'action_taken'] });
  assert.deepEqual([r.outcome.after_label, r.outcome.after_flags], ['useful', ['action_taken', 'changed_view']]);
  // Within a minute of the before label the pair is recorded but does not count (item 9 follow-up).
  assert.deepEqual(r.counts, { before: 1, after: 1, paired_blind: 0 });
  sql(`UPDATE knowledge_reading_outcome SET before_at = before_at - interval '2 minutes' WHERE saved_id=${q(analysed.saved)}`);
  r = outcome('after', { saved_id: analysed.saved, label: 'useful', flags: ['action_taken', 'changed_view'] });
  assert.deepEqual(r.counts, { before: 1, after: 1, paired_blind: 1 });
  assert.equal(sql(`SELECT after_verdict->>'conclusion' FROM knowledge_reading_outcome WHERE saved_id=${q(analysed.saved)}`), 'read');
  for (const bad of [{ label: 'great', flags: [] }, { label: 'useful', flags: ['liked'] }, { label: 'useful', flags: 'x' }]) {
    fails(outcomeSql('after', { saved_id: analysed.saved, ...bad }), /INVALID_INPUT/);
  }
  for (const bad of [{ label: 'maybe', blind: true }, { label: 'skim' }, { label: 'skim', blind: 'yes' }]) {
    fails(outcomeSql('before', { saved_id: analysed.saved, ...bad }), /INVALID_INPUT/);
  }

  // Queued but unpublished: the snapshot records the state without a conclusion.
  const queued = fixture();
  outcome('before', { saved_id: queued.saved, label: 'worth_reading', blind: false });
  assert.deepEqual(JSON.parse(sql(`SELECT before_verdict FROM knowledge_reading_outcome WHERE saved_id=${q(queued.saved)}`)),
    { state: 'pending', conclusion: null, values: null });
  // Never analysed: no snapshot at all.
  const plain = randomUUID();
  sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(plain)},${q(user)},${q('https://synthetic.test/' + plain)},'Plain','Body')`);
  outcome('before', { saved_id: plain, label: 'skip', blind: true });
  assert.equal(sql(`SELECT before_verdict IS NULL FROM knowledge_reading_outcome WHERE saved_id=${q(plain)}`), 't');
  // An after label first forbids a later (retroactive) before label.
  const late = fixture();
  outcome('after', { saved_id: late.saved, label: 'neutral', flags: [] });
  assert.deepEqual(outcome('before', { saved_id: late.saved, label: 'skip', blind: true }), { ok: false, code: 'OUTCOME_BEFORE_IMMUTABLE' });

  // Owner scope and missing articles.
  const foreign = fixture(other);
  assert.deepEqual(outcome('before', { saved_id: foreign.saved, label: 'skip', blind: true }), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(outcome('get', { saved_id: randomUUID() }), { ok: false, code: 'NOT_FOUND' });
  fails(outcomeSql('get', { saved_id: 'nope' }), /INVALID_INPUT/);
  fails(outcomeSql('drop', {}), /INVALID_INPUT/);

  // List for the report: labels and snapshots only, newest first, own rows only.
  const list = outcome('list', {});
  assert.equal(list.length, 4);
  assert.ok(list.every(x => !('summary' in x) && !('title' in x)));
  assert.deepEqual(outcome('list', {}, other), []);

  // Deleting the article removes its outcome.
  sql(`DELETE FROM knowledge_reading_outcome WHERE saved_id=${q(late.saved)}`);
  sql(file(rollback));
  fails(outcomeSql('get', { saved_id: analysed.saved }), /does not exist/);
  console.log('PASS: knowledge_reading_outcome keeps before labels immutable with verdict snapshots, after outcomes editable and validated, owner-scoped and service-only.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
