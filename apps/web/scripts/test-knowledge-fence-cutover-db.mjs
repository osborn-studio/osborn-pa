import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-knowledge-lifecycle-convert-db). No application
// environment, credentials or production database. All articles are synthetic.
// Proves ops/knowledge-fence/{plan,cutover}.sql (knowledge loop item 6): the read-only plan pins every
// row; the cutover reconciles and activates in one transaction, rehearses with a rollback, refuses any
// drift from the plan, keeps receipts, and leaves other accounts untouched.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_fence_cutover_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const ops = name => fileURLToPath(new URL(`../../../ops/knowledge-fence/${name}`, import.meta.url));
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const runFile = (name, vars) => execFileSync('psql', [...args(database), ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]), '-f', ops(name)],
  { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const plan = (who, duplicates = []) => JSON.parse(runFile('plan.sql', { user: who, duplicates: JSON.stringify(duplicates) }));
const cutover = (p, apply = false) => runFile('cutover.sql', { plan: JSON.stringify(p), ...(apply ? { apply: 1 } : {}) });
const refuses = (p, pattern) => {
  let failure; try { cutover(p, true); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected the cutover to refuse'); assert.match(String(failure.stderr || failure.message), pattern);
};
const user = randomUUID(), other = randomUUID();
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
    '20260921010000_knowledge_legacy_write_fence.sql', '20261008090000_knowledge_legacy_cutover_receipt.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file('../../../supabase/migrations/20261008090000_knowledge_legacy_cutover_receipt.sql'));

  const save = (who, url, title = 'Title') => {
    const saved = randomUUID();
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content,tags) VALUES(${q(saved)},${q(who)},${q(url)},${q(title)},'Synthetic 原文 ${saved}','{a,b}')`);
    return saved;
  };
  const importRow = (who, saved, url) => {
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    const epoch = sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}),1)`);
    assert.equal(JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(who)},${q(saved)},${q(fingerprint)},${q(url)},${epoch})`)).ok, true);
    return saved;
  };
  const fixture = (who, url = `https://synthetic.test/${randomUUID()}`) => importRow(who, save(who, url), url);
  const queue = (who, status, canonical = null) => {
    const id = randomUUID();
    sql(`INSERT INTO articles_queue(id,user_id,status,title,content,folder,filename,canonical_item_id)
      VALUES(${q(id)},${q(who)},${q(status)},'Queued','Body','00-inbox','queued.md',${canonical ? q(canonical) : 'NULL'})`);
    return id;
  };
  const state = () => JSON.parse(sql(`SET timezone='UTC'; SELECT json_build_object(
    'policies', (SELECT count(*) FROM knowledge_legacy_write_policies),
    'saved', (SELECT count(*) FROM saved_urls), 'queue', (SELECT count(*) FROM articles_queue),
    'receipts', (SELECT count(*) FROM knowledge_legacy_cutover_receipt),
    'hashes', (SELECT md5(string_agg(source_hash, ',' ORDER BY saved_url_id)) FROM knowledge_legacy_import))`));

  // Imported before the additive bridge columns existed -> fingerprint drift on those columns only.
  const twinUrl = 'https://x.test/status/1?s=20';
  const twin = fixture(user, twinUrl);
  const bridgeRows = [twin, fixture(user), fixture(user), fixture(user)];
  const readRow = bridgeRows[1];
  const otherRow = fixture(other);
  sql(`ALTER TABLE saved_urls ADD COLUMN bridge_revision bigint NOT NULL DEFAULT 0, ADD COLUMN bridge_withdrawn_at timestamptz`);
  const sameRow = fixture(user); // imported after the columns: no drift
  sql(`UPDATE saved_urls SET read_at = '2026-09-24 21:05:43+00', bridge_revision = 1 WHERE id = ${q(readRow)}`);
  const duplicate = save(user, 'https://x.test/status/1', 'Title');
  const legacyQueue = [queue(user, 'pending'), queue(user, 'failed'), queue(user, 'failed')];
  const keptQueue = queue(user, 'synced');
  const otherQueue = queue(other, 'pending');

  // Plan: blockers until the duplicate is approved; then exactly the expected sets.
  const unapproved = plan(user);
  assert.deepEqual(unapproved.blockers.unimported, [duplicate]);
  refuses(unapproved, /CUTOVER_PLAN_HAS_BLOCKERS/);
  assert.deepEqual(plan(user, [twin]).blockers.duplicate_invalid, [twin]);
  const p = plan(user, [duplicate]);
  assert.deepEqual(Object.values(p.blockers).flat(), []);
  assert.equal(p.already_active, false);
  assert.equal(p.epoch, 1);
  assert.deepEqual(p.duplicates.map(d => [d.id, d.twin]), [[duplicate, twin]]);
  assert.deepEqual(p.queue.map(row => row.id), [...legacyQueue].sort());
  assert.ok(p.queue.every(row => /^[0-9a-f]{64}$/.test(row.hash)));
  assert.deepEqual(p.rebaseline_bridge, bridgeRows.filter(id => id !== readRow).sort());
  assert.deepEqual(p.rebaseline_read.map(r => r.id), [readRow]);
  assert.equal(p.counts.fingerprint_same, 1);

  // Rehearsal: runs everything including activation, then rolls back.
  const before = state();
  const rehearsal = cutover(p);
  assert.match(rehearsal, /CUTOVER_REHEARSED_ROLLED_BACK/);
  assert.deepEqual(JSON.parse(rehearsal.split('\n').find(line => line.startsWith('{'))), {
    user, epoch: 1, deleted_duplicates: 1, deleted_queue: 3, rebaselined_bridge: 3, rebaselined_read: 1, unchanged: 1, fence_active: true });
  assert.deepEqual(state(), before);

  // Any drift after the plan refuses and changes nothing.
  sql(`UPDATE saved_urls SET title = 'Edited' WHERE id = ${q(bridgeRows[2])}`);
  refuses(p, /CUTOVER_UNEXPECTED_DRIFT/);
  sql(`UPDATE saved_urls SET title = 'Title' WHERE id = ${q(bridgeRows[2])}`);
  sql(`UPDATE saved_urls SET read_at = '2026-10-01 00:00:00+00' WHERE id = ${q(readRow)}`);
  refuses(p, /CUTOVER_PLAN_MISMATCH: rebaseline_read/);
  sql(`UPDATE saved_urls SET read_at = '2026-09-24 21:05:43+00' WHERE id = ${q(readRow)}`);
  const late = queue(user, 'pending');
  refuses(p, /CUTOVER_PLAN_MISMATCH: queue/);
  sql(`DELETE FROM articles_queue WHERE id = ${q(late)}`);
  // A reviewed queue row that changes (e.g. a retry flips pending -> failed) is no longer the approved row.
  sql(`UPDATE articles_queue SET status = 'failed', retry_count = 1 WHERE id = ${q(legacyQueue[0])}`);
  refuses(p, /CUTOVER_QUEUE_ROW_CHANGED/);
  sql(`UPDATE articles_queue SET status = 'pending', retry_count = 0 WHERE id = ${q(legacyQueue[0])}`);
  sql(`UPDATE saved_urls SET tags = '{a,c}' WHERE id = ${q(duplicate)}`);
  refuses(p, /CUTOVER_DUPLICATE_CHANGED/);
  sql(`UPDATE saved_urls SET tags = '{a,b}' WHERE id = ${q(duplicate)}`);
  // A cascading reference (found through the catalog) would silently delete user data: refuse.
  sql(`CREATE TABLE public.synthetic_note(saved_id uuid NOT NULL REFERENCES public.saved_urls(id) ON DELETE CASCADE)`);
  sql(`INSERT INTO public.synthetic_note VALUES(${q(duplicate)})`);
  refuses(p, /CUTOVER_DUPLICATE_REFERENCED: .* via synthetic_note\.saved_id/);
  sql(`DELETE FROM public.synthetic_note`);
  refuses({ ...p, epoch: 2 }, /CUTOVER_EPOCH_CHANGED/);
  refuses({ ...p, version: 'v0' }, /CUTOVER_PLAN_INVALID/);
  assert.deepEqual(state(), before);

  // Apply: one transaction; the fence is active and enforcing.
  assert.match(cutover(p, true), /CUTOVER_COMMITTED/);
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_write_policies WHERE user_id = ${q(user)} AND activated_capture_epoch = 1`), '1');
  let refused; try { sql(`UPDATE saved_urls SET title = 'x' WHERE id = ${q(sameRow)}`); } catch (error) { refused = error; }
  assert.match(String(refused?.stderr), /KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  assert.equal(sql(`SELECT count(*) FROM saved_urls WHERE id = ${q(duplicate)}`), '0');
  assert.equal(sql(`SELECT deleted_row->>'url' FROM knowledge_legacy_cutover_receipt WHERE subject_id = ${q(duplicate)} AND action = 'delete_duplicate_save'`), 'https://x.test/status/1');
  assert.equal(sql(`SELECT count(*) FROM articles_queue WHERE id IN (${legacyQueue.map(q).join(',')})`), '0');
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_cutover_receipt WHERE action = 'delete_legacy_queue' AND deleted_row->>'status' IN ('pending','failed')`), '3');
  assert.equal(sql(`SELECT count(*) FROM articles_queue WHERE id IN (${q(keptQueue)},${q(otherQueue)})`), '2');
  assert.equal(sql(`SELECT string_agg(action || ':' || count, ',' ORDER BY action) FROM (SELECT action, count(*) FROM knowledge_legacy_cutover_receipt GROUP BY action) x`),
    'delete_duplicate_save:1,delete_legacy_queue:3,rebaseline_bridge_columns:3,rebaseline_read_state:1');
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_cutover_receipt r JOIN knowledge_legacy_import m ON m.saved_url_id = r.subject_id
    WHERE r.action LIKE 'rebaseline_%' AND (r.new_hash <> m.source_hash OR r.previous_hash = r.new_hash)`), '0');
  // Other account: fence inactive, fingerprint untouched (still drifted), rows writable.
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_write_policies WHERE user_id = ${q(other)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_cutover_receipt WHERE user_id = ${q(other)}`), '0');
  sql(`UPDATE saved_urls SET title = 'still legacy-writable' WHERE id = ${q(otherRow)}`);

  // Second run refuses; receipts are private; the rollback refuses while receipts exist.
  refuses(p, /CUTOVER_ALREADY_ACTIVE/);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    let denied; try { sql(`SET ROLE ${role}; SELECT count(*) FROM public.knowledge_legacy_cutover_receipt`); } catch (error) { denied = error; }
    assert.match(String(denied?.stderr), /permission denied/);
  }
  let blocked; try { sql(file('../../../supabase/rollbacks/20261008090000_knowledge_legacy_cutover_receipt.sql')); } catch (error) { blocked = error; }
  assert.match(String(blocked?.stderr), /KNOWLEDGE_CUTOVER_RECEIPTS_PRESENT/);
  console.log('PASS: fence cutover plans read-only, rehearses with rollback, refuses drift, applies atomically with receipts and leaves other accounts untouched.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
