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
const database = `pa_extract_test_${randomUUID().replaceAll('-', '')}`;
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
      tags text[],input_type text CHECK(input_type IN ('article','note_clip')),channel text,retry_count integer DEFAULT 0,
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
  // Duplicate capture after publication reports complete and requests no new extraction.
  const duplicate = capture(input(publicUrl('complete')));
  assert.equal(duplicate.status, 'duplicate'); assert.equal(duplicate.processing.extraction_state, 'complete'); assert.equal(duplicate.canonical.revision_id, published.id);
  assert.equal(count('knowledge_job', `item_id=${quote(item)} AND kind='extract'`), 1);

  // ── Real pinned scorer consumes the enqueued job; reader sees original body + valid score ──
  const scored = await runScoreBatch({ rpc, concurrency: 1 });
  assert.deepEqual(scored, { claimed: 1, succeeded: 1, failed: 0 });
  assert.equal(sql(`SELECT state FROM knowledge_job WHERE id=${quote(scoreJobs[0].id)}`), 'succeeded');
  const score = JSON.parse(sql(`SELECT row_to_json(s) FROM knowledge_rule_score s WHERE revision_id=${quote(published.id)}`));
  assert.equal(score.engine_hash, SCORING_IDENTITY.engine_hash); assert.equal(score.result_snapshot.body_hash, published.body_hash);
  assert.equal(score.result_snapshot.applicability, 'applicable'); assert.equal(score.result_snapshot.domain, 'technology');
  const reader = await createReaderQueries(readerDatabase(), users[0]).item(item);
  assert.equal(reader.revision.body_text, published.body_text); assert.equal(reader.revision.extraction_state, 'complete');
  assert.equal(reader.score.current_valid, true); assert.equal(reader.score.score, score.score); assert.equal(reader.legacy_body, null);
  assert.equal(await createReaderQueries(readerDatabase(), users[1]).item(item), null); // cross-user isolation

  // ── Same-item duplicate publication reuses the immutable revision and enqueues no second score job ──
  const again = capture(input(publicUrl('complete'), 'client says full page'));
  assert.equal(again.canonical.revision_id, published.id); assert.notEqual(again.canonical.candidate_revision_id, published.id);
  const candidateJob = claim(); assert.equal(candidateJob.length, 1);
  const candidateMeta = rpcNow('knowledge_extract_job_input', fence(candidateJob[0]));
  assert.equal(candidateMeta.candidate.id, again.canonical.candidate_revision_id); assert.equal(candidateMeta.candidate.claimed_coverage, 'full_page');
  assert.equal(candidateMeta.current.id, published.id);
  const sameResult = { ...(await extract(publicUrl('complete'))), domain: 'technology' };
  const reused = rpcNow('knowledge_extract_job_complete', { ...fence(candidateJob[0]), p_result: sameResult });
  assert.equal(reused.revision_id, published.id); assert.equal(reused.reused_revision, true); assert.equal(reused.current_updated, false);
  assert.equal(reused.score_job_id, scoreJobs[0].id);
  assert.equal(count('knowledge_content_revision', `item_id=${quote(item)} AND extractor_version='public-web-extractor-v1'`), 1);
  assert.equal(count('knowledge_job', `kind='score' AND item_id=${quote(item)}`), 1);
  // Idempotent completion replay with the same fence returns the same receipt without writes; a foreign token cannot.
  assert.deepEqual(rpcNow('knowledge_extract_job_complete', { ...fence(candidateJob[0]), p_result: sameResult }), reused);
  rpcFails('knowledge_extract_job_complete', { ...fence(candidateJob[0]), p_lease_token: randomUUID(), p_result: sameResult });
  rpcFails('knowledge_extract_job_input', fence(candidateJob[0])); // no input reads for a completed job
  sql(`UPDATE knowledge_job SET extract_completed_until=clock_timestamp()-interval '1 second' WHERE id=${quote(candidateJob[0].job_id)}`);
  rpcFails('knowledge_extract_job_complete', { ...fence(candidateJob[0]), p_result: sameResult });
  // The client's unverified full_page candidate was never promoted or scored.
  const candidate = revisionRow(again.canonical.candidate_revision_id);
  assert.equal(candidate.extraction_state, 'partial'); assert.equal(candidate.extractor_version, 'capture-unverified-v1');
  assert.equal(count('knowledge_job', `kind='score' AND revision_id=${quote(candidate.id)}`), 0);

  // ── Downgrade protection: partial/blocked never displace a complete current; stale complete records only ──
  const enqueueExtract = (itemId, user = users[0]) => {
    const id = randomUUID();
    sql(`INSERT INTO knowledge_job(id,user_id,item_id,kind,dedupe_key,payload) VALUES(${quote(id)},${quote(user)},${quote(itemId)},'extract',${quote('manual:' + id)},
      ${json({ receipt_id: first.capture.receipt_id, capture_epoch: 1, revision_id: null, candidate_revision_id: null })})`);
    return id;
  };
  const partialResult = { ...(await extract(publicUrl('partial'))), domain: 'technology' };
  assert.equal(partialResult.outcome, 'partial'); assert.equal(partialResult.reason_code, 'continuation_detected');
  enqueueExtract(item); const partialJob = claim()[0];
  const partialOutcome = rpcNow('knowledge_extract_job_complete', { ...fence(partialJob), p_result: partialResult });
  assert.equal(partialOutcome.extraction_state, 'partial'); assert.equal(partialOutcome.current_updated, false); assert.equal(partialOutcome.score_job_id, null);
  assert.equal(itemRow(item).current_revision_id, published.id); assert.equal(itemRow(item).row_version, 2);
  assert.equal(revisionRow(partialOutcome.revision_id).extraction_state, 'partial');
  assert.equal(revisionRow(partialOutcome.revision_id).source_metadata.content_kind, 'original');
  const blockedResult = { ...(await extract(publicUrl('forbidden'))), domain: null };
  assert.equal(blockedResult.outcome, 'blocked'); assert.equal(blockedResult.body_text, '');
  enqueueExtract(item); const blockedJob = claim()[0];
  const blockedOutcome = rpcNow('knowledge_extract_job_complete', { ...fence(blockedJob), p_result: blockedResult });
  assert.equal(blockedOutcome.current_updated, false); assert.equal(revisionRow(blockedOutcome.revision_id).source_metadata.content_kind, 'none');
  assert.equal(itemRow(item).current_revision_id, published.id);
  // Two claims see the same version: the later publication loses the CAS fence.
  const staleJob = enqueueExtract(item);
  const v2 = { ...(await extract(publicUrl('complete-v2'))), domain: 'technology' };
  const newerJob = enqueueExtract(item);
  const both = claim(); const newer = both.find(j => j.job_id === newerJob); const stale = both.find(j => j.job_id === staleJob);
  const v2Outcome = rpcNow('knowledge_extract_job_complete', { ...fence(newer), p_result: v2 });
  assert.equal(v2Outcome.current_updated, true); assert.equal(itemRow(item).current_revision_id, v2Outcome.revision_id);
  const staleOutcome = rpcNow('knowledge_extract_job_complete', { ...fence(stale), p_result: sameResult });
  assert.equal(staleOutcome.stale, true); assert.equal(staleOutcome.current_updated, false); assert.equal(staleOutcome.revision_id, published.id);
  assert.equal(itemRow(item).current_revision_id, v2Outcome.revision_id);
  assert.equal(count('knowledge_job', `kind='score' AND item_id=${quote(item)}`), 2); // exactly one per complete revision

  // Real recapture during an active fetch: a newer unverified candidate must
  // survive an old complete result, even when timestamps are deliberately equal.
  const raceCapture = capture(input(publicUrl('recapture-race'), 'first raw candidate'));
  const raceItem = raceCapture.canonical.content_item_id;
  const oldFetch = claim()[0];
  const oldVersion = itemRow(raceItem).row_version;
  assert.equal(jobRow(oldFetch.job_id).extract_input_row_version, oldVersion);
  const recapture = capture(input(publicUrl('recapture-race'), 'newer raw candidate'));
  const newCandidate = recapture.canonical.candidate_revision_id;
  assert.equal(itemRow(raceItem).current_revision_id, newCandidate);
  assert.equal(revisionRow(newCandidate).extractor_version, 'capture-unverified-v1');
  assert.ok(itemRow(raceItem).row_version > oldVersion);
  sql(`UPDATE knowledge_job SET created_at=(SELECT created_at FROM knowledge_content_revision WHERE id=${quote(newCandidate)}) WHERE id=${quote(oldFetch.job_id)}`);
  const frozen = itemRow(raceItem);
  const staleRaw = rpcNow('knowledge_extract_job_complete', { ...fence(oldFetch), p_result: sameResult });
  assert.equal(staleRaw.stale, true); assert.equal(staleRaw.current_updated, false);
  assert.deepEqual(itemRow(raceItem), frozen);
  // A fresh fetch claimed AFTER recapture may publish its newly fetched result.
  const newFetch = claim()[0];
  assert.equal(jobRow(newFetch.job_id).extract_input_row_version, frozen.row_version);
  const freshRaw = rpcNow('knowledge_extract_job_complete', { ...fence(newFetch), p_result: v2 });
  assert.equal(freshRaw.stale, false); assert.equal(freshRaw.current_updated, true);
  assert.equal(itemRow(raceItem).current_revision_id, freshRaw.revision_id);
  // A changed version with the same/null pointer is fenced too (no timestamp dependency).
  enqueueExtract(raceItem); const metadataFetch = claim()[0];
  sql(`UPDATE content_item SET row_version=row_version+1 WHERE id=${quote(raceItem)}`);
  const samePointer = itemRow(raceItem);
  const metadataOutcome = rpcNow('knowledge_extract_job_complete', { ...fence(metadataFetch), p_result: sameResult });
  assert.equal(metadataOutcome.stale, true); assert.equal(metadataOutcome.current_updated, false);
  assert.deepEqual(itemRow(raceItem), samePointer);

  // ── Link-only item: partial becomes current only when nothing is current; blocked stays visible as blocked ──
  const linkOnly = capture(input(publicUrl('partial'))); const linkItem = linkOnly.canonical.content_item_id;
  const linkJob = claim()[0];
  const linkOutcome = rpcNow('knowledge_extract_job_complete', { ...fence(linkJob), p_result: partialResult });
  assert.equal(linkOutcome.current_updated, true); assert.equal(itemRow(linkItem).current_revision_id, linkOutcome.revision_id);
  assert.equal(count('knowledge_job', `kind='score' AND item_id=${quote(linkItem)}`), 0);
  const linkReader = await createReaderQueries(readerDatabase(), users[0]).item(linkItem);
  assert.equal(linkReader.revision.extraction_state, 'partial'); assert.equal(linkReader.score, null);

  // A same-item metadata/version change without a new capture self-recovers.
  enqueueExtract(linkItem); const stalePartialFetch = claim()[0];
  sql(`UPDATE content_item SET row_version=row_version+1 WHERE id=${quote(linkItem)}`);
  const recoverable = rpcNow('knowledge_extract_job_complete', { ...fence(stalePartialFetch), p_result: sameResult });
  assert.equal(recoverable.stale, true); assert.equal(recoverable.current_updated, false);
  const refresh = claim(); assert.equal(refresh.length,1);
  assert.ok(jobRow(refresh[0].job_id).dedupe_key.startsWith('extract-refresh:'));
  const recovered = rpcNow('knowledge_extract_job_complete', { ...fence(refresh[0]), p_result: sameResult });
  assert.equal(recovered.current_updated,true); assert.equal(recovered.stale,false);
  assert.equal(itemRow(linkItem).current_revision_id,recovered.revision_id);
  // Heartbeats cannot extend the lease beyond its fixed claim deadline.
  enqueueExtract(linkItem); const capped = claim()[0];
  sql(`UPDATE knowledge_job SET extract_deadline=clock_timestamp()+interval '10 seconds' WHERE id=${quote(capped.job_id)}`);
  assert.equal(rpcNow('knowledge_extract_job_renew',{...fence(capped),p_lease_seconds:300}),true);
  assert.equal(sql(`SELECT lease_until=extract_deadline FROM knowledge_job WHERE id=${quote(capped.job_id)}`),'t');
  sql(`UPDATE knowledge_job SET extract_deadline=clock_timestamp()-interval '1 second' WHERE id=${quote(capped.job_id)}`);
  rpcFails('knowledge_extract_job_renew',fence(capped));
  rpcFails('knowledge_extract_job_complete',{...fence(capped),p_result:sameResult});
  sql(`UPDATE knowledge_job SET state='cancelled',lease_token=null,lease_until=null WHERE id=${quote(capped.job_id)}`);

  // First fetch has NO current/candidate revision. The nullable refresh job
  // must still be claimable, readable, renewable, publishable and scoreable.
  const emptyCapture = capture(input(publicUrl('first-fetch-race')));
  const emptyItem = emptyCapture.canonical.content_item_id;
  const emptyFetch = claim()[0];
  assert.equal(itemRow(emptyItem).current_revision_id,null);
  sql(`UPDATE content_item SET row_version=row_version+1 WHERE id=${quote(emptyItem)}`);
  const lostEmpty = rpcNow('knowledge_extract_job_complete',{...fence(emptyFetch),p_result:sameResult});
  assert.equal(lostEmpty.stale,true); assert.equal(itemRow(emptyItem).current_revision_id,null);
  const emptyRetry = claim(); assert.equal(emptyRetry.length,1);
  assert.equal(jobRow(emptyRetry[0].job_id).revision_id,null);
  assert.equal(jobRow(emptyRetry[0].job_id).payload.candidate_revision_id,null);
  assert.equal(rpcNow('knowledge_extract_job_input',fence(emptyRetry[0])).current,null);
  assert.equal(rpcNow('knowledge_extract_job_renew',fence(emptyRetry[0])),true);
  const healedEmpty = rpcNow('knowledge_extract_job_complete',{...fence(emptyRetry[0]),p_result:sameResult});
  assert.equal(healedEmpty.stale,false); assert.equal(healedEmpty.current_updated,true);
  const beforeScoring = itemRow(emptyItem).row_version;
  await runScoreBatch({rpc,concurrency:1});
  assert.equal(itemRow(emptyItem).row_version,beforeScoring); // scoring cannot trigger a refresh loop

  // ── Invalid results are rejected atomically; the lease survives ──
  const badJobId = enqueueExtract(item); const badJob = claim()[0]; assert.equal(badJob.job_id, badJobId);
  const revisionsBefore = count('knowledge_content_revision');
  const invalid = [
    { ...sameResult, body_hash: hashText('other') }, { ...sameResult, extractor_version: 'other-v1' }, { ...sameResult, outcome: 'complete', reason_code: 'x' },
    { ...sameResult, article_format: undefined }, { ...sameResult, article_format: 'epic' }, { ...sameResult, format: 'html' },
    { ...sameResult, domain: 'everything' }, { ...sameResult, language: 'zh_CN' }, { ...sameResult, user_id: users[1] }, { ...sameResult, revision_id: published.id },
    { ...sameResult, source_metadata: { content_kind: 'original' } }, { ...sameResult, source_metadata: { capture_epoch: 2 } },
    { ...blockedResult, body_text: 'leaked', body_hash: hashText('leaked') }, { ...partialResult, body_text: ' \n', body_hash: hashText(' \n') },
    { ...partialResult, reason_code: null }, { ...sameResult, body_text: 'x'.repeat(2 * 1024 * 1024 + 1), body_hash: hashText('x'.repeat(2 * 1024 * 1024 + 1)) },
  ];
  for (const result of invalid) {
    rpcFails('knowledge_extract_job_complete', { ...fence(badJob), p_result: result }, /INVALID_EXTRACTION_RESULT/);
    assert.equal(jobRow(badJobId).state, 'leased'); assert.equal(count('knowledge_content_revision'), revisionsBefore);
  }
  // Injected failure after the revision insert rolls back revision, pointer and job together.
  sql(`CREATE FUNCTION test_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.state='succeeded' AND NEW.kind='extract' THEN RAISE EXCEPTION 'INJECTED_FAILURE'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER test_reject BEFORE UPDATE ON knowledge_job FOR EACH ROW EXECUTE FUNCTION test_reject();`);
  rpcFails('knowledge_extract_job_complete', { ...fence(badJob), p_result: v2 }, /INJECTED_FAILURE/);
  assert.equal(count('knowledge_content_revision'), revisionsBefore); assert.equal(jobRow(badJobId).state, 'leased');
  sql('DROP TRIGGER test_reject ON knowledge_job; DROP FUNCTION test_reject()');
  // Lease expiry during the final write rolls everything back.
  sql(`CREATE FUNCTION test_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1.2); RETURN NEW; END $$;
    CREATE TRIGGER test_delay BEFORE UPDATE ON knowledge_job FOR EACH ROW WHEN (NEW.state='succeeded' AND NEW.kind='extract') EXECUTE FUNCTION test_delay();`);
  assert.equal(sql(rpcSql('knowledge_extract_job_renew', { ...fence(badJob), p_lease_seconds: 1 })), 'true');
  rpcFails('knowledge_extract_job_complete', { ...fence(badJob), p_result: { ...v2, original_title: 'expiry variant' } });
  assert.equal(count('knowledge_content_revision'), revisionsBefore); assert.equal(jobRow(badJobId).state, 'leased');
  sql('DROP TRIGGER test_delay ON knowledge_job; DROP FUNCTION test_delay()');
  // Expired lease: input/renew/fail/complete refused; reclaim issues a new token and the old one stays dead.
  sql(`UPDATE knowledge_job SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${quote(badJobId)}`);
  for (const fn of ['input', 'renew', 'fail']) rpcFails('knowledge_extract_job_' + fn, fence(badJob));
  rpcFails('knowledge_extract_job_complete', { ...fence(badJob), p_result: v2 });
  const fresh = claim()[0]; assert.equal(fresh.job_id, badJobId); assert.notEqual(fresh.lease_token, badJob.lease_token);
  rpcFails('knowledge_extract_job_complete', { ...fence(badJob), p_result: v2 });
  assert.deepEqual(rpcNow('knowledge_extract_job_fail', { ...fence(fresh), p_error_code: 'private text' }), { state: 'retry_wait' });
  assert.equal(jobRow(badJobId).error_code, 'EXTRACT_WORKER_FAILED'); assert.equal(claim().length, 0);
  sql(`UPDATE knowledge_job SET next_run_at=clock_timestamp()-interval '1 second',attempts=5 WHERE id=${quote(badJobId)}`);
  assert.equal(claim().length, 0); assert.equal(jobRow(badJobId).state, 'dead');
  // Concurrent claimers never share a job or token, and a locked row is skipped.
  for (let i = 0; i < 12; i++) enqueueExtract(item);
  const batches = (await Promise.all(Array.from({ length: 6 }, () => parallelSql(rpcSql('knowledge_extract_jobs_claim', { p_batch_size: 5, p_lease_seconds: 120 }))))).map(JSON.parse);
  const all = batches.flat(); assert.equal(all.length, 12); assert.equal(new Set(all.map(j => j.job_id)).size, 12); assert.equal(new Set(all.map(j => j.lease_token)).size, 12);
  cancelAll();

  // ── Removal and epoch fences (lock order account -> item -> job) ──
  const removedJobId = enqueueExtract(item); const removedJob = claim()[0]; assert.equal(removedJob.job_id, removedJobId);
  sql(`UPDATE content_item SET removed_at=clock_timestamp() WHERE id=${quote(item)}`);
  for (const fn of ['input', 'renew', 'fail']) rpcFails('knowledge_extract_job_' + fn, fence(removedJob));
  rpcFails('knowledge_extract_job_complete', { ...fence(removedJob), p_result: v2 });
  sql(`UPDATE knowledge_job SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${quote(removedJobId)}`);
  assert.equal(claim().length, 0); assert.equal(jobRow(removedJobId).state, 'cancelled'); assert.equal(jobRow(removedJobId).error_code, 'EXTRACT_TARGET_UNAVAILABLE');
  sql(`UPDATE content_item SET removed_at=NULL WHERE id=${quote(item)}`);
  const epochJobId = enqueueExtract(item); const epochJob = claim()[0];
  sql(`UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${quote(users[0])}`);
  rpcFails('knowledge_extract_job_complete', { ...fence(epochJob), p_result: v2 });
  rpcFails('knowledge_extract_job_renew', fence(epochJob));
  sql(`UPDATE knowledge_job SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${quote(epochJobId)}`);
  assert.equal(claim().length, 0); assert.equal(jobRow(epochJobId).error_code, 'EXTRACT_EPOCH_CHANGED');
  assert.equal(itemRow(item).current_revision_id, v2Outcome.revision_id);
  // A capture-created job under the new epoch works while the other user's world is untouched.
  const otherUser = capture(input(publicUrl('complete')), users[1]); const otherItem = otherUser.canonical.content_item_id;
  const otherJob = claim()[0];
  const otherOutcome = rpcNow('knowledge_extract_job_complete', { ...fence(otherJob), p_result: sameResult });
  assert.notEqual(otherOutcome.revision_id, published.id); assert.equal(revisionRow(otherOutcome.revision_id).user_id, users[1]);
  assert.equal(itemRow(otherItem).current_revision_id, otherOutcome.revision_id);
  assert.equal(revisionRow(published.id).body_text, published.body_text); // immutable original untouched
  fails(`UPDATE knowledge_content_revision SET body_text='changed' WHERE id=${quote(published.id)}`, /immutable/);
  // Extraction never counts a collection event: exactly one first-manual event per resolved captured item
  // (item, text note, partial link item, other user's item); the pending short link has none.
  assert.equal(count('knowledge_collection_event'), 6);
  assert.equal(count('knowledge_collection_event', `item_id=${quote(item)}`), 1);
  const beforeOtherCapture = JSON.parse(before);
  for (const receipt of beforeOtherCapture.receipts) assert.deepEqual(JSON.parse(sql(`SELECT row_to_json(r) FROM knowledge_capture_receipt r WHERE id=${quote(receipt.id)}`)), receipt);

  // ── Worker-level transient failure and blocked channel through the real worker ──
  const downCapture = capture(input(publicUrl('down')), users[1]);
  const downSummary = await runExtractBatch({ rpc, extract, concurrency: 1 });
  assert.deepEqual(downSummary, { claimed: 1, complete: 0, partial: 0, blocked: 0, failed: 0, retried: 1 });
  const downJob = JSON.parse(sql(`SELECT row_to_json(j) FROM knowledge_job j WHERE kind='extract' AND item_id=${quote(downCapture.canonical.content_item_id)}`));
  assert.equal(downJob.state, 'retry_wait'); assert.equal(downJob.error_code, 'EXTRACT_FETCH_FAILED');
  const wechat = capture(input('https://mp.weixin.qq.com/s/synthetic'), users[1]);
  const wechatSummary = await runExtractBatch({ rpc, extract, concurrency: 1 });
  assert.deepEqual(wechatSummary, { claimed: 1, complete: 0, partial: 0, blocked: 1, failed: 0, retried: 0 });
  const wechatItem = itemRow(wechat.canonical.content_item_id);
  const wechatRevision = revisionRow(wechatItem.current_revision_id);
  assert.equal(wechatRevision.extraction_state, 'blocked'); assert.equal(wechatRevision.source_metadata.reason_code, 'protected_channel:wechat');
  assert.equal(count('knowledge_job', `kind='score' AND item_id=${quote(wechat.canonical.content_item_id)}`), 0);

  fails(file(rollback), /nonempty/);
  console.log(JSON.stringify({ passed: true, target: 'disposable 127.0.0.1:55439 UTF8/template0', fixtures: 'synthetic HTML via static transport; no network, no real channel acceptance', checks: [
    'migration replay and empty rollback', 'service-role-only RPCs', 'link-only URL claimed; text/short-link not claimed', 'metadata-only input',
    'real worker + real extractor publication', 'trusted complete revision + current pointer + exactly one pinned score job', 'receipts/events/projection untouched',
    'real pinned scorer consumes job', 'reader sees original body and valid score', 'cross-user isolation', 'same-item duplicate reuse', 'idempotent completion receipt and fence expiry',
    'unverified full_page candidate never promoted', 'partial/blocked never displace complete', 'stale complete records only', 'recapture raw candidate CAS fence', 'same-pointer version change fence', 'fresh post-recapture claim publishes', 'link-only partial becomes current',
    'invalid results rejected with lease intact', 'injected failure atomic rollback', 'expiry during final write', 'expired/superseded fencing', 'retry/dead', 'absolute claim renewal deadline', 'stale unfinished item self-recovers', 'null-candidate first-fetch recovery', 'scorer leaves item version unchanged', 'concurrent claimers',
    'removed item cancellation', 'epoch change cancellation', 'immutable originals', 'transient fetch retry', 'protected channel honest blocked', 'nonempty rollback refused',
  ] }));
} catch (error) {
  if (!created) console.error('LOCAL_POSTGRES_UNAVAILABLE: real DB validation did not run; the parent verifier must run this harness on 127.0.0.1:55439.');
  throw error;
} finally {
  if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`);
}
