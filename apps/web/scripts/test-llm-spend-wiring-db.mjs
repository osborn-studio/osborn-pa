import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-user-spend-db). No application environment,
// credentials, provider or production database; every provider response is a stub.
// Proves P0-d (second-user design §3.5): migration 20261011110000 idempotency, the read-only deploy
// precondition script (prices, limit rows; no ids, prices or connection details printed),
// llm_usage_record with and without user_id, knowledge_grain_jobs_claim per-user daily cap /
// round-robin / quota skip (3-argument call still works), knowledge_grain_job_defer, the spec's
// "10 queued articles after B's quota is gone recover next window with attempts unchanged and none
// failed", the "upgrade existing installation" path (owner classify + embed through the real gate
// settle ledger rows and attribute usage), and a clean rollback.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_spend_wiring_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const sqlAsync = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const B = randomUUID(), C = randomUUID();   // B: limited user; C: user without limit rows
const CNY = 1_000_000;
const M = '../../../supabase/migrations/', R = '../../../supabase/rollbacks/';
const migration = M + '20261011110000_llm_usage_user.sql', rollback = R + '20261011110000_llm_usage_user.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(OWNER)}),(${q(B)}),(${q(C)});
    CREATE TABLE public.workspace(id uuid PRIMARY KEY);
    CREATE FUNCTION public.my_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;
    CREATE FUNCTION public.my_writable_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')), updated_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO public.profiles(id, role) VALUES(${q(OWNER)},'admin'),(${q(B)},'user'),(${q(C)},'user');
    CREATE TABLE public.audit_log(id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      event text NOT NULL, payload jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());`);
  sql(file('fixtures/knowledge-legacy-catalog-20260920.sql'));
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const name of ['20260913160000_knowledge_foundation.sql', '20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql', '20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql', '20260913164000_knowledge_read_policy.sql']) sql(file(M + name));
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  for (const name of ['20260913164500_knowledge_queue_status.sql', '20260913165000_knowledge_capture.sql',
    '20260920150000_knowledge_extraction_jobs.sql', '20260920160000_knowledge_legacy_backfill.sql',
    '20260802091000_knowledge_grains.sql', '20260802092000_grain_lexical_search.sql', '20260802093000_grain_vector_search.sql',
    '20261008100000_knowledge_grain_jobs.sql', '20260929120000_llm_config.sql']) sql(file(M + name));
  sql(`ALTER TABLE grain ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspace(id) ON DELETE SET NULL`);

  // Schema precondition only: the migration is structural and applies to a fresh database.
  fails(file(migration), /LLM_USAGE_USER_SCHEMA_REQUIRED: spend_status/);
  sql(file(M + '20261010110000_user_spend.sql'));   // seeds the owner's limits (OWNER is present)
  sql(file(migration)); sql(file(migration));   // idempotent, with seed (null) prices and no grants
  // The deploy preconditions live in the read-only check script (docs/operations/2026-10-11-spend-admission-rollout.md).
  const checkEnv = { ...env, PGHOST: '127.0.0.1', PGPORT: '55439', PGDATABASE: database, ...(process.env.PGUSER ? { PGUSER: process.env.PGUSER } : {}) };
  const check = () => { try { return { code: 0, out: execFileSync('node', [new URL('./check-spend-preconditions.mjs', import.meta.url).pathname], { encoding: 'utf8', env: checkEnv, stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; } };
  let c = check();
  assert.equal(c.code, 1, c.out); assert.match(c.out, /LLM_MODEL_PRICES_REQUIRED/); assert.match(c.out, /openai:gpt-4o-mini: used by .*classify/); assert.doesNotMatch(c.out, /SPEND_LIMIT_ROWS_REQUIRED/);
  sql(`CREATE TABLE public.feature_grant(user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, feature text NOT NULL, PRIMARY KEY(user_id, feature));
       INSERT INTO public.feature_grant VALUES (${q(OWNER)},'semantic_search'),(${q(B)},'semantic_search'),(${q(B)},'knowledge_digest');`);
  c = check();
  assert.equal(c.code, 1); assert.match(c.out, /SPEND_LIMIT_ROWS_REQUIRED/); assert.match(c.out, /1 of 2 granted user\(s\) lack limits \(llm_text: 1, embedding: 1\)/);
  assert.doesNotMatch(c.out, new RegExp(B), 'user ids never leave the check'); assert.doesNotMatch(c.out, /55439|1000000/, 'no connection or price details');
  const rpc = (name, params) => `SET ROLE service_role; SELECT public.${name}(${params.map(p => p === null ? 'NULL' : typeof p === 'number' ? String(p) : q(p)).join(',')});`;
  sql(rpc('admin_set_spend_limit', [B, 'llm_text', 'day', 2 * CNY, OWNER]));
  sql(rpc('admin_set_spend_limit', [B, 'embedding', 'day', 1 * CNY, OWNER]));
  // Price every seeded model (what the owner does in /settings/llm before the deploy).
  sql(`INSERT INTO llm_private.config_version(config, note)
       SELECT (SELECT jsonb_set(c.config, '{models}', (SELECT jsonb_object_agg(k, jsonb_set(v, '{price}', '{"version":2,"input":1000000,"output":4000000}'::jsonb))
                 FROM jsonb_each(c.config->'models') e(k, v)))
               FROM llm_private.config_version c ORDER BY id DESC LIMIT 1), 'priced for P0-d'`);
  c = check();
  assert.equal(c.code, 0, c.out); assert.match(c.out, /^OK: \d+ task model\(s\) priced, 2 granted user\(s\)/);
  // Missing prerequisites are a distinct exit code, without leaking anything.
  let unavailable; try { execFileSync('node', [new URL('./check-spend-preconditions.mjs', import.meta.url).pathname], { encoding: 'utf8', env: { ...checkEnv, PGDATABASE: 'postgres' }, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { unavailable = e; }
  assert.equal(unavailable?.status, 2); assert.match(String(unavailable.stderr), /PRECONDITION_CHECK_UNAVAILABLE/);

  // llm_usage_record: with and without user_id (old callers keep working).
  const row = (over = {}) => ({ call_id: randomUUID(), attempt: 0, task: 'classify', config_version: 1, provider_id: 'openai', model: 'gpt-4o-mini',
    response_model: null, ok: true, error_class: null, input_tokens: 10, output_tokens: 2, unit_price_input: 1, unit_price_output: 1, price_version: 1,
    cost_micro_cny: 0, latency_ms: 5, ...over });
  assert.deepEqual(JSON.parse(sql(rpc('llm_usage_record', [JSON.stringify([row(), row({ user_id: B })])]))), { ok: true, inserted: 2 });
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_agg(user_id ORDER BY id) FROM llm_private.usage`)), [null, B]);
  fails(`SET ROLE service_role; SELECT public.llm_usage_record(${q(JSON.stringify([row({ user_id: 'not-a-uuid' })]))}::jsonb)`, /invalid input syntax for type uuid/);

  // ── Grain claims ───────────────────────────────────────────────────────────────────────────────
  const article = (user, body = `Synthetic 原文 ${randomUUID()} `.repeat(8)) => {
    const saved = randomUUID(), url = `https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(user)},${q(url)},'Synthetic title',${q(body)})`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    const epoch = sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}),1)`);
    assert.equal(JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(user)},${q(saved)},${q(fingerprint)},${q(url)},${epoch})`)).ok, true);
    return sql(`SELECT id FROM content_item WHERE saved_url_id=${q(saved)}`);
  };
  const job = item => JSON.parse(sql(`SELECT to_jsonb(j) FROM knowledge_grain_job j WHERE item_id=${q(item)}`) || 'null');
  const claim = (limit = 5, cap = 100, userCap = null, lease = 60) =>
    JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_grain_jobs_claim(${limit},${lease},${cap}${userCap === null ? '' : ',' + userCap})`));
  const defer = (j, until = null, paid = null) => JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_grain_job_defer(${q(j.user_id)},${q(j.item_id)},${q(j.lease_token)},${until === null ? 'NULL' : q(until)}${paid === null ? '' : ',' + paid})`));
  const attempts = (where = 'true') => Number(sql(`SELECT count(*) FROM knowledge_grain_attempt WHERE ${where}`));
  // What the daily caps count: every claim except unpaid deferrals (SPEND_DEFERRED).
  const counted = (where = 'true') => attempts(`(${where}) AND error_code IS DISTINCT FROM 'SPEND_DEFERRED'`);
  const settleAll = jobs => { for (const j of jobs) sql(`SET ROLE service_role; SELECT public.knowledge_grain_job_complete(${q(j.user_id)},${q(j.item_id)},${q(j.lease_token)},'skipped','[]'::jsonb)`); };

  const owned = [article(OWNER), article(OWNER), article(OWNER)];
  const bees = [article(B), article(B), article(B)];
  const cees = [article(C), article(C)];
  assert.equal(sql(`SELECT count(*) FROM knowledge_grain_job WHERE state='queued'`), '8');
  // Round-robin with a per-user cap of 2: owner, B, owner, B; C is skipped whole (no limit rows).
  let out = claim(10, 100, 2);
  assert.deepEqual(out.jobs.map(j => j.user_id), [OWNER, B, OWNER, B]);
  assert.deepEqual([out.user_cap, out.skipped_users, out.cap, out.used_today], [2, 1, 100, 4]);
  assert.ok(out.jobs.every(j => !cees.includes(j.item_id)));
  // Nothing more for owner/B today under the per-user cap; C still skipped.
  assert.deepEqual(claim(10, 100, 2).jobs, []);
  settleAll(out.jobs);
  // Without a per-user cap the remaining due jobs come (round-robin), C still skipped; 3-arg call works.
  out = claim(10, 100);
  assert.deepEqual(out.jobs.map(j => j.user_id), [OWNER, B]);
  assert.deepEqual([out.user_cap, out.skipped_users], [null, 1]);
  settleAll(out.jobs);
  // Give C limits: C's jobs are claimable; exhaust B's embedding quota: B is skipped.
  sql(rpc('admin_set_spend_limit', [C, 'llm_text', 'day', 2 * CNY, OWNER])); sql(rpc('admin_set_spend_limit', [C, 'embedding', 'day', 1 * CNY, OWNER]));
  sql(`UPDATE knowledge_grain_job SET state='queued', next_run_at=now() WHERE user_id IN (${q(B)},${q(OWNER)})`);
  const bReserve = JSON.parse(sql(rpc('spend_reserve', [B, 'embedding', 1 * CNY, randomUUID(), 1])));
  assert.equal(bReserve.ok, true);
  out = claim(10, 100, 5);
  assert.deepEqual([...new Set(out.jobs.map(j => j.user_id))].sort(), [OWNER, C].sort());
  assert.equal(out.skipped_users, 1);
  // The per-user cap counts today's attempts: the owner already made 3, so 2 more; C gets both.
  assert.deepEqual([out.jobs.filter(j => j.user_id === OWNER).length, out.jobs.filter(j => j.user_id === C).length], [2, 2]);
  assert.equal(attempts(`user_id=${q(OWNER)}`), 5);
  settleAll(out.jobs);
  sql(rpc('spend_release', [bReserve.reservation_id]));
  // Deployment cap still the master switch.
  assert.deepEqual(claim(10, 0, 5).jobs, []);
  // No starvation: 102 quota-less users with earlier due jobs must not crowd an eligible user's job
  // out of the candidate window (eligibility is decided per user before candidates are drawn).
  const crowd = Array.from({ length: 102 }, () => randomUUID());
  sql(`INSERT INTO auth.users SELECT unnest(ARRAY[${crowd.map(q).join(',')}]::uuid[]); INSERT INTO public.profiles(id) SELECT unnest(ARRAY[${crowd.map(q).join(',')}]::uuid[]);`);
  for (const u of crowd) article(u);
  sql(`UPDATE knowledge_grain_job SET next_run_at = now() - interval '1 hour' WHERE user_id = ANY(ARRAY[${crowd.map(q).join(',')}]::uuid[])`);
  const eligible = article(C);
  sql(`UPDATE knowledge_grain_job SET state='done' WHERE user_id IN (${q(OWNER)},${q(B)}) AND state='queued'`);
  out = claim(1, 100, 5);
  assert.deepEqual(out.jobs.map(j => j.item_id), [eligible]);
  assert.equal(out.skipped_users, 102);
  settleAll(out.jobs);   // the quota-less crowd stays queued and skipped for the rest of the run
  // Rotation across one-slot claims: the least recently claimed eligible user goes first, so two
  // consecutive claim(1) calls serve two users even though one of them has the older backlog.
  sql(`UPDATE knowledge_grain_job SET state='queued', next_run_at=now() - interval '2 hours' WHERE user_id=${q(C)} AND item_id<>${q(eligible)};
       UPDATE knowledge_grain_job SET state='queued', next_run_at=now() - interval '1 hour' WHERE user_id=${q(OWNER)}`);
  const first = claim(1, 100), second = claim(1, 100);
  assert.deepEqual([first.jobs[0].user_id, second.jobs[0].user_id], [OWNER, C], 'C was served most recently, so the owner goes first, then C');
  settleAll([...first.jobs, ...second.jobs]);
  sql(`UPDATE knowledge_grain_job SET state='done' WHERE user_id IN (${q(OWNER)},${q(C)}) AND state='queued'`);

  // ── Defer ──────────────────────────────────────────────────────────────────────────────────────
  sql(`UPDATE knowledge_grain_job SET state='queued', next_run_at=now(), attempts=0 WHERE user_id=${q(B)}`);
  out = claim(1, 100, 5);
  const leased = out.jobs[0]; assert.equal(leased.user_id, B);
  sql(`UPDATE knowledge_grain_job SET next_run_at=now()+interval '1 day' WHERE user_id=${q(B)} AND item_id<>${q(leased.item_id)}`);   // only this job is due below
  assert.equal(job(leased.item_id).attempts, 1); assert.equal(attempts(`lease_token=${q(leased.lease_token)}`), 1);
  const until = '2031-01-02T00:00:00Z';
  let d = defer(leased, until);
  assert.deepEqual([d.ok, d.state, d.attempts], [true, 'queued', 0]);
  assert.equal(new Date(d.next_run_at).toISOString(), new Date(until).toISOString());
  let j = job(leased.item_id);
  assert.deepEqual([j.state, j.attempts, j.lease_token, j.lease_until, j.error_code, new Date(j.next_run_at).toISOString()], ['queued', 0, null, null, 'SPEND_LIMIT', new Date(until).toISOString()]);
  assert.equal(counted(`lease_token=${q(leased.lease_token)}`), 0, 'a deferred claim is not a paid attempt');
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_build_object('outcome', outcome, 'error_code', error_code, 'finished', finished_at IS NOT NULL) FROM knowledge_grain_attempt WHERE lease_token=${q(leased.lease_token)}`)), { outcome: 'retry', error_code: 'SPEND_DEFERRED', finished: true }, 'the row stays as scheduling history');
  assert.equal(sql(`SELECT max(claimed_at) = (SELECT claimed_at FROM knowledge_grain_attempt WHERE lease_token=${q(leased.lease_token)}) FROM knowledge_grain_attempt WHERE user_id=${q(B)}`), 't', 'an unpaid deferral still advances the user\'s turn');
  assert.deepEqual(defer(leased, until), { ok: false, code: 'GRAIN_LEASE_LOST' });
  assert.deepEqual(claim(10, 100, 5).jobs.filter(x => x.item_id === leased.item_id), [], 'deferred job is not due');
  // Default p_until: next UTC day; an earlier p_until never schedules in the past.
  sql(`UPDATE knowledge_grain_job SET next_run_at=now() WHERE item_id=${q(leased.item_id)}`);
  const again = claim(1, 100, 5).jobs.find(x => x.item_id === leased.item_id);
  d = defer(again);
  assert.equal(d.next_run_at.slice(0, 10), sql(`SELECT ((now() AT TIME ZONE 'UTC')::date + 1)::text`));
  assert.equal(sql(`SELECT (next_run_at AT TIME ZONE 'UTC')::text FROM knowledge_grain_job WHERE item_id=${q(leased.item_id)}`).slice(11, 19), '00:00:00');
  sql(`UPDATE knowledge_grain_job SET next_run_at=now() WHERE item_id=${q(leased.item_id)}`);
  const third = claim(1, 100, 5).jobs.find(x => x.item_id === leased.item_id);
  assert.ok(new Date(defer(third, '2000-01-01T00:00:00Z').next_run_at).getTime() > Date.now() - 60_000);
  // p_paid = true (extraction paid, embedding refused): the attempt row stays as a retry for the caps,
  // the article still gets its retry budget back.
  sql(`UPDATE knowledge_grain_job SET next_run_at=now() WHERE item_id=${q(leased.item_id)}`);
  const paidClaim = claim(1, 100, 5).jobs.find(x => x.item_id === leased.item_id);
  const paidBefore = counted(`user_id=${q(B)}`);
  d = defer(paidClaim, until, true);
  assert.deepEqual([d.ok, d.state, d.attempts, d.paid], [true, 'queued', 0, true]);
  assert.equal(counted(`user_id=${q(B)}`), paidBefore, 'a paid attempt stays counted');
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_build_object('outcome', outcome, 'error_code', error_code, 'finished', finished_at IS NOT NULL) FROM knowledge_grain_attempt WHERE lease_token=${q(paidClaim.lease_token)}`)), { outcome: 'retry', error_code: 'SPEND_LIMIT', finished: true });
  assert.deepEqual([job(leased.item_id).state, job(leased.item_id).attempts], ['queued', 0]);
  fails(`SET ROLE service_role; SELECT public.knowledge_grain_job_defer(NULL,${q(leased.item_id)},${q(randomUUID())},NULL)`, /GRAIN_INVALID_INPUT/);
  for (const role of ['anon', 'authenticated']) {
    fails(`SET ROLE ${role}; SELECT public.knowledge_grain_job_defer(${q(B)},${q(leased.item_id)},${q(randomUUID())},NULL)`, /permission denied/);
    fails(`SET ROLE ${role}; SELECT public.knowledge_grain_job_defer(${q(B)},${q(leased.item_id)},${q(randomUUID())},NULL,true)`, /permission denied/);
    fails(`SET ROLE ${role}; SELECT public.knowledge_grain_jobs_claim(1,60,100,5)`, /permission denied/);
  }

  // ── The JS side against this database: a psql-backed "supabase" client ────────────────────────
  const literal = v => v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? String(v)
    : typeof v === 'object' ? `${q(JSON.stringify(v))}::jsonb` : q(v);
  const db = { rpc: async (name, params) => {
    try { return { data: JSON.parse(await sqlAsync(`SET ROLE service_role; SELECT public.${name}(${Object.entries(params).map(([k, v]) => `${k} => ${literal(v)}`).join(', ')})`)), error: null }; }
    catch (error) { return { data: null, error: { message: String(error.stderr || error.message).slice(0, 200) } }; }
  } };
  const { __setConfigLoaderForTests } = await import('../app/api/lib/llm/config.js');
  const { __setUsageSinkForTests } = await import('../app/api/lib/llm/usage.js');
  const { __setSpendGateForTests, rpcSpendGate } = await import('../app/api/lib/llm/admission.js');
  const { runGrainWorker } = await import('../app/api/lib/knowledge/grain-worker.js');
  const { classifyContent } = await import('../app/api/lib/knowledge/classify.js');
  const { embedText } = await import('../app/api/lib/knowledge/embed.js');
  const current = JSON.parse(sql(`SELECT public.llm_config_current()`));
  __setConfigLoaderForTests(async () => ({ version: current.version, config: current.config }));
  const pendingUsage = [];
  __setUsageSinkForTests(async rows => { const r = await db.rpc('llm_usage_record', { p_rows: rows }); if (r.error) throw new Error(r.error.message); }, fn => pendingUsage.push(fn()));
  __setSpendGateForTests(rpcSpendGate(async () => db));
  process.env.OPENAI_API_KEY = 'synthetic-key-never-sent';   // provider calls below are stubbed
  const providerCalls = [], streamBodies = [];
  const vec = Array.from({ length: 1024 }, () => 0.01);
  globalThis.fetch = async (url, init) => {
    providerCalls.push(url);
    if (typeof init?.body === 'string' && JSON.parse(init.body).stream === true) {   // streamed translation (TokenHub learnings D)
      streamBodies.push(JSON.parse(init.body));
      return new Response('data: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (String(url).includes('/embeddings')) return Response.json({ model: 'text-embedding-3-small', data: [{ index: 0, embedding: vec }], usage: { prompt_tokens: 7 } });
    // One JSON body serves both tasks: grain extraction reads `grains`, classification reads the rest.
    return Response.json({ model: 'gpt-4o-mini', choices: [{ finish_reason: 'stop', message: { content: '{"grains":[{"kind":"claim","text":"事实一"}],"folder":"05-knowledge","tags":["测试"],"one_line_summary":"摘要"}' } }], usage: { prompt_tokens: 120, completion_tokens: 30 } });
  };

  // Spec §3.5 test: B's quota is gone, 10 articles are queued → all deferred to the next window,
  // attempts unchanged, none failed; after the window they complete.
  sql(`DELETE FROM knowledge_grain_job WHERE user_id=${q(B)}; UPDATE knowledge_grain_job SET state='done', lease_token=NULL, lease_until=NULL WHERE user_id<>${q(B)}`);
  const ten = Array.from({ length: 10 }, () => article(B));
  const bLimit = JSON.parse(sql(rpc('spend_reserve', [B, 'llm_text', 2 * CNY, randomUUID(), 1])));   // today's llm_text is gone
  assert.equal(bLimit.ok, true);
  sql(`UPDATE knowledge_grain_job SET next_run_at=now() WHERE user_id=${q(B)}`);
  // The claim skips B entirely (quota exhausted) …
  assert.deepEqual(await runGrainWorker(db, { dailyCap: 100, userDailyCap: 50, budgetMs: 30_000, concurrency: 3 }), { claimed: 0, done: 0, skipped: 0, retried: 0, deferred: 0, lost: 0 });
  const bJobs = () => JSON.parse(sql(`SELECT jsonb_agg(to_jsonb(j)) FROM knowledge_grain_job j WHERE user_id=${q(B)}`));
  assert.ok(bJobs().every(x => x.state === 'queued' && x.attempts === 0 && x.error_code === null));
  // … and when the limit is reached between claim and call, the leased job is deferred (not failed,
  // not counted) and the next claim skips B: nothing else is touched until the window resets.
  sql(rpc('spend_release', [bLimit.reservation_id]));
  const worker = async (extraReserve = true) => {
    let n = 0;
    const extract = async (item, opts) => {
      // Simulate the quota running out at the first paid call of this run: reserve the rest once.
      if (extraReserve && n++ === 0) { const r = await db.rpc('spend_reserve', { p_user: B, p_meter: 'llm_text', p_upper_bound_micro_cny: 2 * CNY, p_request_id: randomUUID(), p_attempt_no: 1 }); assert.equal(r.data.ok, true); }
      const { extractGrainsStrict } = await import('../app/api/lib/knowledge/grain-extract.js');
      return extractGrainsStrict(item, opts);
    };
    return runGrainWorker(db, { extract, dailyCap: 100, userDailyCap: 50, budgetMs: 30_000, concurrency: extraReserve ? 1 : 3 });
  };
  let stats = await worker();
  assert.deepEqual([stats.claimed, stats.deferred, stats.retried, stats.done, stats.lost], [1, 1, 0, 0, 0]);
  assert.equal(bJobs().filter(x => x.error_code === 'SPEND_LIMIT' && new Date(x.next_run_at) > new Date()).length, 1);
  assert.ok(bJobs().every(x => x.state === 'queued' && x.attempts === 0), 'all 10 queued, attempts unchanged, none failed');
  const tenIds = `item_id IN (${ten.map(q).join(',')})`;
  assert.equal(counted(tenIds), 0, 'no deferred claim counts as an attempt'); assert.equal(attempts(tenIds), 1, 'but the deferral is on record');
  assert.equal(providerCalls.length, 0, 'no provider was contacted for B');
  // Next window: release the exhausting reservation (the day rolled over) and pull next_run_at forward.
  sql(`UPDATE user_spend_ledger SET state='released', settled_at=now() WHERE user_id=${q(B)} AND state='reserved'`);
  sql(`UPDATE knowledge_grain_job SET next_run_at=now() WHERE user_id=${q(B)}`);
  stats = await worker(false);
  assert.deepEqual([stats.claimed, stats.done, stats.deferred, stats.retried], [10, 10, 0, 0]);
  assert.ok(bJobs().every(x => x.state === 'done' && x.attempts === 1 && x.error_code === null));
  assert.equal(counted(tenIds), 10); assert.equal(attempts(tenIds), 11);
  assert.equal(providerCalls.length, 20, '10 extractions + 10 embedding batches');
  const bLedger = JSON.parse(sql(`SELECT jsonb_object_agg(meter, n) FROM (SELECT meter, count(*) n FROM user_spend_ledger WHERE user_id=${q(B)} AND state='settled' GROUP BY meter) s`));
  assert.deepEqual(bLedger, { llm_text: 10, embedding: 10 });
  providerCalls.length = 0;

  // Upgrade existing installation: the owner's classify + embed keep working with the seeded limits
  // and leave settled ledger rows and attributed usage rows.
  const before = Number(sql(`SELECT count(*) FROM user_spend_ledger WHERE user_id=${q(OWNER)}`));
  const classified = await classifyContent({ title: '测试标题', content: '测试正文 '.repeat(50) }, { userId: OWNER });
  assert.deepEqual(classified, { folder: '05-knowledge', tags: ['测试'], one_line_summary: '摘要' });
  assert.equal((await embedText('查询', { userId: OWNER })).length, 1024);
  await Promise.all(pendingUsage.splice(0));
  assert.equal(providerCalls.length, 2);
  const ownerRows = JSON.parse(sql(`SELECT jsonb_agg(jsonb_build_object('meter', meter, 'state', state, 'reserved', reserved_micro_cny, 'settled', settled_micro_cny) ORDER BY created_at) FROM user_spend_ledger WHERE user_id=${q(OWNER)}`)).slice(before);
  assert.deepEqual(ownerRows.map(x => [x.meter, x.state]), [['llm_text', 'settled'], ['embedding', 'settled']]);
  assert.equal(ownerRows[0].settled, Math.round((120 * 1_000_000 + 30 * 4_000_000) / 1_000_000));
  assert.ok(ownerRows.every(x => x.settled <= x.reserved && x.reserved > 0));
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_agg(task ORDER BY id) FROM llm_private.usage WHERE user_id=${q(OWNER)}`)), ['classify', 'embed']);
  const ownerStatus = JSON.parse(sql(rpc('spend_status', [OWNER, 'llm_text'])));
  assert.equal(ownerStatus.used, ownerRows[0].settled); assert.equal(ownerStatus.reserved, 0);
  // TokenHub learnings D: a streamed call asks for usage and its reservation is settled from the reported usage when
  // the stream ends (not left for reconciliation); a stream with no usage keeps its reservation.
  {
    const { complete, resolveTask } = await import('../app/api/lib/llm/client.js');
    const ledgerBefore = JSON.parse(sql(`SELECT count(*) FROM user_spend_ledger WHERE user_id=${q(OWNER)}`));
    const streamed = await complete({ snapshot: await resolveTask('translate'), messages: [{ role: 'user', content: 'x' }], userId: OWNER });
    assert.deepEqual(streamBodies.at(-1).stream_options, { include_usage: true });
    await streamed.finish(true, undefined, { inputTokens: 100, outputTokens: 50, responseModel: 'gpt-4o-mini' });
    await Promise.all(pendingUsage.splice(0));
    const unknown = await complete({ snapshot: await resolveTask('translate'), messages: [{ role: 'user', content: 'x' }], userId: OWNER });
    await unknown.finish(true); await Promise.all(pendingUsage.splice(0));
    const rows = JSON.parse(sql(`SELECT jsonb_agg(jsonb_build_object('state', state, 'settled', settled_micro_cny, 'reserved', reserved_micro_cny) ORDER BY created_at) FROM user_spend_ledger WHERE user_id=${q(OWNER)}`)).slice(ledgerBefore);
    assert.equal(rows.length, 2);
    assert.deepEqual([rows[0].state, rows[0].settled], ['settled', 100 + 200], 'settled at the provider-reported usage when the stream ended');
    assert.ok(rows[0].settled <= rows[0].reserved);
    assert.equal(rows[1].state, 'reserved', 'no reported usage: the reservation stays for reconciliation');
    assert.deepEqual(JSON.parse(sql(`SELECT jsonb_agg(jsonb_build_object('t', task, 'i', input_tokens, 'o', output_tokens, 'ok', ok) ORDER BY id) FROM llm_private.usage WHERE user_id=${q(OWNER)} AND task='translate'`)),
      [{ t: 'translate', i: 100, o: 50, ok: true }, { t: 'translate', i: null, o: null, ok: true }]);
    sql(rpc('spend_release', [sql(`SELECT reservation_id FROM user_spend_ledger WHERE user_id=${q(OWNER)} AND state='reserved' ORDER BY created_at DESC LIMIT 1`)]));   // leave the owner clean for the checks below
    providerCalls.length = 2;
  }
  // Without a limit row (a fresh second user) the owner-path functions refuse instead of calling.
  const D = randomUUID(); sql(`INSERT INTO auth.users VALUES(${q(D)}); INSERT INTO public.profiles(id) VALUES(${q(D)})`);
  assert.equal((await classifyContent({ title: 't', content: 'c' }, { userId: D })).folder, '00-inbox');   // fail-safe default, no provider call
  await assert.rejects(embedText('x', { userId: D }), { code: 'SPEND_LIMIT_MISSING' });
  assert.equal(providerCalls.length, 2);

  // ── Rollback ───────────────────────────────────────────────────────────────────────────────────
  sql(file(rollback)); sql(file(rollback));
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('knowledge_grain_job_defer')`), '0');
  assert.equal(sql(`SELECT pg_get_function_identity_arguments('public.knowledge_grain_jobs_claim'::regproc)`), 'p_limit integer, p_lease_seconds integer, p_daily_cap integer');
  assert.ok(claim(10, 100).jobs.length >= 0);
  fails(`SET ROLE service_role; SELECT public.knowledge_grain_jobs_claim(1,60,100,5)`, /does not exist/);
  assert.equal(sql(`SELECT count(*) FROM information_schema.columns WHERE table_schema='llm_private' AND table_name='usage' AND column_name='user_id'`), '0');
  assert.deepEqual(JSON.parse(sql(rpc('llm_usage_record', [JSON.stringify([row({ user_id: B })])]))), { ok: true, inserted: 1 });   // extra key ignored again
  console.log('PASS: P0-d wiring — pre-deploy gates, usage user_id, per-user grain claims (cap, round-robin, quota skip), defer without counting attempts, 10 deferred articles recover next window, owner upgrade path settles ledger rows, and rollback restores the previous contract.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
