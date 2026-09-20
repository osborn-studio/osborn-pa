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
      VALUES(${quote(id)},${quote(user)},${quote(url)},'Old title',${quote(body)},'legacy','web',${quote('deep/'+id+'.md')},'2023-04-01T01:02:03Z','2024-01-02T00:00:00Z','2024-02-03T00:00:00Z','Original summary')`);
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
  assert.equal(item.saved_url_id,firstId); assert.equal(item.canonical_path,'deep/'+firstId+'.md');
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
  // Real path conflicts are held, never two canonical IDs for one Markdown.
  const pathId=add('https://example.org/path-collision');
  sql(`UPDATE saved_urls SET obsidian_path=${quote(item.canonical_path)} WHERE id=${quote(pathId)}`);
  const planned=()=>rpcNow('knowledge_legacy_import_plan',{p_user:users[0],p_limit:100}).rows;
  const plannedRow=id=>planned().find(x=>x.id===id);
  const applyRow=(id,url)=>rpcNow('knowledge_legacy_import_apply',params({...plannedRow(id),url_norm:url}));
  assert.equal(applyRow(pathId,'https://example.org/path-collision').code,'LEGACY_PATH_REVIEW_REQUIRED');
  assert.equal(count('content_item',`saved_url_id=${quote(pathId)}`),0);
  // Typed columns must fail closed on schema drift, never silently lose a body.
  sql('ALTER TABLE saved_urls RENAME COLUMN content TO content_unexpected');
  fails(rpcSql('knowledge_legacy_import_plan',{p_user:users[0]}),/does not exist/);
  const driftHash=sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${quote(pathId)}`);
  fails(rpcSql('knowledge_legacy_import_apply',params({id:pathId,source_hash:driftHash,url_norm:'https://example.org/path-collision'})),/has no field|does not exist/);
  sql('ALTER TABLE saved_urls RENAME COLUMN content_unexpected TO content');
  // Whole-row fingerprints are independent of the caller connection timezone.
  const utcPlan=planned();
  const nzPlan=JSON.parse(sql(`SET timezone='Pacific/Auckland'; ${rpcSql('knowledge_legacy_import_plan',{p_user:users[0],p_limit:100})}`));
  assert.deepEqual(nzPlan.rows,utcPlan);
  // Blank/unread rows and unsafe paths preserve provenance without inventing a revision.
  const blankId=add('https://example.org/blank','');
  sql(`UPDATE saved_urls SET content=NULL,read_at=NULL,channel=NULL,obsidian_path='/unsafe/original.md' WHERE id=${quote(blankId)}`);
  const blank=applyRow(blankId,'https://example.org/blank');assert.equal(blank.status,'imported');
  assert.equal(itemRow(blank.item_id).current_revision_id,null);
  assert.equal(count('knowledge_reader_state',`item_id=${quote(blank.item_id)}`),0);
  assert.match(itemRow(blank.item_id).canonical_path,/^00-inbox\/[0-9a-f-]+\.md$/);
  assert.equal(sql(`SELECT metadata->>'legacy_obsidian_path' FROM source_asset WHERE content_item_id=${quote(blank.item_id)}`),'/unsafe/original.md');
  const bigId=add('https://example.org/oversize');
  sql(`UPDATE saved_urls SET content=repeat('x',2*1024*1024+1) WHERE id=${quote(bigId)}`);
  assert.equal(applyRow(bigId,'https://example.org/oversize').code,'LEGACY_BODY_TOO_LARGE');
  const shortId=add('https://xhslink.com/a/import-fixture');
  const short=applyRow(shortId,'https://xhslink.com/a/import-fixture');
  assert.equal(itemRow(short.item_id).identity_state,'pending_resolution');assert.equal(count('knowledge_job'),0);
  const aliasId=add('https://example.org/first?utm_source=another');
  assert.equal(applyRow(aliasId,'https://example.org/first').code,'LEGACY_IDENTITY_REVIEW_REQUIRED');
  sql(`UPDATE saved_urls SET summary='Later legacy edit' WHERE id=${quote(firstId)}`);
  assert.equal(applyRow(firstId,'https://example.org/first').code,'LEGACY_REIMPORT_REVIEW_REQUIRED');
  fails(`DELETE FROM content_item WHERE id=${quote(item.id)}`,/violates foreign key constraint/);
  assert.equal(count('knowledge_legacy_import',`item_id=${quote(item.id)}`),1);

  // Common APFS collisions: case and canonically equivalent Unicode names.
  const composedId=add('https://example.org/composed');
  sql(`UPDATE saved_urls SET obsidian_path='Deep/Café.md' WHERE id=${quote(composedId)}`);
  assert.equal(applyRow(composedId,'https://example.org/composed').status,'imported');
  const decomposedId=add('https://example.org/decomposed');
  sql(`UPDATE saved_urls SET obsidian_path=${quote('deep/Cafe\u0301.md')} WHERE id=${quote(decomposedId)}`);
  assert.equal(applyRow(decomposedId,'https://example.org/decomposed').code,'LEGACY_PATH_REVIEW_REQUIRED');

  // The actual production note_clip / note: representation has exact-body
  // identity without exporting the note body to the planning CLI.
  const noteBody='  \r\n用户自己的旧笔记，逐字保留。\r\n  '; // leading/trailing whitespace and CRLF identity parity
  const noteId=add('note:legacy-one',noteBody);
  sql(`UPDATE saved_urls SET source_type='note_clip' WHERE id=${quote(noteId)}`);
  const notePlan=await planLegacyImport({rpc,userId:users[0],project});
  const noteRow=notePlan.rows.find(x=>x.id===noteId);
  assert.equal(noteRow.identity_kind,'body');assert.equal(noteRow.state,'ready');assert.equal(noteRow.url_norm,null);
  assert.ok(!JSON.stringify(notePlan).includes(noteBody));
  const note=rpcNow('knowledge_legacy_import_apply',params(noteRow));assert.equal(note.status,'imported');
  assert.equal(itemRow(note.item_id).url_norm,null);assert.equal(itemRow(note.item_id).identity_signal,'body');
  assert.equal(revisionRow(note.revision_id).body_text,noteBody);assert.equal(revisionRow(note.revision_id).extraction_state,'partial');
  assert.equal(sql(`SELECT kind FROM source_asset WHERE content_item_id=${quote(note.item_id)}`),'text');
  const sameNoteId=add('note:legacy-duplicate',noteBody);
  sql(`UPDATE saved_urls SET source_type='note_clip' WHERE id=${quote(sameNoteId)}`);
  const duplicateNotes=await planLegacyImport({rpc,userId:users[0],project});
  assert.ok(duplicateNotes.rows.filter(x=>[noteId,sameNoteId].includes(x.id)).every(x=>x.reason==='exact_body_collision'));
  assert.equal(applyRow(sameNoteId,null).code,'LEGACY_IDENTITY_REVIEW_REQUIRED');
  const noBodyNote=add('note:empty','');sql(`UPDATE saved_urls SET source_type='note_clip' WHERE id=${quote(noBodyNote)}`);
  assert.equal(applyRow(noBodyNote,null).code,'LEGACY_NOTE_REVIEW_REQUIRED');
  assert.equal(rpcNow('knowledge_legacy_import_apply',{...params(plannedRow(pathId)),p_url_norm:null}).code,'LEGACY_NOTE_REVIEW_REQUIRED');
  const noteRecapture=capture({...input('ignored'),type:'text',content:noteBody});
  assert.equal(noteRecapture.canonical.content_item_id,note.item_id);assert.equal(noteRecapture.status,'duplicate');

  // A real future manual capture can resolve the same canonical identity.
  const captured=capture(input(firstRow.url_norm));
  assert.equal(captured.status,'duplicate'); assert.equal(captured.canonical.content_item_id,item.id);
  assert.equal(count('knowledge_collection_event'),2); assert.equal(count('content_item'),7);
  sql(`UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${quote(users[0])}`);
  assert.equal(rpcNow('knowledge_legacy_import_apply',params(firstRow)).code,'CAPTURE_EPOCH_CHANGED');
  fails(file(rollback),/nonempty legacy import/);
  console.log(JSON.stringify({passed:true,fixture:'disposable local PostgreSQL17; synthetic legacy rows',checks:[
    'read-only bounded plan','migration replay/empty rollback','service-only RPCs/no table access','whole-row fingerprint CAS',
    'byte-exact old body/path/date preservation','no fabricated completeness/score/heatmap','reader ownership/read history',
    'idempotent replay','concurrent import one canonical identity','cross-user soft pointer refused','old writer change rejected',
    'atomic rollback on injected failure','normalized collision held for review','non-web URLs held','real recapture same identity',
    'epoch change rejects stale plan','path collision refuses import','case/NFC path collision','note_clip exact body identity and recapture','duplicate/empty notes held','schema drift fails closed','timezone-independent fingerprint','null/oversize/unsafe/short-link cases','receipt blocks item deletion','nonempty rollback preserves data'
  ]}));
} finally { if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`); }
