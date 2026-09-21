import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { planLegacyImport, applyLegacyImport } from './knowledge-legacy-backfill.mjs';
import { saveLegacyCapture } from '../app/api/lib/knowledge/legacy-capture-adapter.js';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';
import { createReaderQueries } from '../app/api/lib/knowledge/reader-queries.js';

// Disposable local PostgreSQL 17 only. All HTML "pages" below are SYNTHETIC
// in-memory fixtures served by a static transport: no socket is opened, no
// real publisher, phone share or paid provider is involved, and nothing here
// is evidence of real-channel acceptance.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_knowledge_fence_test_${randomUUID().replaceAll('-', '')}`;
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
  catch (error) { console.error(String(error.stderr || error.message)); throw error; }
};
const rpcNow = (name, params) => JSON.parse(sql(rpcSql(name, params)));
const rpcFails = (name, params, pattern = /EXTRACT_LEASE_LOST/) => fails(rpcSql(name, params), pattern);
const claim = (size = 5, seconds = 120) => rpcNow('knowledge_extract_jobs_claim', { p_batch_size: size, p_lease_seconds: seconds });
const fence = job => ({ p_job_id: job.job_id, p_lease_token: job.lease_token });
const jobRow = id => JSON.parse(sql(`SELECT row_to_json(j) FROM knowledge_job j WHERE id=${quote(id)}`));
const revisionRow = id => JSON.parse(sql(`SELECT row_to_json(r) FROM knowledge_content_revision r WHERE id=${quote(id)}`));
const itemRow = id => JSON.parse(sql(`SELECT row_to_json(i) FROM content_item i WHERE id=${quote(id)}`));
const count = (table, where = 'true') => Number(sql(`SELECT count(*) FROM ${table} WHERE ${where}`));
const snapshot = () => sql(`SELECT json_build_object('receipts',(SELECT json_agg(r ORDER BY id) FROM knowledge_capture_receipt r),
  'events',(SELECT json_agg(e ORDER BY id) FROM knowledge_collection_event e),'saved',(SELECT json_agg(s ORDER BY id) FROM saved_urls s),
  'queue',(SELECT json_agg(q ORDER BY id) FROM articles_queue q))`);
const cancelAll = () => sql(`UPDATE knowledge_job SET state='cancelled',lease_token=null,lease_until=null WHERE kind='extract' AND state IN ('ready','leased','retry_wait')`);

// Minimal Supabase-style query shim over psql for the real reader queries.
function readerDatabase() {
  return { from(table) {
    let columns = '*'; const where = []; const order = []; let limit = null; let single = false;
    const query = {
      select(cols) { columns = cols && cols !== '*' ? cols.split(',').map(c => `"${c.trim()}"`).join(',') : '*'; return query; },
      eq(key, value) { where.push(`"${key}"=${quote(value)}`); return query; },
      is(key, value) { where.push(value === null ? `"${key}" IS NULL` : `"${key}" IS ${value}`); return query; },
      order(key, options = {}) { order.push(`"${key}" ${options.ascending === false ? 'DESC' : 'ASC'}`); return query; },
      limit(n) { limit = n; return query; },
      maybeSingle() { single = true; return query; },
      then(resolve, reject) {
        try {
          const rows = JSON.parse(sql(`SELECT coalesce(json_agg(row_to_json(t)),'[]') FROM (SELECT ${columns} FROM ${table}
            ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ${order.length ? 'ORDER BY ' + order.join(',') : ''} ${limit ? 'LIMIT ' + limit : ''}) t`));
          resolve({ data: single ? (rows[0] ?? null) : rows, error: null });
        } catch (error) { reject(error); }
      },
    };
    return query;
  } };
}

const migration = '../../../supabase/migrations/20260920160000_knowledge_legacy_backfill.sql';
const rollback = '../../../supabase/rollbacks/20260920160000_knowledge_legacy_backfill.sql';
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
    CREATE TABLE public.workspace(id uuid PRIMARY KEY);
    CREATE FUNCTION public.my_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;
    CREATE FUNCTION public.my_writable_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;`);
  sql(file('fixtures/knowledge-legacy-catalog-20260920.sql'));
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const name of ['20260913160000_knowledge_foundation.sql', '20260913161000_knowledge_reader_commands.sql', '20260913162000_knowledge_score_jobs.sql',
    '20260913163000_knowledge_activity.sql', '20260913163500_knowledge_revision_hash_guard.sql', '20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  sql(file('../../../supabase/migrations/20260913164500_knowledge_queue_status.sql'));
  sql(file('../../../supabase/migrations/20260913165000_knowledge_capture.sql'));
  sql(file(migration)); sql(file(migration)); sql(file(rollback)); sql(file(migration));
  for (const role of ['anon','authenticated']) {
    fails(`SET ROLE ${role}; SELECT public.knowledge_legacy_import_plan(${quote(users[0])}::uuid)`, /permission denied/);
    fails(`SET ROLE ${role}; SELECT public.knowledge_legacy_import_apply(${quote(users[0])}::uuid,gen_random_uuid(),repeat('a',64),'https://example.org/',1)`, /permission denied/);
  }
  fails('SET ROLE service_role; SELECT * FROM public.knowledge_legacy_import', /permission denied/);
  sql(file('../../../supabase/migrations/20260920150000_knowledge_extraction_jobs.sql'));
  sql(file('../../../supabase/migrations/20260920170000_knowledge_legacy_capture.sql'));
  sql(file('../../../supabase/migrations/20260920170000_knowledge_legacy_capture.sql'));
  for(const role of ['anon','authenticated']) fails(`SET ROLE ${role};SELECT public.knowledge_capture_legacy(${quote(users[0])}::uuid,'{}','{}')`,/permission denied/);

  sql(`GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON saved_urls,articles_queue TO service_role;`);
  sql(file('../../../supabase/migrations/20260921000000_knowledge_materialization.sql'));
  const fenceMigration = '../../../supabase/migrations/20260921010000_knowledge_legacy_write_fence.sql';
  sql(file(fenceMigration)); sql(file(fenceMigration));
  assert.equal(count('knowledge_legacy_write_policies'),0,'migration never activates');
  assert.equal(sql(`SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'knowledge_legacy_%' AND tgenabled='A'`),'6');
  assert.equal(sql(`SELECT count(*) FROM pg_indexes WHERE indexname='idx_content_item_fence_saved'`),'1');
  const noPermits=()=>assert.equal(count('knowledge_fence_private.write_context'),0,'no reusable permit remains');
  for (const role of ['anon','authenticated','service_role']) {
    fails(`SET ROLE ${role}; SELECT public.activate_knowledge_legacy_write_fence(${quote(users[0])},1)`,/permission denied/);
    fails(`SET ROLE ${role}; SELECT * FROM knowledge_fence_private.write_context`,/permission denied/);
    fails(`SET ROLE ${role}; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','INSERT',null,'{}')`,/permission denied/);
    fails(`SET ROLE ${role}; INSERT INTO knowledge_legacy_write_policies(user_id) VALUES(${quote(users[0])})`,/permission denied/);
  }
  const callers=JSON.parse(sql(`SELECT json_agg(proname ORDER BY proname) FROM pg_proc WHERE prosrc LIKE '%knowledge_fence_private.permit(%'`));
  assert.deepEqual(callers,['knowledge_capture','knowledge_capture_legacy','knowledge_materialization_ack']);
  sql(`INSERT INTO knowledge_capture_account(user_id) VALUES(${quote(users[0])}),(${quote(users[1])});
    SELECT activate_knowledge_legacy_write_fence(${quote(users[0])},1); SELECT activate_knowledge_legacy_write_fence(${quote(users[0])},1);`);
  assert.equal(count('knowledge_legacy_write_policies'),1);
  const first=capture(input('https://example.org/fenced','# Original\nActual original text'));
  assert.equal(first.ok,true);const itemId=first.canonical.content_item_id,savedId=first.canonical.id;
  noPermits();
  const canonicalLegacy = value => rpcNow('knowledge_capture_legacy',{p_user:users[0],p_capture:normalized({...value,capture:{...value.capture,intent:'import',processing_mode:'async'}}),p_options:{strategy:'auto',title:'Supplied title',external:{id:'external-1',imported_at:'2026-09-20T10:30:00+08:00'}}});
  const legacy=canonicalLegacy(input('https://example.org/legacy-fenced','Original client bytes'));
  assert.equal(legacy.ok,true);assert.equal(legacy.title,'Supplied title');noPermits();
  const tzInput=input('https://example.org/timezone-fenced','Time zone fixture');
  const tz=JSON.parse(sql(`SET timezone='Asia/Shanghai'; ${rpcSql('knowledge_capture_legacy',{p_user:users[0],p_capture:normalized({...tzInput,capture:{...tzInput.capture,intent:'import',processing_mode:'async'}}),p_options:{strategy:'auto',title:'Timezone title',external:{id:'tz-new',imported_at:'2026-09-20T10:30:00+08:00'}}})}`));
  assert.equal(tz.ok,true);assert.notEqual(tz.canonical.id,legacy.canonical.id);noPermits();
  // Legacy duplicate restore and overwrite retain original bytes/identity while protected.
  sql(`BEGIN; SET LOCAL timezone='UTC'; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','UPDATE',${quote(savedId)},jsonb_build_object('archived_at',now()));
    UPDATE saved_urls SET archived_at=now() WHERE id=${quote(savedId)}; COMMIT`);
  const legacyOptions=strategy=>{ const raw=input('https://example.org/fenced','Refresh supplied bytes'); raw.capture.intent='import'; raw.capture.processing_mode='async'; return rpcNow('knowledge_capture_legacy',{p_user:users[0],p_capture:normalized(raw),p_options:{strategy,title:'Refresh title'}}); };
  assert.equal(legacyOptions('auto').status,'duplicate');
  assert.equal(sql(`SELECT archived_at IS NULL FROM saved_urls WHERE id=${quote(savedId)}`),'t');
  const originalProjection=sql(`SELECT content FROM saved_urls WHERE id=${quote(savedId)}`);
  const overwrite=legacyOptions('overwrite');assert.equal(overwrite.status,'queued');assert.equal(overwrite.overwrite.applied,false);
  assert.equal(overwrite.canonical.id,savedId);assert.equal(sql(`SELECT content FROM saved_urls WHERE id=${quote(savedId)}`),originalProjection);noPermits();
  const savedJSON=()=>sql(`SELECT to_jsonb(s) FROM saved_urls s WHERE id=${quote(savedId)}`);
  const before=savedJSON();
  fails(`SELECT activate_knowledge_legacy_write_fence(${quote(users[0])},0)`,/KNOWLEDGE_FENCE_EPOCH_CHANGED/);
  for (const patch of ["content='overwritten'","title='changed'","obsidian_path='elsewhere.md'","tags=ARRAY['unreviewed']",`user_id=${quote(users[1])}`]) {
    fails(`SET ROLE service_role; UPDATE saved_urls SET ${patch} WHERE id=${quote(savedId)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  }
  fails(`SET ROLE service_role; SET app.knowledge_canonical_write='true'; DELETE FROM saved_urls WHERE id=${quote(savedId)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`SET ROLE service_role; INSERT INTO saved_urls(user_id,url,title) VALUES(${quote(users[0])},'https://example.org/direct','Direct')`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`SET ROLE service_role; UPDATE articles_queue SET status='pending' WHERE user_id=${quote(users[0])}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`SET ROLE service_role; DELETE FROM articles_queue WHERE user_id=${quote(users[0])}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`SET session_replication_role='replica'; UPDATE saved_urls SET title='replica bypass' WHERE id=${quote(savedId)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  assert.equal(savedJSON(),before);noPermits();
  sql(`CREATE FUNCTION public.old_writer(p_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ UPDATE public.saved_urls SET content='old definer bypass' WHERE id=p_id $$;
    GRANT EXECUTE ON FUNCTION public.old_writer(uuid) TO service_role;`);
  fails(`SET ROLE service_role; SELECT old_writer(${quote(savedId)})`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  for(const table of ['saved_urls','articles_queue','knowledge_legacy_write_policies']) fails(`TRUNCATE ${table} CASCADE`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED|KNOWLEDGE_FENCE_POLICY_IMMUTABLE/);
  fails(`UPDATE knowledge_legacy_write_policies SET policy_version=1`,/KNOWLEDGE_FENCE_POLICY_IMMUTABLE/);
  fails(`DELETE FROM knowledge_legacy_write_policies`,/KNOWLEDGE_FENCE_POLICY_IMMUTABLE/);
  fails(`BEGIN ISOLATION LEVEL REPEATABLE READ; UPDATE saved_urls SET title=title WHERE id=${quote(savedId)}; COMMIT`,/KNOWLEDGE_FENCE_READ_COMMITTED_REQUIRED/);
  fails(`UPDATE saved_urls SET user_id=null WHERE id=${quote(savedId)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED|not-null/);

  // Malformed exact permits cannot authorize extra changed/default columns.
  fails(`BEGIN; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','UPDATE',${quote(savedId)},'{"title":"Permitted"}');
    UPDATE saved_urls SET title='Permitted',content='unpermitted' WHERE id=${quote(savedId)}; COMMIT`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`BEGIN; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','INSERT',null,
    jsonb_build_object('user_id',${quote(users[0])}::uuid,'url','https://example.org/bad-permit','title','Permitted'));
    INSERT INTO saved_urls(user_id,url,title,summary) VALUES(${quote(users[0])},'https://example.org/bad-permit','Permitted','unlisted non-null'); COMMIT`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`BEGIN; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','UPDATE',${quote(savedId)},'{"title":"Permitted"}');
    UPDATE saved_urls SET title='Permitted' WHERE user_id=${quote(users[0])}; COMMIT`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`BEGIN; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','UPDATE',${quote(savedId)},'{"tags":[]}');
    UPDATE saved_urls SET tags=ARRAY['must-not-match-empty'] WHERE id=${quote(savedId)}; COMMIT`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  noPermits();assert.equal(savedJSON(),before);
  sql(`BEGIN; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','UPDATE',${quote(savedId)},'{"archived_at":null}');
    UPDATE saved_urls SET archived_at=null WHERE id=${quote(savedId)}; COMMIT`);noPermits();

  // Unprotected N-1 writes work; activation refuses unimported rows and live queues.
  const oldId=randomUUID();
  sql(`SET ROLE service_role; INSERT INTO saved_urls(id,user_id,url,title) VALUES(${quote(oldId)},${quote(users[1])},'https://example.org/old','Legacy');
    UPDATE saved_urls SET summary='still compatible' WHERE id=${quote(oldId)}`);
  fails(`SET ROLE service_role; UPDATE saved_urls SET user_id=${quote(users[0])} WHERE id=${quote(oldId)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`SELECT activate_knowledge_legacy_write_fence(${quote(users[1])},1)`,/KNOWLEDGE_FENCE_IMPORT_INCOMPLETE/);
  sql(`INSERT INTO content_item(user_id,canonical_id,saved_url_id,title_norm) VALUES(${quote(users[1])},gen_random_uuid(),${quote(oldId)},'Mapped fixture');
    INSERT INTO articles_queue(user_id,title,content,folder,filename,status) VALUES(${quote(users[1])},'Pending','body','inbox','old.md','pending')`);
  for(const status of ['pending','processing','failed']) {
    sql(`UPDATE articles_queue SET status=${quote(status)} WHERE user_id=${quote(users[1])}`);
    fails(`SELECT activate_knowledge_legacy_write_fence(${quote(users[1])},1)`,/KNOWLEDGE_FENCE_QUEUE_RECONCILIATION_REQUIRED/);
  }
  sql(`UPDATE articles_queue SET status='synced' WHERE user_id=${quote(users[1])}`);
  // A real legacy write already holding the shared lock must finish before activation.
  const racingWriter=parallelSql(`SET application_name='pa-fence-race-writer'; BEGIN; UPDATE saved_urls SET title='last legacy' WHERE id=${quote(oldId)}; SELECT pg_sleep(0.6); COMMIT;`);
  const deadline=Date.now()+3000;
  while(sql(`SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name='pa-fence-race-writer' AND l.locktype='advisory' AND l.granted`) === '0') {
    assert.ok(Date.now()<deadline,'writer lock barrier');await new Promise(r=>setTimeout(r,20));
  }
  await Promise.all([racingWriter,parallelSql(`SET lock_timeout='3s'; SELECT activate_knowledge_legacy_write_fence(${quote(users[1])},1)`)]);
  fails(`SET ROLE service_role; SELECT old_writer(${quote(oldId)})`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  noPermits();


  // Activation wins first: waiting legacy writer must see the committed policy,
  // and concurrent activation is idempotent after the same lock barrier.
  const firstUser=randomUUID();sql(`INSERT INTO auth.users VALUES(${quote(firstUser)}); INSERT INTO knowledge_capture_account(user_id) VALUES(${quote(firstUser)})`);
  const firstActivation=parallelSql(`SET application_name='pa-fence-activation-first'; BEGIN;
    SELECT activate_knowledge_legacy_write_fence(${quote(firstUser)},1); SELECT pg_sleep(0.6); COMMIT;`);
  const firstDeadline=Date.now()+3000;
  while(sql(`SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name='pa-fence-activation-first' AND l.locktype='advisory' AND l.granted`) === '0') {
    assert.ok(Date.now()<firstDeadline,'activation lock barrier');await new Promise(r=>setTimeout(r,20));
  }
  const outcomes=await Promise.allSettled([firstActivation,
    parallelSql(`SET lock_timeout='3s'; SET ROLE service_role; INSERT INTO saved_urls(user_id,url) VALUES(${quote(firstUser)},'https://example.org/late-writer')`),
    parallelSql(`SET lock_timeout='3s'; SELECT activate_knowledge_legacy_write_fence(${quote(firstUser)},1)`)]);
  assert.equal(outcomes[0].status,'fulfilled');assert.equal(outcomes[2].status,'fulfilled');
  assert.equal(outcomes[1].status,'rejected');assert.match(outcomes[1].reason.stderr,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  assert.equal(count('knowledge_legacy_write_policies',`user_id=${quote(firstUser)}`),1);assert.equal(count('saved_urls',`user_id=${quote(firstUser)}`),0);

  // Concurrent canonical capture uses account-row-first order too, not only old DML.
  const racingUser=randomUUID();sql(`INSERT INTO auth.users VALUES(${quote(racingUser)}); INSERT INTO knowledge_capture_account(user_id) VALUES(${quote(racingUser)})`);
  const racingInput=normalized(input('https://example.org/racing-canonical','Concurrent original'));
  const canonicalWriter=parallelSql(`SET application_name='pa-fence-canonical-writer'; BEGIN; SET LOCAL ROLE service_role;
    SELECT knowledge_capture(${quote(racingUser)},${json(racingInput)},'manual'); SELECT pg_sleep(0.6); COMMIT;`);
  const raceDeadline=Date.now()+3000;
  while(sql(`SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name='pa-fence-canonical-writer' AND l.locktype='advisory' AND l.granted`) === '0') {
    assert.ok(Date.now()<raceDeadline,'canonical lock barrier');await new Promise(r=>setTimeout(r,20));
  }
  await Promise.all([canonicalWriter,parallelSql(`SET lock_timeout='3s'; SELECT activate_knowledge_legacy_write_fence(${quote(racingUser)},1)`)]);
  const racedItem=JSON.parse(sql(`SELECT to_jsonb(i) FROM content_item i WHERE user_id=${quote(racingUser)}`));
  fails(`SET ROLE service_role; UPDATE saved_urls SET title='after activation' WHERE user_id=${quote(racingUser)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  // Deleting the owning canonical item cascades queue rows with live auth/policy.
  assert.ok(count('articles_queue',`user_id=${quote(racingUser)}`)>0);
  sql(`DELETE FROM content_item WHERE id=${quote(racedItem.id)}`);
  assert.equal(count('articles_queue',`user_id=${quote(racingUser)}`),0);
  // Account erasure then cascades saved projection and policy; not a depth bypass.
  // Actual production saved_urls FK is NO ACTION, so preserve/reveal its existing
  // account-erasure block; do not silently rewrite the production FK in a fence.
  fails(`DELETE FROM auth.users WHERE id=${quote(racingUser)}`,/foreign key constraint/);
  assert.equal(count('knowledge_legacy_write_policies',`user_id=${quote(racingUser)}`),1);
  // A separate local-only CASCADE variant verifies the narrowly allowed erasure.
  sql(`ALTER TABLE saved_urls DROP CONSTRAINT saved_urls_user_id_fkey;
    ALTER TABLE saved_urls ADD CONSTRAINT saved_urls_user_id_fkey FOREIGN KEY(user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    DELETE FROM auth.users WHERE id=${quote(racingUser)}`);
  assert.equal(count('saved_urls',`user_id=${quote(racingUser)}`),0);assert.equal(count('knowledge_legacy_write_policies',`user_id=${quote(racingUser)}`),0);

  // Full-row import fingerprints are rechecked at activation, under UTC.
  const importUser=randomUUID(),importId=randomUUID();
  sql(`INSERT INTO auth.users VALUES(${quote(importUser)}); INSERT INTO knowledge_capture_account(user_id) VALUES(${quote(importUser)});
    INSERT INTO saved_urls(id,user_id,url,title,obsidian_path) VALUES(${quote(importId)},${quote(importUser)},'https://example.org/imported-activation','Original','old/fingerprint.md')`);
  const importPlan=rpcNow('knowledge_legacy_import_plan',{p_user:importUser});
  const imported=rpcNow('knowledge_legacy_import_apply',{p_user:importUser,p_saved_id:importId,p_source_hash:importPlan.rows[0].source_hash,p_url_norm:'https://example.org/imported-activation',p_capture_epoch:1});
  assert.equal(imported.ok,true);
  sql(`UPDATE saved_urls SET title='drifted since import' WHERE id=${quote(importId)}`);
  fails(`SELECT activate_knowledge_legacy_write_fence(${quote(importUser)},1)`,/KNOWLEDGE_FENCE_IMPORTED_ROW_CHANGED/);
  sql(`UPDATE saved_urls SET title='Original' WHERE id=${quote(importId)};
    SET timezone='Asia/Shanghai'; SELECT activate_knowledge_legacy_write_fence(${quote(importUser)},1);`);
  noPermits();

  // Synthetic owner-seeded trusted revision solely exercises protected ACK writes.
  // No production source, scoring or real-channel acceptance is claimed.
  const revisionId=randomUUID(),body='# Trusted synthetic fixture\nComplete fixture body.';
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version)
    VALUES(${quote(revisionId)},${quote(users[0])},${quote(itemId)},${quote(body)},encode(sha256(convert_to(${quote(body)},'UTF8')),'hex'),'markdown','complete','public-web-extractor-v1');
    UPDATE content_item SET current_revision_id=${quote(revisionId)},row_version=row_version+1,content_hash=encode(sha256(convert_to(${quote(body)},'UTF8')),'hex') WHERE id=${quote(itemId)}`);
  const doc=rpcNow('knowledge_materialization_snapshot',{p_user:users[0],p_epoch:1,p_item:itemId});
  const nonUtcDoc=JSON.parse(sql(`SET timezone='Asia/Shanghai'; ${rpcSql('knowledge_materialization_snapshot',{p_user:users[0],p_epoch:1,p_item:itemId})}`));
  assert.equal(nonUtcDoc.document_hash,doc.document_hash);assert.equal(nonUtcDoc.snapshot_token,doc.snapshot_token);
  const ackArgs={p_user:users[0],p_epoch:1,p_device:randomUUID(),p_item:itemId,p_snapshot_token:doc.snapshot_token,p_document_hash:doc.document_hash};
  const ack=rpcNow('knowledge_materialization_ack',ackArgs);assert.equal(ack.status,'verified_at_ack');noPermits();
  assert.equal(rpcNow('knowledge_materialization_ack',ackArgs).queue_id,ack.queue_id);noPermits();
  fails(`BEGIN; SET ROLE service_role; SELECT public.knowledge_materialization_ack(${quote(users[0])},1,${quote(ackArgs.p_device)},${quote(itemId)},${quote(doc.snapshot_token)},${quote(doc.document_hash)});
    UPDATE articles_queue SET status='pending' WHERE id=${quote(ack.queue_id)}; COMMIT`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const stale=input('https://example.org/stale');stale.capture.capture_epoch=0;
  assert.equal(capture(stale).code,'CAPTURE_EPOCH_CHANGED');noPermits();
  const callerSnapshot=sql(`SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM saved_urls s`);
  sql(`ALTER TABLE saved_urls ADD COLUMN future_metadata text`);
  fails(`BEGIN; SELECT knowledge_fence_private.permit(${quote(users[0])},'saved_urls','UPDATE',${quote(savedId)},'{"title":"Permitted"}');
    UPDATE saved_urls SET title='Permitted',future_metadata='unlisted' WHERE id=${quote(savedId)}; COMMIT`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  noPermits();
  sql(`CREATE FUNCTION public.future_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER future_unknown BEFORE UPDATE ON saved_urls FOR EACH ROW EXECUTE FUNCTION future_trigger()`);
  fails(file(fenceMigration),/KNOWLEDGE_FENCE_SCHEMA_REQUIRED/);
  sql(`DROP TRIGGER future_unknown ON saved_urls; DROP FUNCTION future_trigger();`);
  // Policy-only auth deletion remains possible; direct policy deletion does not.
  const erased=randomUUID();sql(`INSERT INTO auth.users VALUES(${quote(erased)}); INSERT INTO knowledge_capture_account(user_id) VALUES(${quote(erased)});
    SELECT activate_knowledge_legacy_write_fence(${quote(erased)},1); DELETE FROM auth.users WHERE id=${quote(erased)}`);
  assert.equal(count('knowledge_legacy_write_policies',`user_id=${quote(erased)}`),0);
  console.log('Knowledge write fence: protected/unprotected RPCs, permission/GUC/definer denial, exact one-use permits, remainder checks, queue/import gates, real activation race, ACK replay, stale epochs, drift and policy cascade passed.');
} finally {
  if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
}
