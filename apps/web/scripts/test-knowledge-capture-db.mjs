import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';

// Hard-wired disposable local target; libpq environment cannot redirect it.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_capture_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/private/tmp/${database}.no-pgpass`; // Absent disposable path; never consult private ~/.pgpass.
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${quote(JSON.stringify(value))}::jsonb`;
const fails = (statement, pattern) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const users = [randomUUID(), randomUUID()];
const input = (url = 'https://example.com/concurrent', intent = 'manual', body) => ({
  type: 'url', content: url, title: 'Same client title', channel: 'web', capture: {
    contract_version: 2, capture_epoch: 1, client_event_uuid: randomUUID(), captured_at: '2026-09-13T01:00:00Z',
    capture_timezone: 'America/Los_Angeles', intent,
    ...(body === undefined ? {} : { supplied_body: { format: 'markdown', text: body, coverage: 'full_page' } }),
  },
});
const normalized = value => parseCapture(value, { now: new Date('2026-09-13T02:00:00Z') });
const command = (value, user = users[0], origin = 'manual') =>
  `SET ROLE service_role; SELECT public.knowledge_capture(${quote(user)}::uuid,${json(value)},${quote(origin)});`;
const capture = (value, user, origin) => JSON.parse(sql(command(normalized(value), user, origin)));
const counts = () => JSON.parse(sql(`SELECT json_build_object(
  'accounts',(SELECT count(*) FROM knowledge_capture_account), 'items',(SELECT count(*) FROM content_item),
  'aliases',(SELECT count(*) FROM knowledge_identity_alias), 'revisions',(SELECT count(*) FROM knowledge_content_revision),
  'receipts',(SELECT count(*) FROM knowledge_capture_receipt), 'events',(SELECT count(*) FROM knowledge_collection_event),
  'jobs',(SELECT count(*) FROM knowledge_job), 'saved',(SELECT count(*) FROM saved_urls), 'queue',(SELECT count(*) FROM articles_queue))`));
const migration = '../../../supabase/migrations/20260913165000_knowledge_capture.sql';
const rollback = '../../../supabase/rollbacks/20260913165000_knowledge_capture.sql';
const statusMigration = '../../../supabase/migrations/20260913164500_knowledge_queue_status.sql';
const statusRollback = '../../../supabase/rollbacks/20260913164500_knowledge_queue_status.sql';
// Exact schema-only production evidence supplied by the parent; no live schema/env reads.
const legacyStatusCheck = "CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'synced'::text, 'failed'::text])))";
const expandedStatusCheck = "CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'synced'::text, 'failed'::text, 'waiting_for_body'::text])))";
const developmentOptIn = "SET osborn.capture_allow_unconstrained_status = 'on';\n";
const statusDefinition = () => sql(`SELECT pg_get_constraintdef(oid,false) FROM pg_constraint
  WHERE conrelid='articles_queue'::regclass AND conname='articles_queue_status_check'`);
const queueRows = () => sql('SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY id),\'[]\'::jsonb) FROM articles_queue q');
const schemaSnapshot = () => sql(`SELECT jsonb_build_object(
  'columns',(SELECT jsonb_agg(to_jsonb(a) ORDER BY attrelid,attnum) FROM pg_attribute a
    WHERE attrelid IN ('articles_queue'::regclass,'content_item'::regclass)),
  'constraints',(SELECT jsonb_agg(to_jsonb(c) ORDER BY oid) FROM pg_constraint c WHERE conrelid='articles_queue'::regclass),
  'owner_acl',(SELECT jsonb_build_array(relowner,relacl,relrowsecurity,relforcerowsecurity) FROM pg_class WHERE oid='articles_queue'::regclass),
  'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY oid) FROM pg_policy p WHERE polrelid='articles_queue'::regclass),
  'rpc',to_regprocedure('public.knowledge_capture(uuid,jsonb,text)')::text,
  'rows',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q))`);
const refusesWithoutMutation = (path, pattern, prefix = '') => {
  const before = schemaSnapshot();
  fails(prefix + file(path), pattern);
  assert.equal(schemaSnapshot(), before, `${path} refusal must leave schema, ownership and rows intact`);
};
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
      created_at timestamptz DEFAULT now(),obsidian_path text,title text,content text,source_type text,channel text,tags text[],
      corpus_state text DEFAULT 'pending',action_state text DEFAULT 'pending',review_priority integer DEFAULT 50);
    CREATE TABLE articles_queue(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),title text NOT NULL,content text NOT NULL,
      folder text NOT NULL,filename text NOT NULL,user_id uuid NOT NULL,source_url text,status text DEFAULT 'pending',
      tags text[],input_type text CHECK(input_type IN ('article','note_clip')),channel text,retry_count integer DEFAULT 0,
      CONSTRAINT articles_queue_status_check ${legacyStatusCheck});`);
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  sql(file('../../../supabase/migrations/20260913160000_knowledge_foundation.sql'));
  // Exercise the combined foundation stack, not just capture in isolation.
  for (const migrationFile of [
    '20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql',
    '20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql',
    '20260913164000_knowledge_read_policy.sql',
  ]) sql(file('../../../supabase/migrations/' + migrationFile));
  // The real 0018 establishes per-user arbitration; P09 never guesses/drops global constraints.
  refusesWithoutMutation(migration, /CAPTURE_SCHEMA_PREFLIGHT/);
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  const fixtureIds = Array.from({ length: 5 }, () => randomUUID());
  for (const [i, state] of ['pending','processing','synced','failed',null].entries()) {
    sql(`INSERT INTO articles_queue(id,user_id,title,content,folder,filename,status,input_type)
      VALUES (${quote(fixtureIds[i])},${quote(users[i % 2])},'legacy','body','inbox','legacy-${i}.md',
        ${state === null ? 'NULL' : quote(state)},'article')`);
  }
  assert.equal(statusDefinition(), legacyStatusCheck);
  refusesWithoutMutation(migration, /CAPTURE_SCHEMA_PREFLIGHT/); // audited four-state form is still too old
  refusesWithoutMutation(migration, /CAPTURE_SCHEMA_PREFLIGHT/, developmentOptIn);
  const legacyRows = queueRows();
  const unrelatedCheck = sql("SELECT oid::text || ':' || pg_get_constraintdef(oid,false) FROM pg_constraint WHERE conrelid='articles_queue'::regclass AND conname='articles_queue_input_type_check'");
  // Differing name/shape/validation, an additional status CHECK, or non-text type
  // must refuse before dropping even the known safeguard. Opt-in never bypasses these.
  const unsupportedChecks = [
    `ADD CONSTRAINT renamed_status ${legacyStatusCheck}`,
    "ADD CONSTRAINT articles_queue_status_check CHECK(status IN ('pending','processing','synced','failed','surprise'))",
    "ADD CONSTRAINT articles_queue_status_check CHECK(status IN ('failed','pending','processing','synced'))",
    "ADD CONSTRAINT articles_queue_status_check CHECK(status <> 'waiting_for_body' AND retry_count >= 0)",
    `ADD CONSTRAINT articles_queue_status_check ${legacyStatusCheck} NOT VALID`,
    `ADD CONSTRAINT articles_queue_status_check ${legacyStatusCheck} NO INHERIT`,
    `ADD CONSTRAINT articles_queue_status_check ${legacyStatusCheck}, ADD CONSTRAINT extra_status CHECK(status <> 'waiting_for_body')`,
    `ADD CONSTRAINT articles_queue_status_check ${expandedStatusCheck}, ADD CONSTRAINT extra_status CHECK(status <> 'waiting_for_body')`,
    "ADD CONSTRAINT articles_queue_status_check CHECK(retry_count >= 0)",
  ];
  for (const definition of unsupportedChecks) {
    sql(`ALTER TABLE articles_queue DROP CONSTRAINT articles_queue_status_check, ${definition}`);
    for (const [path, error] of [[statusMigration,/QUEUE_STATUS_PREFLIGHT/], [statusRollback,/QUEUE_STATUS_ROLLBACK/], [migration,/CAPTURE_SCHEMA_PREFLIGHT/]]) {
      refusesWithoutMutation(path, error, developmentOptIn);
    }
    sql(`ALTER TABLE articles_queue DROP CONSTRAINT IF EXISTS renamed_status,
      DROP CONSTRAINT IF EXISTS articles_queue_status_check, DROP CONSTRAINT IF EXISTS extra_status,
      ADD CONSTRAINT articles_queue_status_check ${legacyStatusCheck}`);
  }
  sql('ALTER TABLE articles_queue ALTER COLUMN status TYPE varchar');
  for (const [path,error] of [[statusMigration,/QUEUE_STATUS_PREFLIGHT/], [statusRollback,/QUEUE_STATUS_ROLLBACK/], [migration,/CAPTURE_SCHEMA_PREFLIGHT/]]) {
    refusesWithoutMutation(path,error,developmentOptIn);
  }
  sql('ALTER TABLE articles_queue ALTER COLUMN status TYPE text');
  assert.equal(statusDefinition(), legacyStatusCheck);
  // The old synthetic unconstrained schema is supported ONLY with explicit opt-in.
  sql('ALTER TABLE articles_queue DROP CONSTRAINT articles_queue_status_check');
  refusesWithoutMutation(statusMigration,/QUEUE_STATUS_PREFLIGHT/);
  refusesWithoutMutation(statusRollback,/QUEUE_STATUS_ROLLBACK/);
  refusesWithoutMutation(migration,/CAPTURE_SCHEMA_PREFLIGHT/);
  const unconstrained = schemaSnapshot();
  sql(developmentOptIn + file(statusMigration)); sql(developmentOptIn + file(statusRollback));
  assert.equal(schemaSnapshot(), unconstrained);
  sql(developmentOptIn + file(migration)); sql(developmentOptIn + file(migration));
  sql(file(rollback));
  sql(`ALTER TABLE articles_queue ADD CONSTRAINT articles_queue_status_check ${legacyStatusCheck}`);

  sql(file(statusMigration));
  assert.equal(statusDefinition(), expandedStatusCheck);
  const expanded = schemaSnapshot();
  sql(file(statusMigration)); assert.equal(schemaSnapshot(), expanded); // exact reapply is a no-op
  assert.equal(queueRows(), legacyRows);
  sql(file(statusRollback)); sql(file(statusRollback));
  assert.equal(statusDefinition(), legacyStatusCheck);
  assert.equal(queueRows(), legacyRows); // NULL, ownership, legacy contents preserved
  // Also preserve an existing NOT NULL column across both directions.
  sql(`DELETE FROM articles_queue WHERE id=${quote(fixtureIds[4])}; ALTER TABLE articles_queue ALTER COLUMN status SET NOT NULL`);
  sql(file(statusMigration)); sql(file(statusRollback));
  assert.equal(sql("SELECT attnotnull FROM pg_attribute WHERE attrelid='articles_queue'::regclass AND attname='status'"), 't');
  sql('ALTER TABLE articles_queue ALTER COLUMN status DROP NOT NULL');
  sql(file(statusMigration));
  sql(file(migration)); sql(file(migration));
  sql(file(rollback)); sql(file(migration)); // empty structural rollback works
  assert.equal(statusDefinition(), expandedStatusCheck); // capture rollback does not own the status guard
  const waitingId = randomUUID();
  sql(`INSERT INTO articles_queue(id,user_id,title,content,folder,filename,status)
    VALUES (${quote(waitingId)},${quote(users[0])},'waiting','body','inbox','waiting.md','waiting_for_body')`);
  const allStates = ['pending','processing','synced','failed','waiting_for_body'];
  assert.deepEqual(JSON.parse(sql('SELECT json_agg(status ORDER BY status) FROM articles_queue')), [...allStates].sort());
  for (const state of allStates) {
    sql(`UPDATE articles_queue SET status=${quote(state)} WHERE id=${quote(waitingId)}`);
  }
  fails(`UPDATE articles_queue SET status='future_unknown' WHERE id=${quote(waitingId)}`, /articles_queue_status_check/);
  refusesWithoutMutation(statusRollback,/waiting_for_body/);
  // Both actual repository consumers use .eq('status','pending'). Execute that
  // predicate against the real fixture, without importing their env/vault code.
  for (const consumer of ['sync-queue.mjs','../app/api/lib/knowledge/supabase.js']) {
    assert.match(file(consumer), /\.eq\("status", "pending"\)/);
    assert.deepEqual(JSON.parse(sql("SELECT json_agg(id ORDER BY id) FROM articles_queue WHERE status='pending'")), [fixtureIds[0]]);
  }
  sql(`DELETE FROM articles_queue WHERE id=${quote(waitingId)}`); // disposable test fixture only
  const beforeStatusRollback = queueRows();
  sql(file(statusRollback));
  assert.equal(statusDefinition(), legacyStatusCheck);
  assert.equal(queueRows(), beforeStatusRollback);
  fails("UPDATE articles_queue SET status='waiting_for_body'", /articles_queue_status_check/);
  assert.equal(sql("SELECT oid::text || ':' || pg_get_constraintdef(oid,false) FROM pg_constraint WHERE conrelid='articles_queue'::regclass AND conname='articles_queue_input_type_check'"), unrelatedCheck);
  sql(file(statusMigration)); sql(file(migration));
  sql(`DELETE FROM articles_queue WHERE id IN (${fixtureIds.map(quote).join(',')})`);

  const requests = Array.from({ length: 10 }, () => input());
  const concurrent = await Promise.all(requests.map(value => promisify(execFile)('psql', [...args(database), '-c', command(normalized(value))], { encoding: 'utf8', env })));
  const results = concurrent.map(value => JSON.parse(value.stdout.trim()));
  assert.equal(new Set(results.map(value => value.canonical.content_item_id)).size, 1);
  assert.equal(results.filter(value => value.status === 'queued').length, 1);
  assert.equal(results.filter(value => value.capture.first_manual_collection).length, 1);
  assert.deepEqual(counts(), { accounts: 1, items: 1, aliases: 1, revisions: 0, receipts: 10, events: 1, jobs: 1, saved: 1, queue: 1 });
  const first = results[0]; const item = first.canonical.content_item_id;
  assert.deepEqual(capture(requests[0]), first);
  const replays = await Promise.all(Array.from({ length: 10 }, () => promisify(execFile)('psql', [...args(database), '-c', command(normalized(requests[0]))], { encoding: 'utf8', env })));
  for (const replay of replays) assert.deepEqual(JSON.parse(replay.stdout.trim()), first);
  const changed = structuredClone(requests[0]); changed.content += '/changed';
  assert.deepEqual(capture(changed), { ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT', receipt_id: first.capture.receipt_id });
  assert.equal(sql(`SELECT current_revision_id IS NULL FROM content_item WHERE user_id=${quote(users[0])} AND id=${quote(item)}`), 't');
  const creator = results.find(value => value.status === 'queued');
  assert.equal(creator.materialization.status,'queued');
  assert.equal(creator.materialization.sync_status,'pending_sync');
  assert.equal(creator.materialization.queue_id,creator.materialization.pending_queue_id);
  assert.equal(creator.canonical.deep_link_candidates.web_reader,creator.reader_link);
  sql(`UPDATE knowledge_capture_account SET legacy_capture_enabled=false WHERE user_id=${quote(users[0])}`);
  assert.equal(capture(input('https://example.com/disabled-legacy','import'),users[0],'legacy_unknown').code,'LEGACY_CAPTURE_DISABLED');
  sql(`UPDATE knowledge_capture_account SET legacy_capture_enabled=true WHERE user_id=${quote(users[0])}`);
  assert.equal(sql(`SELECT count(*) FROM articles_queue q JOIN knowledge_capture_receipt r ON r.user_id=q.user_id
    AND r.id=${quote(creator.capture.receipt_id)} WHERE q.id=${quote(creator.materialization.pending_queue_id)}
    AND q.status='waiting_for_body' AND q.available_after=r.created_at+interval '30 seconds'`), '1');
  assert.equal(capture(requests[0], users[1]).status, 'queued');
  assert.equal(capture(input('https://example.com/other-title')).status, 'queued');
  assert.equal(sql('SELECT count(*) FROM content_item'), '3');

  const imported = capture(input('https://example.com/import', 'import'), users[0], 'import');
  assert.equal(imported.capture.first_manual_collection, false);
  const adopted = capture(input('https://example.com/import', 'discovery_adoption'), users[0], 'discovery_adoption');
  assert.equal(adopted.capture.first_manual_collection, true); assert.equal(adopted.status, 'duplicate');
  for (const origin of ['automatic', 'legacy_unknown']) {
    assert.equal(capture(input(`https://example.com/${origin}`, 'import'), users[0], origin).capture.first_manual_collection, false);
  }
  const short = capture(input('https://xhslink.com/a/abc'));
  assert.equal(short.capture.first_manual_collection, null); assert.equal(short.processing.identity_state, 'pending_resolution');
  assert.equal(sql(`SELECT count(*) FROM knowledge_job WHERE user_id=${quote(users[0])} AND item_id=${quote(short.canonical.content_item_id)} AND kind='resolve_identity'`), '1');
  assert.equal(sql(`SELECT count(*) FROM knowledge_collection_event WHERE item_id=${quote(short.canonical.content_item_id)}`), '0');

  sql(`UPDATE content_item SET removed_at=now() WHERE user_id=${quote(users[0])} AND id=${quote(item)}`);
  for (const origin of ['import', 'automatic', 'legacy_unknown']) {
    const beforeRemoved = counts();
    assert.deepEqual(capture(input(undefined, 'import', 'must not restore'), users[0], origin), { ok: false, status: 409, code: 'ITEM_REMOVED' });
    assert.deepEqual(counts(), beforeRemoved);
    assert.equal(sql(`SELECT removed_at IS NOT NULL FROM content_item WHERE id=${quote(item)}`), 't');
  }
  const restored = capture(input()); assert.equal(restored.canonical.content_item_id, item); assert.equal(restored.capture.first_manual_collection, false);
  assert.equal(sql(`SELECT removed_at IS NULL FROM content_item WHERE id=${quote(item)}`), 't');
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${quote(item)}`);
  const restoredAdoption = capture(input(undefined, 'discovery_adoption'), users[0], 'discovery_adoption');
  assert.equal(restoredAdoption.canonical.content_item_id, item);
  assert.equal(restoredAdoption.canonical.canonical_id, first.canonical.canonical_id);
  assert.equal(restoredAdoption.capture.first_manual_collection, false);
  assert.equal(sql(`SELECT removed_at IS NULL FROM content_item WHERE id=${quote(item)}`), 't');
  sql(`UPDATE articles_queue SET status='synced' WHERE user_id=${quote(users[0])} AND canonical_item_id=${quote(item)};
    UPDATE saved_urls SET content='Previously synced content' WHERE user_id=${quote(users[0])} AND id=${quote(first.canonical.id)}`);
  const raw = `原文\n"quote": \\path '); DROP TABLE saved_urls; --\n---\ncanonical_id: evil`;
  const bodyInput = input(undefined, 'manual', raw);
  const bodyResult = capture(bodyInput); assert.equal(bodyResult.status, 'duplicate');
  const revision = sql(`SELECT current_revision_id FROM content_item WHERE id=${quote(item)}`);
  assert.equal(sql(`SELECT body_text FROM knowledge_content_revision WHERE id=${quote(revision)}`), raw);
  assert.equal(sql(`SELECT extraction_state || ':' || extractor_version || ':' || (source_metadata->>'content_kind') FROM knowledge_content_revision WHERE id=${quote(revision)}`), 'partial:capture-unverified-v1:unverified');
  assert.equal(sql(`SELECT source_metadata->>'claimed_coverage' FROM knowledge_content_revision WHERE id=${quote(revision)}`), 'full_page');
  assert.equal(sql(`SELECT content FROM saved_urls WHERE id=${quote(first.canonical.id)}`), 'Previously synced content');
  const projected = JSON.parse(sql(`SELECT json_build_object('content',content,'version',canonical_row_version,'revision',canonical_revision_id) FROM articles_queue WHERE id=${quote(bodyResult.materialization.pending_queue_id)}`));
  assert.equal(projected.version, 2); assert.equal(projected.revision, revision);
  assert.match(projected.content, /content_kind: "unverified"/);
  for (const [field, value] of Object.entries({ id: first.canonical.id, canonical_id: first.canonical.canonical_id, source: first.canonical.source_url, canonical_path: first.canonical.canonical_path })) {
    const line = projected.content.split('\n').find(line => line.startsWith(field + ': '));
    assert.equal(JSON.parse(line.slice(field.length + 2)), value);
  }
  assert.ok(!projected.content.includes(raw));
  const queueCount = sql(`SELECT count(*) FROM articles_queue WHERE canonical_item_id=${quote(item)}`);
  capture(input(undefined, 'manual', raw)); assert.equal(sql(`SELECT count(*) FROM articles_queue WHERE canonical_item_id=${quote(item)}`), queueCount);
  capture(input(undefined, 'manual', raw + '\nnew revision'));
  assert.notEqual(sql(`SELECT current_revision_id FROM content_item WHERE id=${quote(item)}`), revision);
  assert.equal(sql(`SELECT body_text FROM knowledge_content_revision WHERE id=${quote(revision)}`), raw);
  // A -> B -> A reuses the immutable raw revision; the capture still gets a new receipt.
  const beforeABA = sql(`SELECT row_to_json(r) FROM knowledge_content_revision r WHERE id=${quote(revision)}`);
  const replayA = capture(input(undefined, 'manual', raw));
  assert.equal(replayA.canonical.revision_id, revision);
  assert.equal(replayA.canonical.candidate_revision_id, revision);
  assert.equal(sql(`SELECT count(*) FROM knowledge_content_revision WHERE item_id=${quote(item)}`), '2');
  assert.equal(sql(`SELECT row_to_json(r) FROM knowledge_content_revision r WHERE id=${quote(revision)}`), beforeABA);
  assert.equal(sql(`SELECT count(*) FROM knowledge_job WHERE item_id=${quote(item)} AND revision_id=${quote(revision)} AND kind='extract'`), '1');
  // Representation and original provenance cannot be silently rewritten or promoted.
  const htmlA = input(undefined, 'manual', raw); htmlA.capture.supplied_body.format = 'html';
  const htmlResult = capture(htmlA); assert.notEqual(htmlResult.canonical.revision_id, revision);
  const unknownA = input(undefined, 'manual', raw); unknownA.capture.supplied_body.coverage = 'unknown';
  const unknownResult = capture(unknownA); assert.notEqual(unknownResult.canonical.revision_id, revision);
  const otherChannel = input(undefined, 'manual', raw); otherChannel.channel = 'telegram';
  assert.notEqual(capture(otherChannel).canonical.revision_id, revision);
  assert.equal(capture(input(undefined, 'manual', raw)).canonical.revision_id, revision);
  assert.equal(sql(`SELECT source_metadata->>'claimed_coverage' FROM knowledge_content_revision WHERE id=${quote(unknownResult.canonical.revision_id)}`), 'unknown');
  fails(`UPDATE knowledge_content_revision SET body_text='changed' WHERE id=${quote(revision)}`, /immutable/);
  assert.equal(sql(`SELECT count(*) FROM knowledge_collection_event WHERE item_id=${quote(item)}`), '1');
  assert.equal(sql("SELECT count(*) FROM knowledge_job WHERE kind='score'"), '0');
  const textInput = input(); textInput.type = 'text'; textInput.content = raw;
  const textResult = capture(textInput); assert.equal(capture({ ...textInput, capture: { ...textInput.capture, client_event_uuid: randomUUID() } }).canonical.content_item_id, textResult.canonical.content_item_id);
  const textWhitespace = structuredClone(textInput); textWhitespace.content += ' '; textWhitespace.capture.client_event_uuid = randomUUID();
  assert.notEqual(capture(textWhitespace).canonical.content_item_id, textResult.canonical.content_item_id);

  // A trusted extractor publishes a separate immutable complete revision.
  const completeInput = input('https://example.com/verified', 'manual', 'verified original');
  const completeCapture = capture(completeInput);
  const completeItem = completeCapture.canonical.content_item_id;
  const verified = randomUUID();
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version,source_metadata)
    SELECT ${quote(verified)},user_id,item_id,body_text,body_hash,format,'complete','trusted-extractor-v1',
      '{"content_kind":"original","original_title":"Verified original"}'::jsonb
    FROM knowledge_content_revision WHERE id=${quote(completeCapture.canonical.revision_id)};
    UPDATE content_item SET current_revision_id=${quote(verified)} WHERE id=${quote(completeItem)};
    UPDATE saved_urls SET content='Verified materialization' WHERE id=${quote(completeCapture.canonical.id)};
    UPDATE articles_queue SET status='synced',content='Verified materialization',canonical_revision_id=${quote(verified)} WHERE canonical_item_id=${quote(completeItem)}`);
  const verifiedSnapshot = sql(`SELECT row_to_json(r) FROM knowledge_content_revision r WHERE id=${quote(verified)}`);
  const currentSnapshot = sql(`SELECT current_revision_id::text || ':' || content_hash || ':' || row_version FROM content_item WHERE id=${quote(completeItem)}`);
  const projectionSnapshot = sql(`SELECT json_agg(row_to_json(q) ORDER BY id) FROM articles_queue q WHERE canonical_item_id=${quote(completeItem)}`);
  const jobsBeforeDuplicate = sql(`SELECT count(*) FROM knowledge_job WHERE item_id=${quote(completeItem)}`);
  for (const body of [undefined, 'verified original']) {
    const duplicate = capture(input('https://example.com/verified', 'manual', body));
    assert.equal(duplicate.processing.extraction_state, 'complete');
    assert.equal(duplicate.processing.scoring, 'not_requested');
    assert.equal(duplicate.canonical.revision_id, verified);
    assert.equal(duplicate.canonical.candidate_revision_id, null);
  }
  assert.equal(sql(`SELECT count(*) FROM knowledge_job WHERE item_id=${quote(completeItem)}`), jobsBeforeDuplicate);
  const candidates = [];
  for (const coverage of ['selection', 'full_page']) {
    const reclip = input('https://example.com/verified', 'manual', 'incoming ' + coverage);
    reclip.capture.supplied_body.coverage = coverage;
    const candidate = capture(reclip); candidates.push(candidate);
    assert.equal(candidate.status, 'duplicate');
    assert.equal(candidate.canonical.revision_id, verified);
    assert.notEqual(candidate.canonical.candidate_revision_id, verified);
    assert.equal(candidate.processing.extraction_state, 'complete');
    assert.equal(candidate.processing.candidate_extraction_state, 'partial');
    assert.equal(candidate.processing.scoring, 'not_requested');
    assert.equal(candidate.materialization.pending_queue_id, completeCapture.materialization.pending_queue_id);
    assert.equal(candidate.materialization.sync_status, 'already_exists');
    assert.deepEqual(capture(reclip), candidate); // receipt describes current AND preserved candidate
    const rawCandidate = JSON.parse(sql(`SELECT row_to_json(r) FROM knowledge_content_revision r WHERE id=${quote(candidate.canonical.candidate_revision_id)}`));
    assert.equal(rawCandidate.body_text, reclip.capture.supplied_body.text);
    assert.equal(rawCandidate.extraction_state, 'partial');
    assert.equal(rawCandidate.extractor_version, 'capture-unverified-v1');
    assert.equal(rawCandidate.source_metadata.claimed_coverage, coverage);
    const job = JSON.parse(sql(`SELECT row_to_json(j) FROM knowledge_job j WHERE item_id=${quote(completeItem)} AND revision_id=${quote(rawCandidate.id)} AND kind='extract'`));
    assert.equal(job.payload.candidate_revision_id, rawCandidate.id);
    assert.equal(job.payload.revision_id, verified);
    assert.equal(job.payload.receipt_id, candidate.capture.receipt_id);
    assert.equal(job.payload.capture_epoch, 1);
  }
  const selectionAgain = input('https://example.com/verified', 'manual', 'incoming selection');
  selectionAgain.capture.supplied_body.coverage = 'selection';
  assert.equal(capture(selectionAgain).canonical.candidate_revision_id, candidates[0].canonical.candidate_revision_id);
  assert.equal(sql(`SELECT count(*) FROM knowledge_content_revision WHERE item_id=${quote(completeItem)}`), '4');
  const completeHtml = input('https://example.com/verified', 'manual', 'verified original');
  completeHtml.capture.supplied_body.format = 'html';
  const completeHtmlResult = capture(completeHtml);
  assert.equal(completeHtmlResult.canonical.revision_id, verified);
  assert.notEqual(completeHtmlResult.canonical.candidate_revision_id, verified);
  assert.equal(sql(`SELECT format FROM knowledge_content_revision WHERE id=${quote(completeHtmlResult.canonical.candidate_revision_id)}`), 'html');
  assert.equal(sql(`SELECT row_to_json(r) FROM knowledge_content_revision r WHERE id=${quote(verified)}`), verifiedSnapshot);
  assert.equal(sql(`SELECT current_revision_id::text || ':' || content_hash || ':' || row_version FROM content_item WHERE id=${quote(completeItem)}`), currentSnapshot);
  assert.equal(sql(`SELECT content FROM saved_urls WHERE id=${quote(completeCapture.canonical.id)}`), 'Verified materialization');
  assert.equal(sql(`SELECT json_agg(row_to_json(q) ORDER BY id) FROM articles_queue q WHERE canonical_item_id=${quote(completeItem)}`), projectionSnapshot);
  // A missing projection needs backfill; complete body is not proof of local sync.
  sql(`DELETE FROM articles_queue WHERE canonical_item_id=${quote(completeItem)}`);
  const beforeMissingProjection = counts();
  const noQueue = capture(input('https://example.com/verified', 'manual', 'another candidate'));
  assert.equal(noQueue.code, 'LEGACY_PROJECTION_BACKFILL_REQUIRED');
  assert.deepEqual(counts(), beforeMissingProjection);
  assert.equal(sql(`SELECT count(*) FROM articles_queue WHERE canonical_item_id=${quote(completeItem)}`), '0');

  // Preserve published extractor output even when it is not complete.
  for (const state of ['partial','failed','blocked','link_only']) {
    const url='https://example.com/published-'+state;
    const publishedCapture=capture(input(url,'manual','published body'));
    const published=randomUUID(), publishedItem=publishedCapture.canonical.content_item_id;
    sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version,source_metadata)
      SELECT ${quote(published)},user_id,item_id,body_text,body_hash,format,${quote(state)},'trusted-extractor-v1',source_metadata
      FROM knowledge_content_revision WHERE id=${quote(publishedCapture.canonical.revision_id)};
      UPDATE content_item SET current_revision_id=${quote(published)} WHERE id=${quote(publishedItem)}`);
    const beforeProjection=sql(`SELECT json_agg(row_to_json(q)) FROM articles_queue q WHERE canonical_item_id=${quote(publishedItem)}`);
    const candidate=capture(input(url,'manual','client selection'));
    assert.equal(candidate.canonical.revision_id,published);
    assert.notEqual(candidate.canonical.candidate_revision_id,published);
    assert.equal(candidate.processing.extraction_state,state);
    assert.equal(sql(`SELECT json_agg(row_to_json(q)) FROM articles_queue q WHERE canonical_item_id=${quote(publishedItem)}`),beforeProjection);
  }
  // A failed or unknown queue status must not be advertised as pending sync.
  const failedCapture=capture(input('https://example.com/failed-projection'));
  for (const [state,expected] of [['failed','failed'],['future_unknown','blocked'],['pending','pending_sync'],['processing','pending_sync'],['waiting_for_body','pending_sync'],['synced','already_exists']]) {
    const request = input('https://example.com/failed-projection');
    let duplicate;
    if (state === 'future_unknown') {
      // Explicit isolated schema-corruption probe, never a supported production
      // state. Restore the row AND validated five-state guard before COMMIT;
      // any error disconnects/rolls back the entire probe, including the DDL.
      duplicate = JSON.parse(sql(`BEGIN; LOCK TABLE articles_queue IN ACCESS EXCLUSIVE MODE;
        ALTER TABLE articles_queue DROP CONSTRAINT articles_queue_status_check;
        UPDATE articles_queue SET status='future_unknown' WHERE id=${quote(failedCapture.materialization.queue_id)};
        ${command(normalized(request))}
        RESET ROLE;
        UPDATE articles_queue SET status='failed' WHERE id=${quote(failedCapture.materialization.queue_id)};
        ALTER TABLE articles_queue ADD CONSTRAINT articles_queue_status_check ${expandedStatusCheck}; COMMIT;`));
      assert.equal(statusDefinition(), expandedStatusCheck);
      assert.equal(sql("SELECT count(*) FROM articles_queue WHERE status='future_unknown'"), '0');
      fails(`UPDATE articles_queue SET status='future_unknown' WHERE id=${quote(failedCapture.materialization.queue_id)}`, /articles_queue_status_check/);
      assert.deepEqual(capture(request), duplicate); // frozen blocked receipt survives restored schema
    } else {
      sql(`UPDATE articles_queue SET status=${quote(state)} WHERE id=${quote(failedCapture.materialization.queue_id)}`);
      duplicate=capture(request);
    }
    assert.equal(duplicate.materialization.sync_status,expected);
    assert.equal(duplicate.materialization.queue_state,state);
    assert.equal(duplicate.materialization.queue_id,failedCapture.materialization.queue_id);
  }

  const trustInput = input('https://example.com/trust-history', 'manual', 'current partial');
  const trustCapture = capture(trustInput); const historical = randomUUID();
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version,source_metadata)
    VALUES (${quote(historical)},${quote(users[0])},${quote(trustCapture.canonical.content_item_id)},'historical body',
      encode(sha256(convert_to('historical body','UTF8')),'hex'),'markdown','complete','trusted-extractor-v1','{"content_kind":"original"}')`);
  const unverifiedHistory = capture(input('https://example.com/trust-history', 'manual', 'historical body'));
  assert.notEqual(unverifiedHistory.canonical.candidate_revision_id, historical);
  assert.equal(unverifiedHistory.processing.extraction_state, 'partial');
  assert.equal(sql(`SELECT extraction_state FROM knowledge_content_revision WHERE id=${quote(historical)}`), 'complete');

  // All actionable conflicts are structured, scoped, and precede capture writes.
  const snapshot = () => sql(`SELECT json_build_object('item',(SELECT json_agg(i ORDER BY id) FROM content_item i),
    'saved',(SELECT json_agg(s ORDER BY id) FROM saved_urls s),'queue',(SELECT json_agg(q ORDER BY id) FROM articles_queue q))`);
  const conflict = (request, code) => {
    const before = counts(); const rows = snapshot();
    assert.deepEqual(capture(request), { ok: false, status: 409, code });
    assert.deepEqual(counts(), before); assert.equal(snapshot(), rows);
  };
  sql(`INSERT INTO saved_urls(user_id,url) VALUES (${quote(users[0])},'https://example.com/orphan-projection')`);
  conflict(input('https://example.com/orphan-projection'), 'LEGACY_PROJECTION_BACKFILL_REQUIRED');
  const broken = capture(input('https://example.com/broken-projection'));
  const brokenItem = broken.canonical.content_item_id;
  for (const savedId of [null, randomUUID(), capture(input('https://example.com/foreign-projection'), users[1]).canonical.id]) {
    sql(`UPDATE content_item SET saved_url_id=${savedId ? quote(savedId) : 'NULL'} WHERE id=${quote(brokenItem)}`);
    conflict(input('https://example.com/broken-projection', 'manual', 'do not write'), 'LEGACY_PROJECTION_BACKFILL_REQUIRED');
  }
  sql(`UPDATE content_item SET saved_url_id=${quote(broken.canonical.id)},identity_state='conflict' WHERE id=${quote(brokenItem)}`);
  conflict(input('https://example.com/broken-projection'), 'IDENTITY_REVIEW_REQUIRED');
  // A different user's same URL is not a legacy conflict and must never be attached.
  sql(`INSERT INTO saved_urls(user_id,url) VALUES (${quote(users[1])},'https://example.com/owned-projection')`);
  const ownProjection = capture(input('https://example.com/owned-projection'));
  assert.equal(sql(`SELECT user_id FROM saved_urls WHERE id=${quote(ownProjection.canonical.id)}`), users[0]);

  // Both ownership FKs cascade: item erase and removal of a noncurrent revision.
  const erase = capture(input('https://example.com/erase-queue', 'manual', 'erase raw'));
  const eraseItem = erase.canonical.content_item_id;
  const otherQueueCount = sql(`SELECT count(*) FROM articles_queue WHERE canonical_item_id<>${quote(eraseItem)}`);
  sql(`DELETE FROM content_item WHERE user_id=${quote(users[0])} AND id=${quote(eraseItem)}`);
  assert.equal(sql(`SELECT count(*) FROM articles_queue WHERE canonical_item_id=${quote(eraseItem)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM knowledge_content_revision WHERE item_id=${quote(eraseItem)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM articles_queue WHERE canonical_item_id<>${quote(eraseItem)}`), otherQueueCount);
  const revisionErase = capture(input('https://example.com/erase-revision', 'manual', 'revision raw'));
  sql(`UPDATE content_item SET current_revision_id=NULL WHERE id=${quote(revisionErase.canonical.content_item_id)};
    DELETE FROM knowledge_job WHERE item_id=${quote(revisionErase.canonical.content_item_id)};
    DELETE FROM knowledge_content_revision WHERE id=${quote(revisionErase.canonical.revision_id)}`);
  assert.equal(sql(`SELECT count(*) FROM articles_queue WHERE canonical_item_id=${quote(revisionErase.canonical.content_item_id)}`), '0');

  // No alias may select an arbitrary legacy exact-URL candidate, even one candidate.
  sql(`INSERT INTO content_item(user_id,canonical_id,url_norm) VALUES (${quote(users[0])},gen_random_uuid(),'https://example.com/legacy'),(${quote(users[0])},gen_random_uuid(),'https://example.com/legacy')`);
  const beforeLegacy = counts();
  assert.equal(capture(input('https://example.com/legacy')).code, 'LEGACY_IDENTITY_BACKFILL_REQUIRED');
  assert.deepEqual(counts(), beforeLegacy);
  // Projection failure rolls back item, revision, alias, receipt, event, jobs and account creation.
  sql(`CREATE FUNCTION fail_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected projection failure'; END $$;
    CREATE TRIGGER fail_projection BEFORE INSERT ON articles_queue FOR EACH ROW EXECUTE FUNCTION fail_projection();`);
  sql(`DELETE FROM knowledge_capture_account WHERE user_id=${quote(users[1])}`);
  const beforeFailure = counts(); fails(command(normalized(input('https://example.com/failure', 'manual', raw)), users[1]), /injected projection failure/);
  assert.deepEqual(counts(), beforeFailure);
  sql('DROP TRIGGER fail_projection ON articles_queue');

  for (const role of ['anon', 'authenticated']) fails(`SET ROLE ${role}; SELECT public.knowledge_capture(${quote(users[0])},${json(normalized(input()))},'manual')`, /permission denied/);
  assert.equal(sql("SELECT has_function_privilege('service_role','public.knowledge_capture(uuid,jsonb,text)','EXECUTE')"), 't');
  assert.equal(sql("SELECT count(*) FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid='public.knowledge_capture(uuid,jsonb,text)'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE'"), '0');
  fails(command(normalized(input()), users[0], 'automatic'), /INVALID_CAPTURE/);
  const rawSaved = sql(`SELECT json_agg(row_to_json(s) ORDER BY id) FROM saved_urls s`);
  fails(`UPDATE articles_queue SET user_id=${quote(users[1])} WHERE canonical_item_id=${quote(item)}`, /foreign key/);
  assert.equal(sql(`SELECT json_agg(row_to_json(s) ORDER BY id) FROM saved_urls s`), rawSaved);
  for (const [key, value] of [['body_hash', '0'.repeat(64)], ['request_hash', '0'.repeat(64)], ['capture_epoch', -1],
    ['client_event_uuid', 'not-uuid'], ['type', 'file'], ['channel', 'x'.repeat(65)], ['identity_state', 'conflict']]) {
    const bad = normalized(bodyInput); bad.client_event_uuid = randomUUID(); bad[key] = value;
    fails(command(bad), /INVALID_CAPTURE/);
  }
  const huge = normalized(bodyInput); huge.supplied_body.text = '中'.repeat(750000);
  fails(command(huge), /CAPTURE_TOO_LARGE/);
  // Observe capture sleeping inside its projection, then attempt erase's account
  // update. Erase must wait for the durable receipt to commit, not overtake it.
  sql(`INSERT INTO knowledge_capture_account(user_id) VALUES (${quote(users[1])}) ON CONFLICT DO NOTHING;
    CREATE FUNCTION delay_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.source_url='https://example.com/account-lock' THEN PERFORM pg_sleep(2); END IF; RETURN NEW; END $$;
    CREATE TRIGGER delay_projection BEFORE INSERT ON articles_queue FOR EACH ROW EXECUTE FUNCTION delay_projection()`);
  const lockedInput = input('https://example.com/account-lock');
  const lockedCapture = promisify(execFile)('psql', [...args(database), '-c', command(normalized(lockedInput), users[1])], { encoding: 'utf8', env });
  // Attach a rejection handler immediately while polling the independent backend.
  const lockedOutcome = lockedCapture.then(value => ({ value }), error => ({ error }));
  let observed = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    observed = sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event='PgSleep' AND query LIKE '%knowledge_capture%'") === '1';
    if (observed) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(observed, 'Capture did not reach the delayed projection');
  const afterEraseLock = sql(`BEGIN; UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${quote(users[1])};
    SELECT count(*) FROM knowledge_capture_receipt WHERE user_id=${quote(users[1])} AND client_event_uuid=${quote(lockedInput.capture.client_event_uuid)}; COMMIT`);
  assert.equal(afterEraseLock, '1');
  const locked = await lockedOutcome; if (locked.error) throw locked.error;
  assert.equal(JSON.parse(locked.value.stdout.trim()).ok, true);
  assert.equal(capture(lockedInput, users[1]).code, 'CAPTURE_EPOCH_CHANGED');
  sql('DROP TRIGGER delay_projection ON articles_queue');
  sql(`UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${quote(users[0])}`);
  assert.deepEqual(capture(requests[0]), { ok: false, status: 409, code: 'CAPTURE_EPOCH_CHANGED' });
  fails(file(rollback), /nonempty/);
  // Each remaining capture artifact must independently keep rollback fail closed.
  sql('DELETE FROM knowledge_capture_receipt; UPDATE content_item SET canonical_path=null'); fails(file(rollback), /nonempty/);
  sql('DELETE FROM articles_queue'); fails(file(rollback), /nonempty/); // immutable candidates/jobs survive
  sql('DELETE FROM knowledge_job'); fails(file(rollback), /nonempty/); // candidates alone survive
  sql(`UPDATE content_item SET current_revision_id=NULL; DELETE FROM knowledge_content_revision;
    INSERT INTO knowledge_job(user_id,item_id,kind,dedupe_key,payload)
      VALUES (${quote(users[0])},${quote(item)},'extract','rollback-job-only','{"receipt_id":"erased","capture_epoch":1}')`);
  fails(file(rollback), /nonempty/); // extraction work also blocks rollback
  sql(`DELETE FROM knowledge_job;
    INSERT INTO articles_queue(user_id,title,content,folder,filename,canonical_item_id,canonical_row_version,available_after)
      VALUES (${quote(users[0])},'queue only','placeholder','00-inbox','queue.md',${quote(item)},1,now())`);
  fails(file(rollback), /nonempty/); // queue metadata alone

  console.log(JSON.stringify({ passed: true, target: 'disposable 127.0.0.1:55439 UTF8/template0', checks: [
    'audited four-state preflight refusal', 'unknown/additional status CHECK atomic refusal',
    'explicit unconstrained development opt-in', 'five-state migration/capture idempotency',
    'legacy rows/ownership/NULL and NOT NULL preservation', 'strict five-state values',
    'status rollback waiting-row refusal and safe four-state restore', 'pending-only consumers exclude waiting',
    'isolated future_unknown corruption probe with restored guard',
    'empty rollback/reapply', '10 concurrent captures', '10 concurrent frozen replays',
    'payload conflict', 'per-user identity', 'no title dedup', 'trusted activity', 'short-link pending', 'restore',
    'immutable UTF8 raw revisions', 'A/B/A reuse with representation/provenance/trust checks',
    'complete current preserved with candidate extraction', 'no redundant complete extraction', 'safe append-only compatibility projection',
    'legacy identity/projection conflicts before writes', 'identity review conflict', 'removed import refusal and manual/adoption restore', 'queue ownership cascade',
    'projection failure atomicity', 'account lock through projection', 'RPC ACL', 'JSON quotes', 'invalid input/hash/bounds', 'epoch before replay', 'nonempty rollback',
  ] }));
} finally {
  if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`);
}
