import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';
import { createStaticTransport, extractPublicArticle, hashText } from '../app/api/lib/knowledge/public-extractor.js';
import { runExtractBatch } from './knowledge-extract-worker.mjs';
import { runScoreBatch } from './knowledge-score-worker.mjs';
import { createReaderQueries } from '../app/api/lib/knowledge/reader-queries.js';
import { SCORING_IDENTITY } from '../app/api/lib/knowledge/article-quality/index.js';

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
const database = `pa_materialization_test_${randomUUID().replaceAll('-', '')}`;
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

// Synthetic pages: labelled synthetic, never fetched from a network.
const paragraph = (seed, length = 220) => `第${seed}段：本段用于合成测试，讨论技术研究、实验证据与方法论，包含数据、对照与结论。`.repeat(Math.ceil(length / 40)).slice(0, length);
const page = ({ paragraphs = 6, extra = '', title = '合成长文（synthetic fixture）' } = {}) =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body><nav><a href="/">首页</a></nav>
  <article><h1>${title}</h1>${Array.from({ length: paragraphs }, (_, i) => `<p>${paragraph(i + 1)}</p>`).join('')}${extra}</article>
  <script>window.leak="SECRET_SCRIPT"</script></body></html>`;
const routes = {
  'https://synthetic-public.test/complete': { body: page() },
  'https://synthetic-public.test/complete-v2': { body: page({ paragraphs: 7, title: '合成长文第二版（synthetic fixture）' }) },
  'https://synthetic-public.test/partial': { body: page({ extra: '<p><a href="/p2">阅读全文</a></p>' }) },
  'https://synthetic-public.test/forbidden': { status: 403 },
  'https://synthetic-public.test/missing': { status: 404 },
  'https://synthetic-public.test/down': { status: 503 },
};
const lookup = (host, options, callback) => callback(null, [{ address: host === 'synthetic-public.test' ? '203.0.114.7' : '10.0.0.1', family: 4 }]);
// The '.test' TLD is reserved and refused by URL policy; map it to an allowed synthetic host name only inside this harness.
const transport = createStaticTransport(url => routes[url.href.replace('https://synthetic-public.example-fixture.com', 'https://synthetic-public.test')]);
const hostLookup = (host, options, callback) => lookup(host === 'synthetic-public.example-fixture.com' ? 'synthetic-public.test' : host, options, callback);
const extract = url => extractPublicArticle(url, { lookup: hostLookup, transport });
const publicUrl = path => `https://synthetic-public.example-fixture.com/${path}`;

const migration = '../../../supabase/migrations/20260920150000_knowledge_extraction_jobs.sql';
const rollback = '../../../supabase/rollbacks/20260920150000_knowledge_extraction_jobs.sql';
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
      created_at timestamptz DEFAULT now(),obsidian_path text,title text,content text,source_type text,channel text,tags text[],author text);
    CREATE TABLE articles_queue(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),title text NOT NULL,content text NOT NULL,
      folder text NOT NULL,filename text NOT NULL,user_id uuid NOT NULL,source_url text,status text DEFAULT 'pending',
      tags text[],input_type text CHECK(input_type IN ('article','note_clip')),channel text,retry_count integer DEFAULT 0,synced_at timestamptz,
      CONSTRAINT articles_queue_status_check ${statusCheck});`);
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const name of ['20260913160000_knowledge_foundation.sql', '20260913161000_knowledge_reader_commands.sql', '20260913162000_knowledge_score_jobs.sql',
    '20260913163000_knowledge_activity.sql', '20260913163500_knowledge_revision_hash_guard.sql', '20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  sql(file('../../../supabase/migrations/20260913165000_knowledge_capture.sql'));
  // Migration replay is idempotent; the structural rollback works only while empty.
  sql(file(migration)); sql(file(migration)); sql(file(rollback)); sql(file(migration));
  for (const role of ['anon', 'authenticated']) {
    const names = JSON.parse(sql(`SELECT jsonb_agg(p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'knowledge_extract_%'`));
    assert.equal(names.length, 6);
    for (const name of names) assert.equal(sql(`SELECT has_function_privilege('${role}',${quote(name)},'EXECUTE')`), 'f');
    fails(`SET ROLE ${role}; SELECT public.knowledge_extract_jobs_claim()`, /permission denied/);
  }

  // ── Capture -> claim -> real extractor -> publication ───────────────────
  const first = capture(input(publicUrl('complete')));
  const item = first.canonical.content_item_id;
  assert.equal(first.canonical.revision_id, null); assert.equal(first.processing.extraction_state, 'link_only');
  const textCapture = capture({ ...input('ignored'), type: 'text', content: '纯文本笔记不走公网提取。' });
  const shortLink = capture(input('https://xhslink.com/a/synthetic'));
  assert.equal(count('knowledge_job', `kind='extract'`), 3);
  const before = snapshot();
  const claimed = claim();
  assert.equal(claimed.length, 1); assert.equal(claimed[0].kind, 'extract'); // text notes and pending short links are never claimed
  const meta = rpcNow('knowledge_extract_job_input', fence(claimed[0]));
  assert.deepEqual({ kind: meta.kind, url: meta.url, candidate: meta.candidate, current: meta.current, epoch: meta.capture_epoch }, { kind: 'extract', url: publicUrl('complete'), candidate: null, current: null, epoch: 1 });
  assert.ok(!('body_text' in meta));
  rpcFails('knowledge_extract_job_input', { ...fence(claimed[0]), p_lease_token: randomUUID() });
  fails(rpcSql('knowledge_score_job_input', fence(claimed[0])), /SCORE_LEASE_LOST/); // an extract lease is not a score lease
  // Unclaimed rows stay in place; release the lease and run the REAL worker end to end.
  sql(`UPDATE knowledge_job SET state='ready',lease_token=null,lease_until=null,attempts=0 WHERE id=${quote(claimed[0].job_id)}`);
  const summary = await runExtractBatch({ rpc, extract, domain: 'technology', concurrency: 1 });
  assert.deepEqual(summary, { claimed: 1, complete: 1, partial: 0, blocked: 0, failed: 0, retried: 0 });
  const job = jobRow(claimed[0].job_id);
  assert.equal(job.state, 'succeeded'); assert.equal(job.lease_token, null); assert.ok(job.extract_completed_token && job.extract_completed_until);
  const published = revisionRow(job.extract_published_revision_id);
  assert.equal(published.extraction_state, 'complete'); assert.equal(published.extractor_version, 'public-web-extractor-v1');
  assert.equal(published.format, 'markdown'); assert.equal(published.language, 'zh-CN'); assert.equal(published.domain, 'technology');
  assert.equal(published.source_metadata.content_kind, 'original'); assert.equal(published.source_metadata.article_format, 'longform');
  assert.equal(published.source_metadata.original_title, '合成长文（synthetic fixture）');
  assert.equal(published.source_metadata.receipt_id, first.capture.receipt_id); assert.equal(published.source_metadata.capture_epoch, 1);
  assert.equal(published.body_hash, hashText(published.body_text)); assert.ok(published.body_text.includes('第6段'));
  assert.ok(!published.body_text.includes('SECRET_SCRIPT') && !/<[a-z!/]/i.test(published.body_text)); // non-executable text
  assert.deepEqual(job.extract_result, { ...job.extract_result, ok: true, revision_id: published.id, extraction_state: 'complete', current_updated: true, stale: false, reused_revision: false });
  const current = itemRow(item);
  assert.equal(current.current_revision_id, published.id); assert.equal(current.row_version, 2); assert.equal(current.content_hash, published.body_hash);
  const scoreJobs = JSON.parse(sql(`SELECT json_agg(j) FROM knowledge_job j WHERE kind='score' AND item_id=${quote(item)}`));
  assert.equal(scoreJobs.length, 1); assert.equal(scoreJobs[0].revision_id, published.id); assert.equal(scoreJobs[0].id, job.extract_result.score_job_id);
  assert.equal(scoreJobs[0].dedupe_key, `score:${published.id}:${SCORING_IDENTITY.engine_hash}:${SCORING_IDENTITY.config_hash}:${SCORING_IDENTITY.normalization_version}`);
  assert.equal(scoreJobs[0].payload.extract_job_id, job.id); assert.equal(scoreJobs[0].payload.receipt_id, first.capture.receipt_id);
  assert.equal(snapshot(), before); // receipts, collection events, saved_urls and queue projection untouched
  // Dedicated materialization migration is additive and repeatable.
  const materialMigration='../../../supabase/migrations/20260921000000_knowledge_materialization.sql';
  sql('ALTER INDEX uq_capture_queue_item_version RENAME TO materialization_test_old_index');
  // Predicate/columns, not index name, are the real prerequisite.
  sql(file(materialMigration)); sql(file(materialMigration));
  sql('DROP INDEX materialization_test_old_index');
  fails(file(materialMigration),/MATERIALIZATION_SCHEMA_REQUIRED/);
  sql('CREATE UNIQUE INDEX uq_capture_queue_item_version ON articles_queue(user_id,canonical_item_id,canonical_row_version) WHERE canonical_item_id IS NOT NULL');
  sql(file(materialMigration));
  for(const role of ['anon','authenticated']) {
    for(const name of JSON.parse(sql(`SELECT jsonb_agg(p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'knowledge_materialization_%'`))) {
      assert.equal(sql(`SELECT has_function_privilege('${role}',${quote(name)},'EXECUTE')`),'f');
    }
  }
  fails('SET ROLE service_role;SELECT * FROM knowledge_materialization_receipt',/permission denied/);
  const scope={p_user:users[0],p_epoch:1};
  const list=(more={})=>rpcNow('knowledge_materialization_list',{...scope,...more});
  const snap=(target=item,more={})=>rpcNow('knowledge_materialization_snapshot',{...scope,p_item:target,...more});
  assert.deepEqual(list(),[item]);
  assert.deepEqual(list({p_after:item}),[]);
  const queueBeforeRecapture=sql('SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q');
  const recaptureComplete=capture(input(publicUrl('complete')));
  assert.equal(recaptureComplete.status,'duplicate');
  assert.equal(sql('SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q'),queueBeforeRecapture);
  const document=snap();
  assert.deepEqual(snap(),document);
  assert.equal(document.document_hash,hashText(document.markdown));
  assert.equal(document.revision_id,published.id);
  assert.equal(document.canonical_path,current.canonical_path);
  assert.ok(document.markdown.endsWith(published.body_text));
  assert.match(document.markdown,/extraction_state: "complete"/);
  assert.match(document.markdown,/canonical_id:/);
  assert.equal(document.markdown.includes('Unverified capture'),false);
  const waitingBefore=sql(`SELECT row_to_json(q) FROM articles_queue q WHERE id=${quote(first.materialization.queue_id)}`);
  const untouched=()=>sql(`SELECT jsonb_build_object('receipts',(SELECT jsonb_agg(r ORDER BY id) FROM knowledge_capture_receipt r),
    'events',(SELECT jsonb_agg(e ORDER BY id) FROM knowledge_collection_event e),'saved',(SELECT jsonb_agg(s ORDER BY id) FROM saved_urls s),
    'revision',(SELECT jsonb_agg(r ORDER BY id) FROM knowledge_content_revision r))`);
  const originals=untouched();
  const device=randomUUID();
  const ackArgs={...scope,p_device:device,p_item:item,p_snapshot_token:document.snapshot_token,p_document_hash:document.document_hash};
  rpcFails('knowledge_materialization_ack',{...ackArgs,p_snapshot_token:'f'.repeat(64)},/MATERIALIZATION_SNAPSHOT_CHANGED/);
  rpcFails('knowledge_materialization_ack',{...ackArgs,p_document_hash:'f'.repeat(64)},/MATERIALIZATION_SNAPSHOT_CHANGED/);
  rpcFails('knowledge_materialization_ack',{...ackArgs,p_epoch:2},/MATERIALIZATION_EPOCH_CHANGED/);
  rpcFails('knowledge_materialization_snapshot',{...scope,p_item:item,p_user:users[1]},/MATERIALIZATION_EPOCH_CHANGED|MATERIALIZATION_UNAVAILABLE/);
  rpcFails('knowledge_materialization_snapshot',{...scope,p_item:textCapture.canonical.content_item_id},/MATERIALIZATION_UNAVAILABLE/);
  rpcFails('knowledge_materialization_snapshot',{...scope,p_item:shortLink.canonical.content_item_id},/MATERIALIZATION_UNAVAILABLE/);
  for(const field of ['row_version','canonical_path','removed_at']) {
    sql(`UPDATE content_item SET ${field}=${field==='row_version'?'row_version+1':field==='canonical_path'?"'another-path.md'":"now()"} WHERE id=${quote(item)}`);
    rpcFails('knowledge_materialization_ack',ackArgs,/MATERIALIZATION_SNAPSHOT_CHANGED|MATERIALIZATION_UNAVAILABLE/);
    sql(`UPDATE content_item SET row_version=${current.row_version},canonical_path=${quote(current.canonical_path)},removed_at=null WHERE id=${quote(item)}`);
  }
  const duplicatePathItem=textCapture.canonical.content_item_id;
  const duplicatePathBefore=itemRow(duplicatePathItem).canonical_path;
  sql(`UPDATE content_item SET canonical_path=upper(${quote(current.canonical_path)}) WHERE id=${quote(duplicatePathItem)}`);
  rpcFails('knowledge_materialization_snapshot',{...scope,p_item:item},/MATERIALIZATION_PATH_CONFLICT/);
  sql(`UPDATE content_item SET canonical_path=${quote(duplicatePathBefore)} WHERE id=${quote(duplicatePathItem)}`);
  for(const badPath of ['../evil.md','/absolute.md','a//b.md','a\\b.md','a:/b.md','a /b.md','.secret.md']) {
    sql(`UPDATE content_item SET canonical_path=${quote(badPath)} WHERE id=${quote(item)}`);
    rpcFails('knowledge_materialization_snapshot',{...scope,p_item:item},/MATERIALIZATION_PATH_CONFLICT/);
  }
  sql(`UPDATE content_item SET canonical_path=${quote(current.canonical_path)} WHERE id=${quote(item)}`);
  for(const status of ['pending','processing','failed']) {
    sql(`UPDATE articles_queue SET status=${quote(status)} WHERE id=${quote(first.materialization.queue_id)}`);
    rpcFails('knowledge_materialization_snapshot',{...scope,p_item:item},/MATERIALIZATION_LEGACY_WRITER_ACTIVE/);
    sql(`UPDATE articles_queue SET status='waiting_for_body' WHERE id=${quote(first.materialization.queue_id)}`);
  }
  // An unexpected current-version waiting row is refused rather than destroying
  // its bytes; operator reconciliation is explicit, not an infinite blind retry.
  const unexpectedQueue=randomUUID();
  sql(`INSERT INTO articles_queue(id,user_id,title,content,folder,filename,status,canonical_item_id,canonical_revision_id,canonical_row_version,available_after)
    VALUES(${quote(unexpectedQueue)},${quote(users[0])},'unexpected','KEEP ORIGINAL','00-inbox','unexpected.md','waiting_for_body',${quote(item)},${quote(published.id)},${current.row_version},now())`);
  rpcFails('knowledge_materialization_ack',ackArgs,/MATERIALIZATION_QUEUE_CONFLICT/);
  assert.equal(sql(`SELECT content FROM articles_queue WHERE id=${quote(unexpectedQueue)}`),'KEEP ORIGINAL');
  sql(`DELETE FROM articles_queue WHERE id=${quote(unexpectedQueue)}`); // Disposable test fixture only.
  // Top-level canonical path must also fence a legacy queue with folder '.'.
  sql(`UPDATE content_item SET canonical_path='root-note.md' WHERE id=${quote(item)};
    INSERT INTO articles_queue(id,user_id,title,content,folder,filename,status)
    VALUES(${quote(unexpectedQueue)},${quote(users[0])},'legacy','KEEP ORIGINAL','.','root-note.md','pending')`);
  rpcFails('knowledge_materialization_snapshot',{...scope,p_item:item},/MATERIALIZATION_LEGACY_WRITER_ACTIVE/);
  sql(`DELETE FROM articles_queue WHERE id=${quote(unexpectedQueue)}; UPDATE content_item SET canonical_path=${quote(current.canonical_path)} WHERE id=${quote(item)}`);
  // Exact bytes from REAL database rendering are written by the actual Python
  // local writer in an isolated temporary vault, never a user's real vault.
  const localWriter=`import importlib.util,json,sys,tempfile,pathlib
spec=importlib.util.spec_from_file_location('m','apps/web/scripts/knowledge-materialize.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
s=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as temp:
 root=str(pathlib.Path(temp).resolve())
 with m.vault_session(root,{'user_id':s['user_id'],'device_id':'test-device','project':'disposable-postgres'}) as fd:
  assert m.write_snapshot(fd,s,s['user_id'],s['capture_epoch'],s['item_id'])=='created'
  assert m.write_snapshot(fd,s,s['user_id'],s['capture_epoch'],s['item_id'])=='identical'
  assert (pathlib.Path(root)/s['canonical_path']).read_bytes()==s['markdown'].encode('utf-8')
print('verified exact database Markdown on temporary disk')`;
  assert.match(execFileSync('python3',['-c',localWriter],{input:JSON.stringify(document),encoding:'utf8'}),/verified exact/);
  const acknowledgements=await Promise.all([device,randomUUID()].map(id=>parallelSql(rpcSql('knowledge_materialization_ack',{...ackArgs,p_device:id})).then(JSON.parse)));
  assert.ok(acknowledgements.every(a=>a.status==='verified_at_ack'));
  assert.equal(acknowledgements[0].queue_id,acknowledgements[1].queue_id);
  const againAck=rpcNow('knowledge_materialization_ack',ackArgs);
  assert.equal(againAck.queue_id,acknowledgements[0].queue_id);
  assert.equal(count('knowledge_materialization_receipt'),2);
  assert.equal(sql(`SELECT row_to_json(q) FROM articles_queue q WHERE id=${quote(first.materialization.queue_id)}`),waitingBefore);
  assert.equal(untouched(),originals);
  assert.equal(count('articles_queue',"status='pending'"),0);
  const projected=JSON.parse(sql(`SELECT row_to_json(q) FROM articles_queue q WHERE id=${quote(againAck.queue_id)}`));
  assert.equal(projected.content,document.markdown);assert.equal(projected.status,'synced');assert.ok(projected.synced_at);
  assert.equal(projected.canonical_revision_id,published.id);assert.equal(projected.canonical_row_version,current.row_version);
  assert.deepEqual(list(),[item]); // Don't hide acknowledged files: next local scan detects edits/deletions.
  sql(`UPDATE articles_queue SET content='unexpected writer bytes' WHERE id=${quote(projected.id)}`);
  rpcFails('knowledge_materialization_ack',ackArgs,/MATERIALIZATION_QUEUE_CONFLICT/);
  sql(`UPDATE articles_queue SET content=${quote(document.markdown)} WHERE id=${quote(projected.id)}`);
  // Public worker partial is retained in Cloud but never materialized as full.
  const partialCapture=capture(input(publicUrl('partial')));
  await runExtractBatch({rpc,extract:async()=>({...await extract(publicUrl('complete')),outcome:'partial',reason_code:'test_partial',article_format:undefined}),concurrency:1});
  const partialItem=partialCapture.canonical.content_item_id;
  assert.equal(revisionRow(itemRow(partialItem).current_revision_id).extraction_state,'partial');
  assert.ok(!list().includes(partialItem));
  rpcFails('knowledge_materialization_snapshot',{...scope,p_item:partialItem},/MATERIALIZATION_UNAVAILABLE/);
  // Same URL under another account has independent identity and cannot ACK our item.
  const other=capture(input(publicUrl('complete')),users[1]);
  await runExtractBatch({rpc,extract,concurrency:1});
  const otherScope={p_user:users[1],p_epoch:1};
  assert.deepEqual(rpcNow('knowledge_materialization_list',otherScope),[other.canonical.content_item_id]);
  rpcFails('knowledge_materialization_ack',{...ackArgs,p_user:users[1]},/MATERIALIZATION_UNAVAILABLE/);
  // Real device-grant transaction, layered over the existing SQL materializer.
  const grantMigration='../../../supabase/migrations/20260924230000_materializer_device_grants.sql';
  sql(file(grantMigration)); sql(file(grantMigration));
  // 2026-10-06 imported-body materialization: public-web documents stay byte-for-byte identical, a
  // capture with a same-version waiting_for_body row stays ineligible, and old callers keep working.
  const importedMigration='../../../supabase/migrations/20261006150000_knowledge_materialization_imported.sql';
  sql(file(importedMigration)); sql(file(importedMigration));
  assert.deepEqual(list(),[item]);
  assert.deepEqual(snap(),document);
  rpcFails('knowledge_materialization_snapshot',{...scope,p_item:textCapture.canonical.content_item_id},/MATERIALIZATION_UNAVAILABLE/);
  const tokenHash='a'.repeat(64);
  sql(`INSERT INTO pa_materializer_private.device_grant(token_hash,user_id,device_id,capture_epoch,not_before,expires_at)
    VALUES(${quote(tokenHash)},${quote(users[0])},${quote(device)},1,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour')`);
  const granted=(operation,params)=>rpcNow('knowledge_materialization_device_access',{p_token_hash:tokenHash,p_operation:operation,p_params:params});
  const grantFail=(operation,params,pattern=/MATERIALIZATION_SCOPE_MISMATCH/)=>rpcFails('knowledge_materialization_device_access',{p_token_hash:tokenHash,p_operation:operation,p_params:params},pattern);
  const grantList={...scope,p_after:null,p_limit:25};
  assert.deepEqual(granted('list',grantList),[item]);
  assert.deepEqual(granted('snapshot',{...scope,p_item:item}),document);
  assert.equal(granted('ack',ackArgs).status,'verified_at_ack');
  grantFail('list',{...grantList,p_user:users[1]});
  grantFail('list',{...grantList,p_epoch:2});
  grantFail('ack',{...ackArgs,p_device:randomUUID()});
  grantFail('list',{...grantList,p_extra:true},/MATERIALIZATION_INPUT_INVALID/);
  grantFail('remove',grantList,/MATERIALIZATION_INPUT_INVALID/);
  for(const role of ['anon','authenticated','service_role']) {
    fails(`SET ROLE ${role};SELECT * FROM pa_materializer_private.device_grant`,/permission denied/);
    fails(`SET ROLE ${role};UPDATE pa_materializer_private.device_grant SET revoked_at=null`,/permission denied/);
  }
  for(const role of ['anon','authenticated']) assert.equal(sql(`SELECT has_function_privilege('${role}','public.knowledge_materialization_device_access(text,text,jsonb)','EXECUTE')`),'f');
  sql(`UPDATE pa_materializer_private.device_grant SET expires_at=clock_timestamp()-interval '1 second'`);
  grantFail('list',grantList,/MATERIALIZATION_GRANT_INACTIVE/);
  sql(`UPDATE pa_materializer_private.device_grant SET expires_at=clock_timestamp()+interval '1 hour'`);
  const revoking=parallelSql(`SET application_name='pa-materializer-revoke-fixture';BEGIN;UPDATE pa_materializer_private.device_grant SET revoked_at=clock_timestamp();SELECT pg_sleep(1);COMMIT;`);
  let locked=false;
  for(let attempt=0;attempt<80;attempt++) {
    locked=sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='pa-materializer-revoke-fixture' AND wait_event='PgSleep')`)==='t';
    if(locked)break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.ok(locked,'revocation transaction acquired grant lock');
  grantFail('list',grantList,/MATERIALIZATION_GRANT_INACTIVE/);
  await revoking;
  grantFail('ack',ackArgs,/MATERIALIZATION_GRANT_INACTIVE/);
  assert.equal(count('knowledge_materialization_receipt'),2);
  sql(`UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${quote(users[0])}`);
  rpcFails('knowledge_materialization_list',scope,/MATERIALIZATION_EPOCH_CHANGED/);
  rpcFails('knowledge_materialization_ack',ackArgs,/MATERIALIZATION_EPOCH_CHANGED/);
  assert.equal(count('knowledge_materialization_receipt'),2); // Historical, epoch-scoped; never a current sync promise.
  console.log('PASS: real PostgreSQL capture -> extraction publication -> deterministic Markdown -> actual temporary-vault write -> fenced concurrent ACK; original records preserved, stale/epoch/owner/path/queue refusals');
} finally {
  if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
}
