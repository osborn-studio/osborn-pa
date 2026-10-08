import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-knowledge-lifecycle-convert-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves the grain job contract (knowledge loop item 7): enqueue on current revision, backfill, capped
// claims with an attempt ledger, lease-checked replacement of grains stamped with their revision,
// backoff, exhaustion, and retrieval limited to the current revision of non-removed articles.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_grain_jobs_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const user = randomUUID();
const migration = '../../../supabase/migrations/20261008100000_knowledge_grain_jobs.sql';
const rollback = '../../../supabase/rollbacks/20261008100000_knowledge_grain_jobs.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(user)});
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
    '20260802091000_knowledge_grains.sql', '20260802092000_grain_lexical_search.sql', '20260802093000_grain_vector_search.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(`ALTER TABLE grain ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspace(id) ON DELETE SET NULL`);
  // Supabase grants service_role table access by default; the retrieval RPCs run as the invoker.
  sql(`GRANT SELECT ON grain, content_item TO service_role`);

  const article = (body = `Synthetic 原文 ${randomUUID()} `.repeat(8)) => {
    const saved = randomUUID(), url = `https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(user)},${q(url)},'Synthetic title',${q(body)})`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    const epoch = sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}),1)`);
    const result = JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(user)},${q(saved)},${q(fingerprint)},${q(url)},${epoch})`));
    assert.equal(result.ok, true);
    return sql(`SELECT id FROM content_item WHERE saved_url_id=${q(saved)}`);
  };
  const revisionOf = item => sql(`SELECT current_revision_id FROM content_item WHERE id=${q(item)}`);
  const newRevision = (item, body) => {
    const revision = randomUUID();
    sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version)
      VALUES(${q(revision)},${q(user)},${q(item)},${q(body)},encode(sha256(convert_to(${q(body)},'UTF8')),'hex'),'text','complete','synthetic-v1');
      UPDATE content_item SET current_revision_id=${q(revision)} WHERE id=${q(item)};`);
    return revision;
  };
  const job = item => JSON.parse(sql(`SELECT to_jsonb(j) FROM knowledge_grain_job j WHERE item_id=${q(item)}`) || 'null');
  const claim = (limit = 5, cap = 100, lease = 60) =>
    JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_grain_jobs_claim(${limit},${lease},${cap})`));
  const vec = (seed = 0.001) => Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : seed));
  const grains = (n, seed) => Array.from({ length: n }, (_, i) => ({ kind: 'claim', text: `Fact ${i} 事实`, quote: null, embedding: vec(seed) }));
  const completeSql = (j, outcome, list) =>
    `SET ROLE service_role; SELECT public.knowledge_grain_job_complete(${q(j.user_id)},${q(j.item_id)},${q(j.lease_token)},${q(outcome)},${q(JSON.stringify(list))}::jsonb)`;
  const complete = (j, outcome, list) => JSON.parse(sql(completeSql(j, outcome, list)));
  const fail = (j, code) => JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_grain_job_fail(${q(j.user_id)},${q(j.item_id)},${q(j.lease_token)},${q(code)})`));
  const searchVector = () => JSON.parse(sql(`SET ROLE service_role; SELECT coalesce(json_agg(content_item_id),'[]') FROM public.search_grains_vector(${q(user)},${q(JSON.stringify(vec()))},50)`));
  const due = item => sql(`UPDATE knowledge_grain_job SET next_run_at=now()-interval '1 second' WHERE item_id=${q(item)}`);

  // Articles that exist before the migration: the one with a body is backfilled, a body-less one is not.
  const a = article();
  const bookmark = randomUUID();
  sql(`INSERT INTO content_item(id,user_id,canonical_id,title_norm) VALUES(${q(bookmark)},${q(user)},gen_random_uuid(),'bookmark')`);
  sql(file(migration)); sql(file(migration));
  assert.equal(job(a).state, 'queued');
  assert.equal(job(a).revision_id, revisionOf(a));
  assert.equal(job(bookmark), null);

  // New article -> enqueued by the trigger.
  const b = article();
  assert.equal(job(b).state, 'queued');

  // Grants: only service_role executes; nobody reads the tables directly.
  for (const role of ['anon', 'authenticated']) {
    fails(`SET ROLE ${role}; SELECT public.knowledge_grain_jobs_claim(1,60,10)`, /permission denied/);
    fails(`SET ROLE ${role}; SELECT public.knowledge_grain_job_fail(${q(user)},${q(a)},gen_random_uuid(),'X_Y')`, /permission denied/);
  }
  for (const table of ['knowledge_grain_job', 'knowledge_grain_attempt']) fails(`SET ROLE service_role; SELECT count(*) FROM ${table}`, /permission denied/);
  fails(`SET ROLE service_role; SELECT knowledge_grain_private.lock_lease(${q(user)},${q(a)},gen_random_uuid())`, /permission denied/);

  // The cap counts attempts: cap 0 claims nothing.
  assert.deepEqual(claim(5, 0).jobs, []);
  let claimed = claim(5, 100);
  assert.deepEqual(claimed.jobs.map(j => j.item_id).sort(), [a, b].sort());
  assert.equal(claimed.used_today, 2);
  const ja = claimed.jobs.find(j => j.item_id === a), jb = claimed.jobs.find(j => j.item_id === b);
  assert.equal(ja.title, 'Synthetic title');
  assert.match(ja.body, /Synthetic 原文/);
  assert.equal(job(a).attempts, 1);
  assert.deepEqual(claim(5, 100).jobs, [], 'leased jobs are not claimed again');

  // Validation before any write.
  fails(completeSql(ja, 'done', [{ ...grains(1)[0], embedding: vec().slice(1) }]), /GRAIN_INVALID_INPUT/);
  fails(completeSql(ja, 'done', [{ ...grains(1)[0], kind: 'opinion' }]), /GRAIN_INVALID_INPUT/);
  fails(completeSql(ja, 'done', [{ ...grains(1)[0], extra: 1 }]), /GRAIN_INVALID_INPUT/);
  fails(completeSql(ja, 'done', [{ ...grains(1)[0], text: ' ' }]), /GRAIN_INVALID_INPUT/);
  fails(completeSql(ja, 'done', grains(25)), /GRAIN_INVALID_INPUT/);
  fails(completeSql(ja, 'done', []), /GRAIN_INVALID_INPUT/);
  fails(completeSql(ja, 'skipped', grains(1)), /GRAIN_INVALID_INPUT/);
  assert.equal(complete({ ...ja, lease_token: randomUUID() }, 'done', grains(2)).code, 'GRAIN_LEASE_LOST');

  // Completion replaces grains, stamps revision + workspace, and finishes the attempt.
  const workspace = randomUUID();
  sql(`INSERT INTO workspace VALUES(${q(workspace)}); UPDATE content_item SET workspace_id=${q(workspace)} WHERE id=${q(a)}`);
  assert.deepEqual(complete(ja, 'done', grains(2)), { ok: true, state: 'done', grains: 2 });
  assert.equal(sql(`SELECT count(*) FROM grain WHERE content_item_id=${q(a)} AND revision_id=${q(revisionOf(a))} AND workspace_id=${q(workspace)} AND vector_dims(embedding)=1024`), '2');
  assert.equal(job(a).state, 'done');
  assert.equal(job(a).lease_token, null);
  assert.equal(sql(`SELECT outcome FROM knowledge_grain_attempt WHERE lease_token=${q(ja.lease_token)}`), 'done');
  assert.equal(complete(ja, 'done', grains(1)).code, 'GRAIN_LEASE_LOST', 'a used lease cannot write again');
  assert.deepEqual(searchVector(), [a, a]);

  // Failure backs off; an expired lease is reclaimed and the stale token loses.
  assert.deepEqual(fail(jb, 'GRAIN_LLM_FAILED'), { ok: true, state: 'queued' });
  assert.equal(sql(`SELECT next_run_at > now() + interval '4 minutes' FROM knowledge_grain_job WHERE item_id=${q(b)}`), 't');
  assert.equal(sql(`SELECT outcome || ':' || error_code FROM knowledge_grain_attempt WHERE lease_token=${q(jb.lease_token)}`), 'retry:GRAIN_LLM_FAILED');
  assert.deepEqual(claim().jobs, [], 'not due yet');
  due(b);
  const jb2 = claim(5, 100, 10).jobs[0];
  sql(`UPDATE knowledge_grain_job SET lease_until=now()-interval '1 second' WHERE item_id=${q(b)}`);
  assert.equal(complete(jb2, 'done', grains(1)).code, 'GRAIN_LEASE_LOST', 'an expired lease cannot write');
  const jb3 = claim().jobs[0];
  assert.equal(jb3.item_id, b);
  assert.equal(job(b).attempts, 3);
  assert.equal(complete(jb2, 'done', grains(1)).code, 'GRAIN_LEASE_LOST');
  assert.deepEqual(complete(jb3, 'skipped', []), { ok: true, state: 'skipped', grains: 0 });

  // A new revision requeues with a fresh budget, invalidates the lease and hides the old grains.
  const ja2 = (() => { newRevision(a, 'Second revision body '.repeat(10)); return job(a); })();
  assert.equal(ja2.state, 'queued');
  assert.equal(ja2.attempts, 0);
  assert.equal(ja2.revision_id, revisionOf(a));
  assert.deepEqual(searchVector(), [], 'grains of a superseded revision are not retrievable');
  const ja3 = claim().jobs[0];
  newRevision(a, 'Third revision body '.repeat(10));
  assert.equal(complete(ja3, 'done', grains(1)).code, 'GRAIN_LEASE_LOST', 'completion for a superseded revision is refused');
  const ja4 = claim().jobs[0];
  assert.equal(ja4.revision_id, revisionOf(a));
  assert.equal(complete(ja4, 'done', grains(3, 0.002)).grains, 3);
  assert.equal(sql(`SELECT count(*) FROM grain WHERE content_item_id=${q(a)}`), '3');

  // Removed articles: hidden from retrieval, their jobs fail at claim time.
  assert.equal(searchVector().length, 3);
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(a)}`);
  assert.deepEqual(searchVector(), []);
  sql(`UPDATE content_item SET removed_at=NULL WHERE id=${q(a)}`);
  assert.equal(searchVector().length, 3, 'restoring the same revision keeps its grains');
  assert.equal(job(a).state, 'done', 'restoring the same revision does not requeue');
  const c = article();
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(c)}`);
  assert.deepEqual(claim().jobs, []);
  assert.equal(job(c).state, 'failed');
  assert.equal(job(c).error_code, 'GRAIN_TARGET_UNAVAILABLE');
  // Restoring it (same revision) requeues the job that failed only because the article was removed.
  sql(`UPDATE content_item SET removed_at=NULL WHERE id=${q(c)}`);
  assert.equal(job(c).state, 'queued');
  assert.equal(job(c).attempts, 0);
  assert.equal(complete(claim().jobs.find(j => j.item_id === c), 'done', grains(1)).grains, 1);

  // Discarded candidates (removed articles) do not hide a valid due job behind them.
  const removed = [article(), article(), article()];
  for (const id of removed) sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(id)}; UPDATE knowledge_grain_job SET next_run_at=now()-interval '1 hour' WHERE item_id=${q(id)}`);
  const valid = article();
  const scan = claim(1, 1000);
  assert.deepEqual(scan.jobs.map(j => j.item_id), [valid]);
  assert.equal(scan.discarded, 3);
  assert.equal(complete(scan.jobs[0], 'done', grains(1)).grains, 1);
  // Five failed attempts are final.
  const d = article();
  for (let i = 1; i <= 5; i++) {
    due(d);
    const j = claim().jobs[0];
    assert.equal(fail(j, 'GRAIN_LLM_FAILED').state, i < 5 ? 'queued' : 'failed');
  }
  assert.equal(job(d).attempts, 5);
  due(d);
  assert.deepEqual(claim().jobs, []);

  // The daily cap counts every attempt today (12 so far).
  const e = article();
  const used = Number(sql(`SELECT count(*) FROM knowledge_grain_attempt`));
  assert.deepEqual(claim(5, used).jobs, []);
  assert.equal(claim(5, used + 1).jobs.length, 1);

  // Semantic Reader search (PR B): filters and keyword exclusion before the limit, one hit per article.
  const semanticMigration = '../../../supabase/migrations/20261008120000_knowledge_semantic_search.sql';
  sql(file(semanticMigration)); sql(file(semanticMigration));
  // Axes 2 and 3: grains planted earlier in this test lie near axis 0 (distance ~1 from these).
  const unit = (x, y) => Array.from({ length: 1024 }, (_, i) => (i === 2 ? x : i === 3 ? y : 0));
  const plant = (item, vectors) => sql(vectors.map((v, i) => `INSERT INTO grain(content_item_id,user_id,revision_id,ordinal,kind,text,embedding)
    VALUES(${q(item)},${q(user)},(SELECT current_revision_id FROM content_item WHERE id=${q(item)}),${i},'claim',${q(`grain ${i} of ${item}`)},${q(JSON.stringify(v))}::text::vector)`).join(';'));
  const savedOf = item => sql(`SELECT saved_url_id FROM content_item WHERE id=${q(item)}`);
  const near = article(), mid = article(), far = article();
  plant(near, [unit(0, 1), unit(1, 0)]);      // its second grain is exact: distance 0
  plant(mid, [unit(0.8, 0.6)]);               // distance 0.2
  plant(far, [unit(0, 1)]);                   // distance 1
  const semanticSql = (opts = {}) => `SET ROLE ${opts.role || 'service_role'}; SELECT public.knowledge_semantic_search(${q(user)}::uuid, ${q(JSON.stringify(opts.vector || unit(1, 0)))},
    ${opts.limit || 30}, ${opts.max ?? 0.6}, ${q(JSON.stringify(opts.filters || {}))}::jsonb, ARRAY[${(opts.exclude || []).map(q).join(',')}]::uuid[], ${opts.machine ?? true})`;
  const semantic = opts => JSON.parse(sql(semanticSql(opts)));
  let found = semantic();
  assert.deepEqual(found.map(h => h.saved_id), [savedOf(near), savedOf(mid)]);
  assert.equal(found[0].snippet, `grain 1 of ${near}`, 'the closest grain is the snippet');
  assert.ok(Math.abs(found[1].distance - 0.2) < 1e-4);
  assert.deepEqual(semantic({ limit: 1 }).map(h => h.saved_id), [savedOf(near)]);
  assert.deepEqual(semantic({ exclude: [savedOf(near)], limit: 1 }).map(h => h.saved_id), [savedOf(mid)], 'keyword hits are excluded before the limit');
  sql(`UPDATE saved_urls SET archived_at=now() WHERE id=${q(savedOf(near))}; UPDATE saved_urls SET tags=ARRAY['机器学习'] WHERE id=${q(savedOf(mid))}`);
  assert.deepEqual(semantic({ limit: 1 }).map(h => h.saved_id), [savedOf(mid)], 'filters apply before the limit');
  assert.deepEqual(semantic({ filters: { status: 'archived' } }).map(h => h.saved_id), [savedOf(near)]);
  assert.deepEqual(semantic({ filters: { tag: '机器学习' } }).map(h => h.saved_id), [savedOf(mid)]);
  assert.deepEqual(semantic({ filters: { tag: '其他' } }), []);
  const wide = semantic({ max: 1.5 }).map(h => h.saved_id);
  assert.equal(wide[0], savedOf(mid));
  assert.ok(wide.includes(savedOf(far)), 'a larger distance admits farther articles');
  // Only articles whose Reader body is the current revision: an imported article whose legacy body
  // was edited is served from saved_urls.content, so its grains (old body) are not searchable.
  sql(`UPDATE saved_urls SET content='edited legacy body' WHERE id=${q(savedOf(mid))}`);
  assert.deepEqual(semantic({ filters: { tag: '机器学习' } }), [], 'an edited imported body hides its stale grains');
  sql(`UPDATE saved_urls SET content=(SELECT r.body_text FROM knowledge_content_revision r JOIN content_item c ON r.id=c.current_revision_id WHERE c.id=${q(mid)}) WHERE id=${q(savedOf(mid))}`);
  assert.deepEqual(semantic({ filters: { tag: '机器学习' } }).map(h => h.saved_id), [savedOf(mid)]);
  // A capture (no legacy import) is served from its revision only while machine analysis is enabled.
  sql(`DELETE FROM knowledge_legacy_import WHERE saved_url_id=${q(savedOf(mid))}; UPDATE saved_urls SET content='placeholder' WHERE id=${q(savedOf(mid))}`);
  assert.deepEqual(semantic({ filters: { tag: '机器学习' } }).map(h => h.saved_id), [savedOf(mid)]);
  assert.deepEqual(semantic({ filters: { tag: '机器学习' }, machine: false }), [], 'the disabled Reader serves the legacy body, not the revision');
  // Two live items claiming one saved row: the Reader binds none.
  sql(`INSERT INTO content_item(id,user_id,canonical_id,title_norm,saved_url_id) VALUES(gen_random_uuid(),${q(user)},gen_random_uuid(),'dup',${q(savedOf(mid))})`);
  assert.deepEqual(semantic({ filters: { tag: '机器学习' } }), [], 'an unbound article is not searched');
  sql(`DELETE FROM content_item WHERE saved_url_id=${q(savedOf(mid))} AND title_norm='dup'`);
  newRevision(mid, 'Replaced body for mid '.repeat(10));
  assert.deepEqual(semantic(), [], 'a superseded revision is not searched');
  for (const role of ['anon', 'authenticated']) fails(semanticSql({ role }), /permission denied/);
  fails(semanticSql({ vector: unit(1, 0).slice(1) }), /INVALID_INPUT/);
  fails(semanticSql({ limit: 101 }), /INVALID_INPUT/);
  fails(semanticSql({ filters: { status: 'gone' } }), /INVALID_INPUT/);
  fails(`SET ROLE service_role; SELECT public.knowledge_semantic_search(${q(user)}::uuid, 'not a vector', 5, 0.6, '{}'::jsonb, '{}'::uuid[], true)`, /INVALID_INPUT/);
  sql(file('../../../supabase/rollbacks/20261008120000_knowledge_semantic_search.sql'));
  fails(semanticSql(), /does not exist/);

  // Rollback restores the unfiltered RPCs and removes the machinery.
  sql(file(rollback));
  assert.equal(sql(`SELECT to_regclass('public.knowledge_grain_job') IS NULL AND to_regprocedure('public.knowledge_grain_jobs_claim(integer,integer,integer)') IS NULL`), 't');
  assert.equal(sql(`SELECT count(*) FROM pg_trigger WHERE tgname='knowledge_grain_enqueue'`), '0');
  void e;
  console.log('PASS: grain jobs enqueue, backfill, claim within the attempt cap, replace grains under a valid lease for the current revision, back off, exhaust, and retrieval hides superseded or removed articles.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
