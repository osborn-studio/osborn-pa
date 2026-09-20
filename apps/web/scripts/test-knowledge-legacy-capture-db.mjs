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
const database = `pa_legacy_capture_test_${randomUUID().replaceAll('-', '')}`;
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
    CREATE TABLE saved_urls(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),url text NOT NULL UNIQUE,user_id uuid NOT NULL,
      created_at timestamptz DEFAULT now(),obsidian_path text,title text,content text,source_type text,channel text,tags text[],author text,read_at timestamptz,starred_at timestamptz,summary text);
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
  sql(file(migration)); sql(file(migration)); sql(file(rollback)); sql(file(migration));
  for (const role of ['anon','authenticated']) {
    fails(`SET ROLE ${role}; SELECT public.knowledge_legacy_import_plan(${quote(users[0])}::uuid)`, /permission denied/);
    fails(`SET ROLE ${role}; SELECT public.knowledge_legacy_import_apply(${quote(users[0])}::uuid,gen_random_uuid(),repeat('a',64),'https://example.org/',1)`, /permission denied/);
  }
  fails('SET ROLE service_role; SELECT * FROM public.knowledge_legacy_import', /permission denied/);
  fails(file('../../../supabase/migrations/20260920170000_knowledge_legacy_capture.sql'),/KNOWLEDGE_LEGACY_SCHEMA_REQUIRED/);
  sql(`ALTER TABLE saved_urls ADD COLUMN archived_at timestamptz, ADD COLUMN external_id text,
    ADD COLUMN source_path text, ADD COLUMN source_name text, ADD COLUMN imported_at timestamptz,
    ADD COLUMN corpus_state text DEFAULT 'pending', ADD COLUMN action_state text DEFAULT 'pending';
    CREATE UNIQUE INDEX saved_external_unique ON saved_urls(user_id,channel,external_id) WHERE external_id IS NOT NULL;`);
  sql(file('../../../supabase/migrations/20260920150000_knowledge_extraction_jobs.sql'));
  sql(file('../../../supabase/migrations/20260920170000_knowledge_legacy_capture.sql'));
  sql(file('../../../supabase/migrations/20260920170000_knowledge_legacy_capture.sql'));
  for(const role of ['anon','authenticated']) fails(`SET ROLE ${role};SELECT public.knowledge_capture_legacy(${quote(users[0])}::uuid,'{}','{}')`,/permission denied/);
  const adapter={...readerDatabase(),rpc};
  const legacy=(payload,user=users[0])=>saveLegacyCapture(payload,{db:adapter,userId:user});
  const request=(url,body='未验证的完整原始字节\n不。')=>({type:'url',content:url,channel:'web',extracted:{title:'客户端标题',content:body}});
  const first=await legacy({...request('https://example.org/new'),external:{id:'legacy-1',source_name:'Source'}});
  assert.equal(first.result.status,'queued');assert.equal(first.result.title,'客户端标题');
  const canonical=first.result.canonical; const savedId=canonical.id,itemId=canonical.content_item_id;
  assert.equal(count('knowledge_collection_event'),0);assert.equal(count('knowledge_job',"kind='score'"),0);
  assert.equal(count('source_asset'),1);assert.equal(count('knowledge_capture_receipt'),1);
  assert.equal(itemRow(itemId).title_norm,'客户端标题');
  assert.equal(revisionRow(itemRow(itemId).current_revision_id).body_text,request('').extracted.content);
  assert.equal(revisionRow(itemRow(itemId).current_revision_id).extraction_state,'partial');
  assert.equal(first.result.materialization.queue_state,'waiting_for_body');
  assert.equal(sql(`SELECT external_id FROM saved_urls WHERE id=${quote(savedId)}`),'legacy-1');
  const coreReceipt=JSON.parse(sql('SELECT result FROM knowledge_capture_receipt LIMIT 1'));
  assert.ok(coreReceipt.canonical.candidate_revision_id,'core receipt remains intact');
  const fullSnapshot=()=>sql(`SELECT jsonb_build_object('saved',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM saved_urls s),
    'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM content_item i),'queue',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q),
    'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM knowledge_content_revision r),'receipts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM knowledge_capture_receipt r),
    'jobs',(SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM knowledge_job j),'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM knowledge_collection_event e))`);
  const before=fullSnapshot();
  const automatic=await legacy(request('https://example.org/new','Must not replace the old body'));
  assert.equal(automatic.result.status,'duplicate');assert.equal(automatic.result.canonical.id,savedId);assert.equal(fullSnapshot(),before);
  for(const strategy of ['skip','ask']) {
    const out=await legacy({...request('https://example.org/new','Must not write'),strategy});
    assert.equal(out.result.status,strategy==='skip'?'duplicate_skipped':'duplicate_needs_decision');assert.equal(fullSnapshot(),before);
  }
  const external=await legacy({...request('https://example.org/DIFFERENT'),external:{id:'legacy-1'},strategy:'overwrite'});
  assert.equal(external.result.status,'duplicate');assert.equal(external.result.canonical.id,savedId);assert.equal(fullSnapshot(),before);
  sql(`UPDATE saved_urls SET archived_at=now() WHERE id=${quote(savedId)}`);
  let archivedSnapshot=fullSnapshot();
  assert.equal((await legacy({...request('https://example.org/new'),external:{id:'legacy-1'}})).result.status,'duplicate');
  assert.equal(fullSnapshot(),archivedSnapshot,'external duplicate preserves old read-only semantics');
  const restored=await legacy(request('https://example.org/new'));
  assert.equal(restored.result.canonical.id,savedId);assert.equal(sql(`SELECT archived_at IS NULL FROM saved_urls WHERE id=${quote(savedId)}`),'t');
  assert.equal(count('saved_urls'),1);assert.equal(count('knowledge_content_revision'),1);
  const overwrite=await legacy({...request('https://example.org/new','Changed raw body'),strategy:'overwrite'});
  assert.equal(overwrite.result.status,'queued');assert.equal(overwrite.result.overwrite.state,'refresh_queued');
  assert.equal(overwrite.result.canonical.id,savedId);assert.equal(overwrite.result.canonical.canonical_id,canonical.canonical_id);
  assert.equal(revisionRow(itemRow(itemId).current_revision_id).body_text,'Changed raw body');assert.equal(count('knowledge_content_revision'),2);
  assert.equal(count('saved_urls'),1);assert.equal(count('knowledge_collection_event'),0);

  // Concurrent ask and skip requests both initially see a missing item. The
  // account lock must allow exactly one write and one read-only decision.
  const legacySql=(url,strategy,body,user=users[0],external=null)=>rpcSql('knowledge_capture_legacy',{
    p_user:user,p_capture:parseCapture({type:'url',content:url,channel:'web',capture:{contract_version:2,client_event_uuid:randomUUID(),
      capture_epoch:1,captured_at:new Date().toISOString(),capture_timezone:'UTC',intent:'import',processing_mode:'async',
      supplied_body:{format:'text',text:body,coverage:'unknown'}}}),p_options:{strategy,title:'Concurrent',external}});
  for(const strategy of ['ask','skip']) {
    const revisionsBefore=count('knowledge_content_revision'),jobsBefore=count('knowledge_job');
    const runs=await Promise.all([parallelSql(legacySql('https://example.org/race-'+strategy,strategy,'First body')),
      parallelSql(legacySql('https://example.org/race-'+strategy,strategy,'Second body'))]);
    const statuses=runs.map(x=>JSON.parse(x).status).sort();
    assert.deepEqual(statuses,[strategy==='ask'?'duplicate_needs_decision':'duplicate_skipped','queued'].sort());
    assert.equal(count('knowledge_content_revision'),revisionsBefore+1);assert.equal(count('knowledge_job'),jobsBefore+1);
  }
  const concurrentExternal=await Promise.all([
    parallelSql(legacySql('https://example.org/external-a','auto','One',users[0],{id:'shared-event'})),
    parallelSql(legacySql('https://example.org/external-b','auto','Two',users[0],{id:'shared-event'}))]);
  assert.deepEqual(concurrentExternal.map(x=>JSON.parse(x).status).sort(),['duplicate','queued']);
  assert.equal(count('saved_urls',"external_id='shared-event'"),1);
  const other=await legacy({...request('https://example.org/new'),external:{id:'legacy-1'}},users[1]);
  assert.equal(other.result.status,'queued');assert.notEqual(other.result.canonical.id,savedId);
  assert.equal(count('saved_urls',"external_id='legacy-1'"),2);

  // Synthetic trusted current original: an explicit bodyless overwrite queues
  // a refresh, retains the immutable original, and does not fake applied=true.
  cancelAll(); const trusted=randomUUID();
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version,source_metadata)
    VALUES(${quote(trusted)},${quote(users[0])},${quote(itemId)},'Trusted original',encode(sha256(convert_to('Trusted original','UTF8')),'hex'),
      'text','complete','public-web-extractor-v1','{"content_kind":"original"}');
    UPDATE content_item SET current_revision_id=${quote(trusted)},row_version=row_version+1 WHERE id=${quote(itemId)};`);
  const original=revisionRow(trusted),beforeJobs=count('knowledge_job');
  const refresh=await legacy({type:'url',content:'https://example.org/new',channel:'web',strategy:'overwrite'});
  assert.equal(refresh.result.status,'queued');assert.equal(refresh.result.overwrite.applied,false);
  assert.deepEqual(revisionRow(trusted),original);assert.equal(itemRow(itemId).current_revision_id,trusted);assert.equal(count('knowledge_job'),beforeJobs+1);
  assert.equal(count('knowledge_rule_score'),0);
  const leased=claim(1)[0];assert.ok(leased);
  const claimedVersion=jobRow(leased.job_id).extract_input_row_version;
  const nextRefresh=await legacy({type:'url',content:'https://example.org/new',channel:'web',strategy:'overwrite'});
  assert.equal(nextRefresh.result.status,'queued');
  assert.ok(itemRow(itemId).row_version>claimedVersion,'explicit refresh fences earlier fetch');
  assert.equal(jobRow(leased.job_id).state,'leased','old lease is not reopened or mutated');
  assert.equal(count('knowledge_job'),beforeJobs+2,'new work cannot be satisfied by a pre-request lease');
  cancelAll();const revisionsBeforeTrustedOverwrite=count('knowledge_content_revision'),jobsBeforeTrustedOverwrite=count('knowledge_job');
  const supplied=await legacy({...request('https://example.org/new','Different unverified full-page claim'),strategy:'overwrite'});
  assert.equal(supplied.result.status,'queued');assert.equal(itemRow(itemId).current_revision_id,trusted);assert.deepEqual(revisionRow(trusted),original);
  assert.equal(count('knowledge_content_revision'),revisionsBeforeTrustedOverwrite+1);assert.equal(count('knowledge_job'),jobsBeforeTrustedOverwrite+1);
  const waitingJob=sql(`SELECT id FROM knowledge_job WHERE item_id=${quote(itemId)} AND state='ready'`);
  sql(`UPDATE knowledge_job SET state='retry_wait',next_run_at=now()+interval '1 hour' WHERE id=${quote(waitingJob)}`);
  const retryTime=jobRow(waitingJob).next_run_at;
  const delayed=await legacy({type:'url',content:'https://example.org/new',channel:'web',strategy:'overwrite'});
  assert.equal(jobRow(waitingJob).next_run_at,retryTime,'explicit refresh must not bypass provider backoff');
  assert.equal(Date.parse(delayed.result.overwrite.next_attempt_at),Date.parse(retryTime));

  // Revocation, stale epoch, removed and unmapped rows all fail closed. No
  // retry/rebase or old writer can turn them back into successful captures.
  sql(`UPDATE knowledge_capture_account SET legacy_capture_enabled=false WHERE user_id=${quote(users[0])}`);
  let frozen=fullSnapshot(); const denied=await legacy(request('https://example.org/disabled'));
  assert.equal(denied.code,'LEGACY_CAPTURE_DISABLED');assert.equal(fullSnapshot(),frozen);
  sql(`UPDATE knowledge_capture_account SET legacy_capture_enabled=true,capture_epoch=2 WHERE user_id=${quote(users[0])}`);
  frozen=fullSnapshot();const stale=JSON.parse(await parallelSql(legacySql('https://example.org/stale','auto','Stale')));
  assert.equal(stale.code,'CAPTURE_EPOCH_CHANGED');assert.equal(fullSnapshot(),frozen);
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${quote(itemId)}`);
  frozen=fullSnapshot();assert.equal((await legacy(request('https://example.org/new'))).code,'ITEM_REMOVED');assert.equal(fullSnapshot(),frozen);
  const unmapped=randomUUID();sql(`INSERT INTO saved_urls(id,user_id,url,title,content,obsidian_path) VALUES(${quote(unmapped)},${quote(users[0])},'https://example.org/unmapped','Held','Original','deep/collision.md')`);
  frozen=fullSnapshot();assert.equal((await legacy(request('https://example.org/unmapped'))).code,'LEGACY_PROJECTION_BACKFILL_REQUIRED');assert.equal(fullSnapshot(),frozen);
  // Old fail-soft canonical writes can leave more than one soft pointer, or
  // a single M1 row without its canonical alias. Never adopt either by guess.
  const ambiguity=await legacy({...request('https://example.org/ambiguous'),external:{id:'ambiguous'}});
  const ambiguityItem=ambiguity.result.canonical.content_item_id,ambiguitySaved=ambiguity.result.canonical.id;
  const extra=randomUUID();
  sql(`INSERT INTO content_item(id,user_id,canonical_id,title_norm,saved_url_id) VALUES(${quote(extra)},${quote(users[0])},gen_random_uuid(),'Old M1',${quote(ambiguitySaved)})`);
  frozen=fullSnapshot();assert.equal((await legacy({...request('https://example.org/another'),external:{id:'ambiguous'}})).code,'IDENTITY_REVIEW_REQUIRED');assert.equal(fullSnapshot(),frozen);
  sql(`DELETE FROM content_item WHERE id=${quote(extra)};DELETE FROM knowledge_identity_alias WHERE item_id=${quote(ambiguityItem)}`);
  frozen=fullSnapshot();assert.equal((await legacy({...request('https://example.org/another'),external:{id:'ambiguous'}})).code,'LEGACY_IDENTITY_BACKFILL_REQUIRED');assert.equal(fullSnapshot(),frozen);
  const assetsBefore=count('source_asset');
  const bare=await legacy({type:'url',content:'https://example.org/bare-link',channel:'telegram'});
  assert.equal(bare.result.status,'queued');assert.equal(itemRow(bare.result.canonical.content_item_id).current_revision_id,null);
  assert.equal(count('source_asset'),assetsBefore+1);
  const note=await legacy({type:'text',content:'真正的原始笔记\n不是摘要。',channel:'telegram'});
  assert.equal(note.result.status,'queued');assert.equal(itemRow(note.result.canonical.content_item_id).url_norm,null);
  assert.equal(revisionRow(itemRow(note.result.canonical.content_item_id).current_revision_id).body_text,'真正的原始笔记\n不是摘要。');
  assert.equal(count('source_asset'),assetsBefore+2);
  const noteDuplicate=await legacy({type:'text',content:'真正的原始笔记\n不是摘要。',channel:'telegram'});
  assert.equal(noteDuplicate.result.status,'duplicate');assert.equal(noteDuplicate.result.canonical.id,note.result.canonical.id);
  assert.equal(count('knowledge_collection_event'),0);
  console.log('PASS: real PostgreSQL legacy adapter, preserved titles/external IDs/short bytes, atomic strategy and external races, immutable originals, explicit refresh, epoch/revocation/ownership/held-row denial, no heatmap or scores. Synthetic fixtures only.');

} finally {
  if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`);
}
