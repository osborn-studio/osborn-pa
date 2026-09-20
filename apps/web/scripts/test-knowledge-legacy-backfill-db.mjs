import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { planLegacyImport, applyLegacyImport } from './knowledge-legacy-backfill.mjs';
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
const database = `pa_import_test_${randomUUID().replaceAll('-', '')}`;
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
  const add = (url, body='原始字节 **保持不变**\n第二段', user=users[0]) => {
    const id=randomUUID();
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content,source_type,channel,obsidian_path,created_at,read_at,starred_at,summary)
      VALUES(${quote(id)},${quote(user)},${quote(url)},'Old title',${quote(body)},'legacy','web','deep/保留原路径.md','2023-04-01T01:02:03Z','2024-01-02T00:00:00Z','2024-02-03T00:00:00Z','Original summary')`);
    return id;
  };
  const firstId=add('https://example.org/first?utm_source=legacy#anchor');
  add('https://example.org/collision?utm_source=a'); add('https://example.org/collision?utm_source=b');
  add('obsidian://open?vault=Private&file=note');
  const concurrentId=add('https://example.org/concurrent');
  const changedId=add('https://example.org/changed');
  const foreignId=add('https://example.org/foreign', 'Other user original',users[1]);
  const snapshotLegacy=()=>sql('SELECT jsonb_build_object(\'saved\',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM saved_urls s),\'queue\',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q))');
  const before=snapshotLegacy();
  const project='https://synthetic.supabase.co';
  const manifest=await planLegacyImport({rpc,userId:users[0],project});
  assert.equal(count('knowledge_capture_account'),0); // truly read-only planning
  assert.equal(count('content_item'),0);
  assert.equal(manifest.rows.length,6); assert.equal(manifest.rows.filter(x=>x.state==='review').length,3);
  assert.ok(manifest.rows.every(x=>!('body_text' in x)&&!('content' in x)&&!('title' in x)));
  const firstRow=manifest.rows.find(x=>x.id===firstId);
  assert.equal(firstRow.url_norm,'https://example.org/first');
  const params=row=>({p_user:users[0],p_saved_id:row.id,p_source_hash:row.source_hash,p_url_norm:row.url_norm,p_capture_epoch:manifest.capture_epoch});
  const result=rpcNow('knowledge_legacy_import_apply',params(firstRow));
  assert.equal(result.status,'imported'); const item=itemRow(result.item_id);
  assert.equal(item.saved_url_id,firstId); assert.equal(item.canonical_path,'deep/保留原路径.md');
  assert.equal(item.row_version,1); assert.equal(item.identity_version,'capture-v1');
  assert.equal(Date.parse(item.first_seen_at),Date.parse('2023-04-01T01:02:03Z'));
  const reader=await createReaderQueries(readerDatabase(),users[0]).item(item.id);
  assert.equal(reader.revision.body_text,'原始字节 **保持不变**\n第二段');
  assert.equal(reader.revision.extraction_state,'partial'); assert.equal(reader.revision.source_metadata.content_kind,'unverified');
  assert.equal(reader.score,null); assert.equal(reader.reader.completed_at,null); assert.ok(reader.reader.opened_at);
  assert.equal(await createReaderQueries(readerDatabase(),users[1]).item(item.id),null);
  assert.equal(snapshotLegacy(),before);
  for (const table of ['knowledge_job','knowledge_collection_event','knowledge_capture_receipt','knowledge_rule_score']) assert.equal(count(table),0);
  assert.equal(rpcNow('knowledge_legacy_import_apply',params(firstRow)).status,'already_imported');
  assert.equal(count('knowledge_content_revision'),1);
  assert.equal(rpcNow('knowledge_legacy_import_apply',{...params(firstRow),p_source_hash:'a'.repeat(64)}).code,'LEGACY_ROW_CHANGED');
  assert.equal(rpcNow('knowledge_legacy_import_apply',{...params(firstRow),p_user:users[1]}).code,'LEGACY_ROW_MISSING');
  assert.equal(rpcNow('knowledge_legacy_import_apply',{...params(firstRow),p_saved_id:foreignId}).code,'LEGACY_ROW_MISSING');
  const concurrent=manifest.rows.find(x=>x.id===concurrentId);
  const imports=(await Promise.all([1,2].map(()=>parallelSql(rpcSql('knowledge_legacy_import_apply',params(concurrent)))))).map(JSON.parse);
  assert.deepEqual(imports.map(x=>x.status).sort(),['already_imported','imported']);
  assert.equal(new Set(imports.map(x=>x.item_id)).size,1);
  const changed=manifest.rows.find(x=>x.id===changedId);
  sql(`UPDATE saved_urls SET content='Updated by old writer' WHERE id=${quote(changedId)}`);
  assert.equal(rpcNow('knowledge_legacy_import_apply',params(changed)).code,'LEGACY_ROW_CHANGED');
  assert.equal(count('content_item',`saved_url_id=${quote(changedId)}`),0);
  const refreshed=await planLegacyImport({rpc,userId:users[0],project});
  const nextRow=refreshed.rows.find(x=>x.id===changedId);
  const frozenCounts=[count('content_item'),count('knowledge_content_revision'),count('knowledge_legacy_import')];
  sql(`CREATE FUNCTION reject_import() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'INJECTED_FAILURE'; END $$;
    CREATE TRIGGER reject_import BEFORE INSERT ON knowledge_legacy_import FOR EACH ROW EXECUTE FUNCTION reject_import()`);
  fails(rpcSql('knowledge_legacy_import_apply',params(nextRow)),/INJECTED_FAILURE/);
  assert.deepEqual([count('content_item'),count('knowledge_content_revision'),count('knowledge_legacy_import')],frozenCounts);
  sql('DROP TRIGGER reject_import ON knowledge_legacy_import; DROP FUNCTION reject_import()');
  const outcomes=[];
  const summary=await applyLegacyImport({rpc,manifest:refreshed,project,onResult:async value=>outcomes.push(value)});
  assert.deepEqual(summary,{imported:1,already_imported:2,review:3,conflict:0,uncertain:0});
  assert.equal(count('knowledge_collection_event'),0); assert.equal(count('knowledge_capture_receipt'),0); assert.equal(count('articles_queue'),0);
  // A real future manual capture can resolve the same canonical identity.
  const captured=capture(input(firstRow.url_norm));
  assert.equal(captured.status,'duplicate'); assert.equal(captured.canonical.content_item_id,item.id);
  assert.equal(count('knowledge_collection_event'),1); assert.equal(count('content_item'),3);
  sql(`UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${quote(users[0])}`);
  assert.equal(rpcNow('knowledge_legacy_import_apply',params(firstRow)).code,'CAPTURE_EPOCH_CHANGED');
  fails(file(rollback),/nonempty legacy import/);
  console.log(JSON.stringify({passed:true,fixture:'disposable local PostgreSQL17; synthetic legacy rows',checks:[
    'read-only bounded plan','migration replay/empty rollback','service-only RPCs/no table access','whole-row fingerprint CAS',
    'byte-exact old body/path/date preservation','no fabricated completeness/score/heatmap','reader ownership/read history',
    'idempotent replay','concurrent import one canonical identity','cross-user soft pointer refused','old writer change rejected',
    'atomic rollback on injected failure','normalized collision held for review','non-web URLs held','real recapture same identity',
    'epoch change rejects stale plan','nonempty rollback preserves data'
  ]}));
} finally { if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`); }
