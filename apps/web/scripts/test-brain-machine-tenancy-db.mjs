#!/usr/bin/env node
// Second-user Phase 3 §3.4 / §4 (docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md), PostgreSQL gates
// for supabase/migrations/20261022130000_brain_machine_tenancy.sql:
//   node apps/web/scripts/test-brain-machine-tenancy-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (trust-boundary harness);
// no application credentials, no network beyond the loopback interface.
// Covers: tenant isolation of the job RPCs (A's job with B's user), atomic spend_reserve inside enqueue (once per
// job, none on dedupe, SPEND_LIMIT leaves no job, concurrent enqueue), the attempt model (claim unique(job, attempt),
// ATTEMPT_MISMATCH, old-attempt replay), bound_exceeded (spend_reserve_raise in place, once, refusals), protocol-2
// publish with usage (settle = usage total, append-only usage table, digest replay, USAGE_INVALID keeps the
// reservation), usage_report, release/keep rules, deletion hold + deletion plan, principal lookups, model bound
// reporting, idempotent re-application and rollback.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createDatabase, q, qj, errorText, PG_HOST, PG_PORT, pgUser } from './trust-boundary/lib/pg.mjs';
import { PSQL_VARIABLES } from './bridge/local-schema.mjs';
import { DIMENSIONS, analysisDigest, usageDigest } from '../app/api/lib/brain-cloud/contract.js';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const migration = readFileSync(new URL('../../../supabase/migrations/20261022130000_brain_machine_tenancy.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../../supabase/rollbacks/20261022130000_brain_machine_tenancy.sql', import.meta.url), 'utf8');
let passed = 0;
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };
const M = 1_000_000;

const db = await createDatabase(repoRoot);
const asyncSql = async statement => (await promisify(execFile)('psql', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', PG_HOST, '-p', PG_PORT, ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', db.name, ...PSQL_VARIABLES, '-c', statement],
  { encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))), PGCLIENTENCODING: 'UTF8', PGPASSFILE: `/tmp/${db.name}.no-pgpass` } })).stdout.trim();
const svcSql = statement => db.as(null, 'service_role', statement);
const service = statement => db.asUserJson(null, 'service_role', statement);
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};
const accessSql = (action, input, who) => svcSql(`SELECT public.brain_machine_access(${q(who)}, ${q(action)}, ${qj(input)})`);
const access = (action, input, who) => db.json(accessSql(action, input, who));
const model = (action, input, who) => service(`SELECT public.brain_machine_model(${q(who)}, ${q(action)}, ${qj(input)})`);
const ledger = id => db.json(`SELECT to_jsonb(g) FROM public.user_spend_ledger g WHERE reservation_id = ${q(id)}`);
const jobRow = id => db.json(`SELECT to_jsonb(j) FROM brain_machine_private.job j WHERE id = ${q(id)}`);
const spend = who => service(`SELECT public.spend_status(${q(who)}, 'brain_analysis')`);
const addUser = email => { const id = randomUUID(); db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(id)}, ${q(email)})`); return id; };
const tag = () => randomUUID().slice(0, 8);
const limit = (who, micro) => db.sql(`INSERT INTO public.user_spend_limit(user_id, meter, "window", limit_micro_cny) VALUES (${q(who)}, 'brain_analysis', 'total', ${micro}) ON CONFLICT (user_id, meter) DO UPDATE SET limit_micro_cny = ${micro}`);
const report = (who, boundMicro, version, m = 'deepseek-flash') => model('report', { model: m, bound_micro_cny: boundMicro, bound_version: version }, who);

function article(who, body = `Synthetic body ${randomUUID()} 原文`) {
  const saved = randomUUID(), url = `https://synthetic.test/${saved}`;
  db.sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES (${q(saved)}, ${q(who)}, ${q(url)}, 'Title', ${q(body)})`);
  const fingerprint = db.sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
  const epoch = db.sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}), 1)`);
  eq(service(`SELECT public.knowledge_legacy_import_apply(${q(who)}, ${q(saved)}, ${q(fingerprint)}, ${q(url)}, ${epoch})`).ok, true, 'import fixture');
  const source = access('source', { saved_id: saved }, who);
  eq(source.ok, true, 'source fixture');
  return { saved, body, pins: source.pins };
}
let authN = 0;
const enqueueInput = (a, authorization_id = randomUUID(), m = 'deepseek-flash') => ({ authorization_id, saved_id: a.saved, pins: a.pins, model: m, authorize_external_processing: true });
const enqueue = (who, a, authorization_id, m) => access('enqueue', enqueueInput(a, authorization_id, m), who);
function analysisFor(jobId, a, m = 'deepseek-flash') {
  const quote = { quote: a.body, byte_start: 0, byte_end: Buffer.byteLength(a.body) };
  return {
    protocol: 'pa-brain-machine/1', job_id: jobId, pins: a.pins, provider: 'deepseek-api', model: m, producer_commit: 'a'.repeat(40),
    generated_at: new Date().toISOString(), review_status: 'unreviewed', semantic_support: 'unchecked', source_completeness: 'unknown', cost_usd: null, cost_basis: 'unknown',
    receipt_hashes: { score: 'b'.repeat(64), curate: 'c'.repeat(64) }, summary: 'Synthetic test only', topics: ['test'], next_actions: [], conclusion: 'read',
    dimensions: DIMENSIONS.map(id => ({ id, value: 1, reason: 'Test', evidence: { kind: 'source', ...quote } })),
    claims: [{ text: 'Test', ...quote, epistemic_type: 'source_claim' }],
  };
}
const usageOf = (total, basis, calls = 1) => {
  const each = Math.floor(total / calls), list = Array.from({ length: calls }, (_, i) => ({ input_tokens: 100 + i, output_tokens: 10 + i, cost_micro_cny: i === calls - 1 ? total - each * (calls - 1) : each }));
  return { calls: list, total_micro_cny: total, basis_version: basis };
};
const publishInput = (jobId, a, attempt, usage, m) => {
  const analysis = analysisFor(jobId, a, m);
  return { job_id: jobId, attempt, analysis, digest: analysisDigest(analysis, usage), usage, usage_digest: usageDigest(usage) };
};
/** Revoke (and thereby release) every unclaimed job of the user so the next claim leases the job under test. */
const clearPending = who => { for (const id of db.sql(`SELECT id FROM brain_machine_private.job WHERE user_id = ${q(who)} AND state = 'pending'`).split('\n').filter(Boolean)) access('revoke', { job_id: id }, who); };
/** enqueue → claim → start (all attempt 1); returns the job and claim. */
function started(who, a, requestId = randomUUID()) {
  clearPending(who);
  const queued = enqueue(who, a);
  eq(queued.ok, true, 'enqueue ok');
  const claim = access('claim', { request_id: requestId }, who);
  eq(claim.job_id, queued.job.id, 'the claim is the queued job');
  eq(access('start', { job_id: claim.job_id, attempt: claim.attempt, execution_id: randomUUID() }, who).ok, true, 'start ok');
  return { job: queued.job, claim, requestId };
}

try {
  const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
  const A = addUser(`a-${tag()}@synthetic.test`), B = addUser(`b-${tag()}@synthetic.test`), C = addUser(`c-${tag()}@synthetic.test`);

  // ── 0. Shape ────────────────────────────────────────────────────────────────────────────────────────
  eq(db.sql(`SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'brain_machine_private' AND table_name = 'usage'`),
    'job_id:uuid,attempt:integer,usage:jsonb,usage_digest:text,created_at:timestamp with time zone', 'usage table columns');
  eq(db.sql(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'brain_machine_private.usage'::regclass AND contype = 'p'`), 'PRIMARY KEY (job_id, attempt)', 'usage primary key');
  eq(db.sql(`SELECT count(*) FROM pg_constraint WHERE conrelid = 'brain_machine_private.usage'::regclass AND contype = 'f' AND confrelid = 'brain_machine_private.job'::regclass`), '1', 'usage references job');
  eq(db.sql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'brain_machine_private.usage'::regclass`), 't', 'usage RLS');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    eq(db.sql(`SELECT has_table_privilege('${role}', 'brain_machine_private.usage', 'SELECT,INSERT,UPDATE,DELETE')`), 'f', `${role} has no usage privilege`);
  }
  eq(db.sql(`SELECT string_agg(column_name || ':' || data_type || ':' || is_nullable, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_schema = 'brain_machine_private' AND table_name = 'job' AND column_name IN ('spend_reservation_id','bound_micro_cny','bound_version','attempt')`),
    'attempt:integer:NO,bound_micro_cny:bigint:YES,bound_version:text:YES,spend_reservation_id:uuid:YES', 'job columns');
  eq(db.sql(`SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'brain_machine_private.claim'::regclass AND contype = 'u'`), 'claim_job_attempt_key', 'claim is unique per (job, attempt) only');
  ok(db.sql(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'claim_job_attempt_key'`).includes('(job_id, attempt)'), 'claim unique columns');
  eq(db.sql(`SELECT ordinal_position IS NOT NULL FROM information_schema.columns WHERE table_schema='brain_machine_private' AND table_name='claim' AND column_name='attempt'`), 't', 'claim.attempt');
  for (const [fn, args] of [['spend_reserve_raise', 'uuid,bigint'], ['brain_worker_principal_lookup', 'text'], ['brain_worker_principal_count', '']]) {
    eq(db.sql(`SELECT has_function_privilege('service_role', 'public.${fn}(${args})', 'EXECUTE')::text || has_function_privilege('authenticated', 'public.${fn}(${args})', 'EXECUTE')::text || has_function_privilege('anon', 'public.${fn}(${args})', 'EXECUTE')::text`), 'truefalsefalse', `${fn}: service_role only`);
  }
  for (const fn of ['public.brain_machine_access(uuid,text,jsonb)', 'public.brain_machine_model(uuid,text,jsonb)']) {
    ok(db.sql(`SELECT account_erase_private.wrapped_pair_ok(${q(fn)}::regprocedure)`) === 't', `${fn}: still behind the deletion-hold wrapper`);
  }
  eq(db.sql(`SELECT count(*) FROM account_erase_private.exclusion WHERE relation = 'brain_machine_private.usage'::regclass`), '1', 'usage is a reviewed deletion exclusion (erased with its job)');
  eq(db.sql(`SELECT count(*) FROM pg_trigger WHERE tgrelid = 'brain_machine_private.job'::regclass AND tgname = 'job_delete_usage'`), '1', 'job deletion removes its usage first');
  fails(() => db.sql(`INSERT INTO brain_machine_private.usage VALUES (gen_random_uuid(), 1, '{}', 'zz')`), /violates|foreign key|check/, 'usage_digest shape and FK enforced');

  // ── 1. enqueue is gated by a reported bound and a limit row, and reserves atomically ──────────────────
  const a0 = article(A);
  eq(enqueue(A, a0), { ok: false, code: 'BRAIN_BOUND_MISSING' }, 'no reported bound: refused');
  eq(report(A, M, 'bv1').ok, true, 'A reports a bound');
  eq(enqueue(A, a0), { ok: false, code: 'SPEND_LIMIT_MISSING', remaining: null, limit_micro_cny: null }, 'no limit row: refused, never unlimited');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.job WHERE user_id = ${q(A)}`), '0', 'a refused enqueue creates no job');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.authorization_request WHERE user_id = ${q(A)}`), '0', 'nor an authorization');
  limit(A, 3 * M);
  eq(report(B, M, 'bv1').ok, true, 'B reports a bound');
  limit(B, 1_200_000);

  const first = enqueue(A, a0);
  eq(first.ok, true, 'enqueue ok');
  const j1 = first.job;
  ok(!('spend_reservation_id' in j1), 'the reservation id never leaves the database');
  eq([j1.attempt, j1.bound_micro_cny, j1.bound_version], [1, M, 'bv1'], 'bound pinned on the job');
  const j1row = jobRow(j1.id);
  const res1 = j1row.spend_reservation_id;
  ok(!!res1, 'reservation id stored on the job');
  eq(ledger(res1), { ...ledger(res1), user_id: A, meter: 'brain_analysis', request_id: j1.id, attempt_no: 1, reserved_micro_cny: M, state: 'reserved' }, 'reservation: keyed by the job, at the pinned bound');
  // replays and de-duplication reserve nothing more
  const authId = randomUUID();
  const e1 = access('enqueue', enqueueInput(a0, authId), A), e1b = access('enqueue', enqueueInput(a0, authId), A);
  eq([e1.job.id, e1b.job.id], [j1.id, j1.id], 'same source and model: the active job is reused');
  eq(db.sql(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id = ${q(A)} AND meter = 'brain_analysis'`), '1', 'one reservation for the job, none for the replay or the de-duplicated authorization');
  eq(spend(A).reserved, M, 'reserved amount counts once');
  // a later bound does not change an existing job
  eq(report(A, 2 * M, 'bv2').ok, true, 'A reports a larger bound');
  eq(jobRow(j1.id).bound_micro_cny, M, 'the job keeps the bound it was priced under');
  eq(report(A, M, 'bv1').ok, true, 'restore');

  // limit: A has 3M, 1M used; two more fit, the next is refused with nothing written
  const a2 = article(A), a3 = article(A), a4 = article(A);
  eq(enqueue(A, a2).ok, true, 'second job');
  eq(enqueue(A, a3).ok, true, 'third job');
  const refusedAuth = randomUUID();
  const refused = access('enqueue', enqueueInput(a4, refusedAuth), A);
  eq(refused, { ok: false, code: 'SPEND_LIMIT', remaining: 0, limit_micro_cny: 3 * M }, 'limit exhausted: SPEND_LIMIT with the limit for the Reader copy');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.job WHERE user_id = ${q(A)} AND pins->>'saved_id' = ${q(a4.saved)}`), '0', 'no job created');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.authorization_request WHERE request_id = ${q(refusedAuth)}`), '0', 'no authorization recorded: a retry decides afresh');
  eq(db.sql(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id = ${q(A)}`), '3', 'no dangling reservation');
  // concurrency: B has 1.2M, a bound of 1M: of two simultaneous different articles exactly one is admitted
  const b1 = article(B), b2 = article(B);
  const race = (await Promise.all([b1, b2].map(x => asyncSql(accessSql('enqueue', enqueueInput(x), B))))).map(JSON.parse);
  eq(race.filter(r => r.ok).length, 1, 'concurrent enqueues pass the limit once');
  eq(race.filter(r => r.code === 'SPEND_LIMIT').length, 1, 'the other is refused');
  eq(db.sql(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id = ${q(B)} AND state = 'reserved'`), '1', 'one reservation');
  // the same source authorized twice at once: one job, one reservation
  const c1 = article(A);
  limit(A, 10 * M);
  const twice = (await Promise.all([0, 1].map(() => asyncSql(accessSql('enqueue', enqueueInput(c1), A))))).map(JSON.parse);
  eq(twice[0].job.id, twice[1].job.id, 'concurrent identical authorizations share one job');
  eq(db.sql(`SELECT count(*) FROM public.user_spend_ledger WHERE request_id = ${q(twice[0].job.id)}`), '1', 'and one reservation');
  limit(A, 3 * M);

  // ── 2. tenant isolation of every job-keyed operation ────────────────────────────────────────────────
  for (const [action, input] of [['job', { job_id: j1.id }], ['start', { job_id: j1.id, attempt: 1, execution_id: randomUUID() }], ['report', { job_id: j1.id, attempt: 1, error_code: 'quota' }],
    ['revoke', { job_id: j1.id }], ['usage_report', { job_id: j1.id, attempt: 1, usage: usageOf(1, 'bv1'), usage_digest: usageDigest(usageOf(1, 'bv1')) }],
    ['publish', { job_id: j1.id, attempt: 1, analysis: {}, digest: 'a'.repeat(64) }], ['feedback_outbox', { job_id: j1.id }]]) {
    eq(access(action, input, B), { ok: false, code: 'BRAIN_NOT_FOUND' }, `${action}: A's job with B's user is BRAIN_NOT_FOUND`);
  }
  eq(access('claim', { request_id: randomUUID() }, C), { ok: false, code: 'CANONICAL_IMPORT_REQUIRED' }, 'a user with no import has nothing to claim');
  eq(access('load', { saved_id: a0.saved, user_id: B }, A), { ok: false, code: 'BRAIN_INVALID_INPUT' }, 'a user_id that is not p_user is refused');
  eq(access('load', { saved_id: a0.saved, user_id: A }, A).ok, true, 'a user_id equal to p_user is harmless');
  eq(jobRow(j1.id).state, 'pending', "B's attempts did not touch A's job");

  // ── 3. claim carries the attempt and bound; unique (job, attempt) ───────────────────────────────────
  const req1 = randomUUID();
  const claim1 = access('claim', { request_id: req1 }, A);
  eq([claim1.job_id, claim1.attempt, claim1.bound_micro_cny, claim1.bound_version], [j1.id, 1, M, 'bv1'], 'claim response: attempt and bound');
  ok(!('spend_reservation_id' in claim1.job), 'claim hides the reservation id');
  eq(access('claim', { request_id: req1 }, A), claim1, 'a replayed claim returns exactly the same answer');
  eq(db.sql(`SELECT attempt || ':' || bound_micro_cny || ':' || bound_version FROM brain_machine_private.claim WHERE request_id = ${q(req1)}`), `1:${M}:bv1`, 'the claim row stores the attempt and its bound');
  fails(() => db.sql(`INSERT INTO brain_machine_private.claim(user_id, request_id, job_id, attempt) VALUES (${q(A)}, gen_random_uuid(), ${q(j1.id)}, 1)`), /claim_job_attempt_key|duplicate key/, 'a second claim of the same attempt is impossible');
  eq(access('job', { job_id: j1.id }, A).attempt, 1, 'job response carries the attempt');
  eq(access('start', { job_id: j1.id, attempt: 2, execution_id: randomUUID() }, A), { ok: false, code: 'ATTEMPT_MISMATCH' }, 'start of another attempt');
  eq(access('start', { job_id: j1.id, attempt: 'x', execution_id: randomUUID() }, A), { ok: false, code: 'BRAIN_INVALID_INPUT' }, 'attempt must be a positive integer');
  const exec1 = randomUUID();
  eq(access('start', { job_id: j1.id, attempt: 1, execution_id: exec1 }, A).ok, true, 'start');
  eq(access('start', { job_id: j1.id, execution_id: exec1 }, A).ok, true, 'protocol 1 start (no attempt) still works');
  eq(access('report', { job_id: j1.id, attempt: 2, error_code: 'quota' }, A), { ok: false, code: 'ATTEMPT_MISMATCH' }, 'report of another attempt');

  // ── 4. publish with usage ───────────────────────────────────────────────────────────────────────────
  const bad = [
    ['calls do not sum', { ...usageOf(300, 'bv1', 2), total_micro_cny: 301 }],
    ['wrong basis', usageOf(300, 'bv0')],
    ['negative cost', { calls: [{ input_tokens: 1, output_tokens: 1, cost_micro_cny: -1 }], total_micro_cny: -1, basis_version: 'bv1' }],
    ['extra key', { ...usageOf(300, 'bv1'), extra: 1 }],
  ];
  for (const [name, usage] of bad) {
    const input = publishInput(j1.id, a0, 1, usage);
    eq(access('publish', input, A).code, 'USAGE_INVALID', `USAGE_INVALID: ${name}`);
  }
  eq(access('publish', { ...publishInput(j1.id, a0, 1, usageOf(300, 'bv1')), usage_digest: 'nope' }, A).code, 'USAGE_INVALID', 'usage_digest must be a sha256 hex');
  eq(access('publish', { ...publishInput(j1.id, a0, 1, usageOf(300, 'bv1')), usage: undefined, usage_digest: usageDigest(usageOf(300, 'bv1')) }, A).code, 'USAGE_INVALID', 'a usage digest without usage');
  eq(access('publish', publishInput(j1.id, a0, 2, usageOf(300, 'bv1')), A).code, 'ATTEMPT_MISMATCH', 'publish of another attempt');
  eq(ledger(res1).state, 'reserved', 'a refused publication keeps the reservation');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.result WHERE job_id = ${q(j1.id)}`) + db.sql(`SELECT count(*) FROM brain_machine_private.usage WHERE job_id = ${q(j1.id)}`), '00', 'and writes nothing');
  const usage1 = usageOf(300, 'bv1', 2);
  const pub1 = publishInput(j1.id, a0, 1, usage1);
  const pubs = (await Promise.all([0, 1].map(() => asyncSql(accessSql('publish', pub1, A))))).map(JSON.parse);
  eq(pubs[0].ok, true, 'publish');
  eq(pubs[0], pubs[1], 'concurrent identical publications answer identically');
  eq(ledger(res1).state, 'settled', 'the reservation is settled in the same transaction');
  eq(ledger(res1).settled_micro_cny, 300, 'at exactly usage.total_micro_cny');
  eq(db.json(`SELECT usage FROM brain_machine_private.usage WHERE job_id = ${q(j1.id)} AND attempt = 1`), usage1, 'usage stored per (job, attempt)');
  eq(db.sql(`SELECT usage_digest FROM brain_machine_private.usage WHERE job_id = ${q(j1.id)}`), usageDigest(usage1), 'usage_digest = sha256(canonical_json(usage))');
  eq(db.sql(`SELECT digest FROM brain_machine_private.result WHERE job_id = ${q(j1.id)}`), analysisDigest(pub1.analysis, usage1), 'result.digest = sha256(canonical_json({analysis, usage}))');
  eq([spend(A).used, spend(A).reserved], [300, 3 * M], 'books: 300 used, the three other reservations outstanding');
  eq(access('publish', pub1, A), pubs[0], 'identical replay returns the original receipt');
  const other = usageOf(301, 'bv1', 2);
  eq(access('publish', publishInput(j1.id, a0, 1, other), A).code, 'BRAIN_PUBLICATION_CONFLICT', 'a changed usage changes the digest: conflict');
  eq(access('publish', { ...pub1, usage_digest: usageDigest(other) }, A).code, 'BRAIN_IMMUTABLE', 'same result digest but another usage digest: immutable');
  eq(access('publish', { ...pub1, usage: undefined, usage_digest: undefined }, A).code, 'BRAIN_IMMUTABLE', 'a replay without usage against a stored usage: immutable');
  eq(ledger(res1).settled_micro_cny, 300, 'books unchanged by the refused replays');
  fails(() => db.sql(`UPDATE brain_machine_private.usage SET usage_digest = ${q('f'.repeat(64))}`), /BRAIN_IMMUTABLE/, 'usage is append-only (update)');
  fails(() => db.sql(`DELETE FROM brain_machine_private.usage`), /BRAIN_IMMUTABLE/, 'usage is append-only (delete)');
  fails(() => db.sql(`TRUNCATE brain_machine_private.usage`), /BRAIN_IMMUTABLE/, 'usage is append-only (truncate)');
  // usage_report on the published job: the same evidence replays, another is refused
  const ur = (jobId, attempt, usage, who = A) => access('usage_report', { job_id: jobId, attempt, usage, usage_digest: usageDigest(usage) }, who);
  eq(ur(j1.id, 1, usage1), { ok: true, job_id: j1.id, attempt: 1, usage_digest: usageDigest(usage1), replayed: true }, 'usage_report replays the stored usage');
  eq(ur(j1.id, 1, other).code, 'USAGE_CONFLICT', 'usage_report with another usage: USAGE_CONFLICT');
  eq(ur(j1.id, 7, usage1).code, 'ATTEMPT_MISMATCH', 'usage_report for an attempt that was never claimed');
  eq(access('usage_report', { job_id: j1.id, usage: usage1, usage_digest: usageDigest(usage1) }, A).code, 'BRAIN_INVALID_INPUT', 'usage_report needs an attempt');
  eq(access('load', { saved_id: a0.saved }, A).artifact, pub1.analysis, 'the published analysis is served');

  // ── 5. report(error_code) keeps the reservation; usage_report settles it later ────────────────────────
  const a5 = article(A);
  limit(A, 5 * M);
  const s5 = started(A, a5);
  const res5 = jobRow(s5.job.id).spend_reservation_id;
  eq(ur(s5.job.id, 1, usageOf(10, 'bv1')).code, 'BRAIN_REPORT_CONFLICT', 'usage_report while the attempt may still be running');
  eq(access('report', { job_id: s5.job.id, attempt: 1, error_code: 'outcome_unknown' }, A).state, 'failed', 'report');
  eq(access('report', { job_id: s5.job.id, attempt: 1, error_code: 'outcome_unknown' }, A).state, 'failed', 'report replay');
  eq(ledger(res5).state, 'reserved', 'a reported failure keeps the reservation (outcome unknown)');
  eq(ur(s5.job.id, 1, usageOf(10, 'other')).code, 'USAGE_INVALID', 'evidence priced under another basis is refused');
  const u5 = usageOf(120, 'bv1');
  eq(ur(s5.job.id, 1, u5).replayed, false, 'Brain evidence settles it');
  eq([ledger(res5).state, ledger(res5).settled_micro_cny], ['settled', 120], 'settled at the reported cost');
  eq(ur(s5.job.id, 1, u5).replayed, true, 'idempotent');
  eq(ur(s5.job.id, 1, usageOf(121, 'bv1')).code, 'USAGE_CONFLICT', 'conflicting evidence');
  const zero = usageOf(0, 'bv1', 0);
  const a5b = article(A), s5b = started(A, a5b);
  access('report', { job_id: s5b.job.id, attempt: 1, error_code: 'provider_auth' }, A);
  eq(ur(s5b.job.id, 1, zero).ok, true, 'no calls were made');
  eq([ledger(jobRow(s5b.job.id).spend_reservation_id).state, ledger(jobRow(s5b.job.id).spend_reservation_id).settled_micro_cny], ['settled', 0], 'settled at zero: the reservation is returned');

  // a protocol-1 publication carries no usage: it cannot settle, so the reservation stays outstanding (never silently
  // dropped) until Brain's protocol-2 usage_report supplies the evidence
  const a5c = article(A), s5c = started(A, a5c), r5c = jobRow(s5c.job.id).spend_reservation_id;
  const plain = analysisFor(s5c.job.id, a5c);
  eq(access('publish', { job_id: s5c.job.id, analysis: plain, digest: analysisDigest(plain) }, A).ok, true, 'protocol-1 publish (no attempt, no usage)');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.usage WHERE job_id = ${q(s5c.job.id)}`), '0', 'no usage row');
  eq(ledger(r5c).state, 'reserved', 'the reservation stays outstanding');
  eq(ur(s5c.job.id, 1, usageOf(77, 'bv1')).replayed, false, 'usage_report on the published job supplies the evidence');
  eq([ledger(r5c).state, ledger(r5c).settled_micro_cny], ['settled', 77], 'and settles it');
  eq(access('publish', { job_id: s5c.job.id, analysis: plain, digest: analysisDigest(plain) }, A).ok, true, 'the original protocol-1 publication still replays after usage_report added its usage');
  eq(access('publish', { job_id: s5c.job.id, attempt: 1, analysis: plain, digest: analysisDigest(plain), usage: usageOf(78, 'bv1'), usage_digest: usageDigest(usageOf(78, 'bv1')) }, A).code, 'BRAIN_IMMUTABLE', 'but another usage cannot be attached to it');

  // ── 6. unclaimed work never reached the provider: expiry, revoke and source drift release ────────────
  const a6 = article(A), a7 = article(A), a8 = article(A);
  const q6 = enqueue(A, a6).job, q7 = enqueue(A, a7).job, q8 = enqueue(A, a8).job;
  const r6 = jobRow(q6.id).spend_reservation_id, r7 = jobRow(q7.id).spend_reservation_id, r8 = jobRow(q8.id).spend_reservation_id;
  db.sql(`UPDATE brain_machine_private.job SET expires_at = now() - interval '1 second' WHERE id = ${q(q6.id)}`);
  access('load', { saved_id: a0.saved }, A);
  eq([jobRow(q6.id).state, ledger(r6).state], ['held', 'released'], 'expiry of an unclaimed job releases its reservation');
  eq(access('revoke', { job_id: q7.id }, A).state, 'revoked', 'revoke');
  eq(ledger(r7).state, 'released', 'revoking an unclaimed job releases it');
  db.sql(`UPDATE saved_urls SET content = 'Changed original' WHERE id = ${q(a8.saved)}`);
  eq(access('job', { job_id: q8.id }, A).code, 'BRAIN_SOURCE_OR_GRANT_HELD', 'source drift holds the job');
  eq([jobRow(q8.id).state, ledger(r8).state], ['held', 'released'], 'drift on an unclaimed job releases it');
  // claimed work may have reached the provider: revoke/hold keep the reservation
  const a9 = article(A), s9 = started(A, a9), r9 = jobRow(s9.job.id).spend_reservation_id;
  eq(access('revoke', { job_id: s9.job.id }, A).state, 'revoked', 'revoke claimed');
  eq(ledger(r9).state, 'reserved', 'a claimed job keeps its reservation when revoked');
  const a10 = article(A), s10 = started(A, a10), r10 = jobRow(s10.job.id).spend_reservation_id;
  db.sql(`UPDATE saved_urls SET content = 'Changed original again' WHERE id = ${q(a10.saved)}`);
  eq(access('job', { job_id: s10.job.id }, A).code, 'BRAIN_SOURCE_OR_GRANT_HELD', 'drift on a claimed job');
  eq([jobRow(s10.job.id).state, ledger(r10).state], ['held', 'reserved'], 'held claimed job keeps the reservation');
  eq(ur(s10.job.id, 1, usageOf(5, 'bv1')).ok, true, 'a held job still accepts Brain usage evidence');
  eq(ledger(r10).state, 'settled', 'and settles');

  // source drift discovered by the first claim: the worker never got the source, so the reservation is returned
  const a10b = article(A);
  clearPending(A);
  const q10b = enqueue(A, a10b).job, r10b = jobRow(q10b.id).spend_reservation_id;
  db.sql(`UPDATE saved_urls SET content = 'Changed before the first claim' WHERE id = ${q(a10b.saved)}`);
  eq(access('claim', { request_id: randomUUID() }, A).code, 'BRAIN_SOURCE_OR_GRANT_HELD', 'the first claim finds the drift');
  eq([jobRow(q10b.id).state, ledger(r10b).state], ['held', 'released'], 'a claim that delivered nothing releases the reservation');

  // ── 7. bound_exceeded ──────────────────────────────────────────────────────────────────────────────
  limit(A, 20 * M);
  const a11 = article(A);
  clearPending(A);
  const q11 = enqueue(A, a11).job, r11 = jobRow(q11.id).spend_reservation_id;
  const reqOld = randomUUID();
  const cl11 = access('claim', { request_id: reqOld }, A);
  eq([cl11.job_id, cl11.attempt, cl11.bound_micro_cny], [q11.id, 1, M], 'attempt 1 under the original bound');
  const exceeded = (extra = {}) => ({ job_id: q11.id, attempt: 1, error_code: 'bound_exceeded', bound_micro_cny: 2 * M, bound_version: 'bv2', ...extra });
  eq(access('report', exceeded(), A).code, 'BOUND_SOURCE_MISMATCH', 'the new bound must equal Brain\'s own latest model report');
  eq(report(A, 2 * M, 'bv2').ok, true, 'Brain reports the new model and bound first');
  eq(access('report', exceeded({ bound_version: 'bv9' }), A).code, 'BOUND_SOURCE_MISMATCH', 'version must match too');
  eq(access('report', exceeded({ bound_micro_cny: 2 * M + 1 }), A).code, 'BOUND_SOURCE_MISMATCH', 'and the amount');
  eq(access('report', { job_id: q11.id, attempt: 1, error_code: 'bound_exceeded' }, A).code, 'BRAIN_INVALID_INPUT', 'bound fields are required');
  const before = db.sql(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id = ${q(A)}`);
  const raised = access('report', exceeded(), A);
  eq(raised, { ok: true, job_id: q11.id, state: 'pending', error_code: 'bound_exceeded', attempt: 2, bound_micro_cny: 2 * M, bound_version: 'bv2' }, 'raised in place; the job returns to pending as attempt 2');
  eq(db.sql(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id = ${q(A)}`), before, 'the same reservation, no second one');
  eq([ledger(r11).state, ledger(r11).reserved_micro_cny], ['reserved', 2 * M], 'reservation raised to the new bound');
  eq([jobRow(q11.id).attempt, jobRow(q11.id).bound_micro_cny, jobRow(q11.id).bound_version, jobRow(q11.id).state, jobRow(q11.id).claimed_at], [2, 2 * M, 'bv2', 'pending', null], 'job bound, version and attempt updated together');
  eq(access('report', exceeded(), A), raised, 'a repeated report replays the original result');
  eq(access('start', { job_id: q11.id, attempt: 1, execution_id: randomUUID() }, A).code, 'ATTEMPT_MISMATCH', 'the old attempt cannot act on the new one');
  eq(access('report', { job_id: q11.id, attempt: 1, error_code: 'quota' }, A).code, 'ATTEMPT_MISMATCH', 'nor can an old non-bound report');
  eq(jobRow(q11.id).state, 'pending', 'the new attempt is untouched by late old-attempt calls');
  eq(access('claim', { request_id: reqOld }, A), { ok: false, code: 'ATTEMPT_MISMATCH' }, 'the superseded claim request is stale: it does not re-lease the job');
  const reqNew = randomUUID();
  const cl11b = access('claim', { request_id: reqNew }, A);
  eq([cl11b.job_id, cl11b.attempt, cl11b.bound_micro_cny, cl11b.bound_version], [q11.id, 2, 2 * M, 'bv2'], 'a new claim leases attempt 2 under the new bound');
  eq(db.sql(`SELECT string_agg(attempt || ':' || bound_micro_cny || ':' || bound_version, ',' ORDER BY attempt) FROM brain_machine_private.claim WHERE job_id = ${q(q11.id)}`), `1:${M}:bv1,2:${2 * M}:bv2`, 'both attempts keep their own claim row and bound');
  eq(access('claim', { request_id: reqOld }, A).code, 'ATTEMPT_MISMATCH', 'and stays stale once attempt 2 is claimed (no mixture of attempt 1 and 2 metadata)');
  eq(access('claim', { request_id: reqNew }, A), cl11b, 'while the live claim replays exactly');
  eq(access('report', exceeded(), A), raised, 'a late old-attempt report still replays after the re-claim');
  eq(access('start', { job_id: q11.id, attempt: 2, execution_id: randomUUID() }, A).ok, true, 'attempt 2 starts');
  eq(access('publish', publishInput(q11.id, a11, 2, usageOf(900, 'bv1')), A).code, 'USAGE_INVALID', 'usage priced under the old basis is refused (basis = the current job bound_version)');
  const u11 = usageOf(900, 'bv2', 2);
  const p11 = publishInput(q11.id, a11, 2, u11);
  eq(access('publish', p11, A).ok, true, 'attempt 2 publishes');
  eq([ledger(r11).state, ledger(r11).settled_micro_cny], ['settled', 900], 'and settles the raised reservation');
  eq(db.sql(`SELECT string_agg(attempt::text, ',' ORDER BY attempt) FROM brain_machine_private.usage WHERE job_id = ${q(q11.id)}`), '2', 'usage row for the attempt that ran');
  eq(access('publish', p11, A).ok, true, 'replay');
  eq(access('publish', { ...p11, attempt: 1 }, A).code, 'ATTEMPT_MISMATCH', 'a replay under the old attempt is refused, not answered');
  eq(report(A, M, 'bv1').ok, true, 'back to the small bound');
  // only once: a second bound_exceeded fails the job and returns the reservation
  const a12 = article(A);
  clearPending(A);
  const q12 = enqueue(A, a12).job, r12 = jobRow(q12.id).spend_reservation_id;
  access('claim', { request_id: randomUUID() }, A);
  report(A, 2 * M, 'bv2');
  eq(access('report', { job_id: q12.id, attempt: 1, error_code: 'bound_exceeded', bound_micro_cny: 2 * M, bound_version: 'bv2' }, A).state, 'pending', 'first raise');
  access('claim', { request_id: randomUUID() }, A);
  report(A, 3 * M, 'bv3');
  eq(access('report', { job_id: q12.id, attempt: 2, error_code: 'bound_exceeded', bound_micro_cny: 3 * M, bound_version: 'bv3' }, A), { ok: true, job_id: q12.id, state: 'failed', error_code: 'bound_exceeded' }, 'second bound_exceeded fails the job');
  eq(ledger(r12).state, 'released', 'nothing ran: the reservation is released');
  eq(access('report', { job_id: q12.id, attempt: 2, error_code: 'bound_exceeded', bound_micro_cny: 3 * M, bound_version: 'bv3' }, A).state, 'failed', 'replay');
  // a bound that did not grow is not "exceeded"; a started attempt cannot be re-bounded
  report(A, M, 'bv1');
  const a13 = article(A), s13 = started(A, a13);
  eq(access('report', { job_id: s13.job.id, attempt: 1, error_code: 'bound_exceeded', bound_micro_cny: M, bound_version: 'bv1' }, A).code, 'BRAIN_REPORT_CONFLICT', 'not larger than the job bound');
  report(A, 2 * M, 'bv2');
  eq(access('report', { job_id: s13.job.id, attempt: 1, error_code: 'bound_exceeded', bound_micro_cny: 2 * M, bound_version: 'bv2' }, A).code, 'BRAIN_REPORT_CONFLICT', 'a started attempt has already spent: no re-bounding');
  report(A, M, 'bv1');
  // raise refused by the limit: the job fails with SPEND_LIMIT and the reservation is released
  const b3 = article(B);
  limit(B, M + 100);
  db.sql(`UPDATE public.user_spend_ledger SET state = 'released', settled_at = now() WHERE user_id = ${q(B)} AND state = 'reserved'`);
  clearPending(B);
  const qb = enqueue(B, b3).job, rb = jobRow(qb.id).spend_reservation_id;
  access('claim', { request_id: randomUUID() }, B);
  report(B, 2 * M, 'bv2');
  eq(access('report', { job_id: qb.id, attempt: 1, error_code: 'bound_exceeded', bound_micro_cny: 2 * M, bound_version: 'bv2' }, B), { ok: true, job_id: qb.id, state: 'failed', error_code: 'SPEND_LIMIT' }, 'a refused raise fails the job with SPEND_LIMIT');
  eq(ledger(rb).state, 'released', 'and releases the reservation');
  eq(access('report', { job_id: qb.id, attempt: 1, error_code: 'bound_exceeded', bound_micro_cny: 2 * M, bound_version: 'bv2' }, B).error_code, 'SPEND_LIMIT', 'replay returns the original result');
  eq(jobRow(qb.id).attempt, 1, 'the attempt did not advance');

  // ── 8. spend_reserve_raise directly ─────────────────────────────────────────────────────────────────
  limit(A, 50 * M);
  const rr = service(`SELECT public.spend_reserve(${q(A)}, 'brain_analysis', ${M}, gen_random_uuid(), 1)`).reservation_id;
  const raise = n => service(`SELECT public.spend_reserve_raise(${q(rr)}, ${n})`);
  eq(raise(M - 1).code, 'SPEND_RAISE_CONFLICT', 'lower than the current bound');
  eq(raise(M + 5).ok, true, 'a raise');
  eq(ledger(rr).reserved_micro_cny, M + 5, 'in place');
  eq(raise(M + 5).ok, true, 'a raise to the same bound is allowed (idempotent)');
  eq(raise(60 * M).code, 'SPEND_LIMIT', 'a raise past the limit');
  eq(ledger(rr).reserved_micro_cny, M + 5, 'a refusal changes nothing');
  eq(service(`SELECT public.spend_reserve_raise(${q(randomUUID())}, 5)`).code, 'NOT_FOUND', 'unknown reservation');
  service(`SELECT public.spend_release(${q(rr)})`);
  eq(raise(2 * M).code, 'SPEND_RAISE_CONFLICT', 'only a reserved reservation can be raised');
  fails(() => service(`SELECT public.spend_reserve_raise(${q(rr)}, -1)`), /INVALID_INPUT/, 'invalid input raises');
  fails(() => db.asUser(A, 'authenticated', `SELECT public.spend_reserve_raise(${q(rr)}, 5)`), /permission denied/, 'authenticated cannot call it');

  // ── 9. brain_machine_model: bound reporting ─────────────────────────────────────────────────────────
  const D = addUser(`d-${tag()}@synthetic.test`);
  eq(model('get', {}, D), { ok: true, model: 'deepseek-flash', reported_at: null, reported: false, bound_micro_cny: null, bound_version: null }, 'nothing reported');
  eq(model('report', { model: 'deepseek-v4-pro' }, D).ok, true, 'a model-only report (older worker) still works');
  eq(model('report', { model: 'deepseek-flash', bound_micro_cny: 700, bound_version: 'x1' }, D).ok, true, 'model and bound');
  eq(model('report', { model: 'deepseek-v4-pro' }, D).ok, true, 'a later model-only report keeps the last bound');
  eq(model('get', {}, D), { ...model('get', {}, D), model: 'deepseek-v4-pro', bound_micro_cny: 700, bound_version: 'x1' }, 'the bound survives');
  for (const badInput of [{ model: 'deepseek-flash', bound_micro_cny: 5 }, { model: 'deepseek-flash', bound_version: 'v' }, { model: 'deepseek-flash', bound_micro_cny: 0, bound_version: 'v' },
    { model: 'deepseek-flash', bound_micro_cny: 1.5, bound_version: 'v' }, { model: 'deepseek-flash', bound_micro_cny: '5', bound_version: 'v' }, { model: 'deepseek-flash', bound_micro_cny: 5, bound_version: '' },
    { model: 'deepseek-flash', bound_micro_cny: 5, bound_version: 'v', extra: 1 }, { bound_micro_cny: 5, bound_version: 'v' }, { model: 'gpt-x' }]) {
    eq(model('report', badInput, D), { ok: false, code: 'BRAIN_INVALID_INPUT' }, `refused: ${JSON.stringify(badInput)}`);
  }
  eq(model('report', { model: 'deepseek-flash', bound_micro_cny: 1, bound_version: 'v' }, randomUUID()), { ok: false, code: 'BRAIN_NOT_FOUND' }, 'unknown user');
  fails(() => db.sql(`UPDATE brain_machine_private.runtime_model SET bound_version = NULL WHERE user_id = ${q(D)}`), /runtime_model_bound_valid/, 'a bound without its version is refused by the table');

  // ── 10. principal lookups ───────────────────────────────────────────────────────────────────────────
  const hash1 = 'a'.repeat(64), hash2 = 'b'.repeat(64), hash3 = 'c'.repeat(64);
  eq(service(`SELECT public.brain_worker_principal_count()`), { ok: true, count: 0 }, 'no brain_worker principal yet');
  db.sql(`INSERT INTO public.service_principal(kind, token_hash, tenant_scope) VALUES ('owner_integration', ${q(hash3)}, ${qj({ users: [OWNER] })}),
    ('brain_worker', ${q(hash1)}, ${qj({ users: [A, B] })})`);
  eq(service(`SELECT public.brain_worker_principal_count()`), { ok: true, count: 1 }, 'other kinds do not count');
  const found = service(`SELECT public.brain_worker_principal_lookup(${q(hash1)})`);
  eq([found.ok, found.kind, found.revoked], [true, 'brain_worker', false], 'lookup by hash');
  db.sql(`UPDATE public.service_principal SET revoked_at = now() WHERE token_hash = ${q(hash1)}`);
  eq(service(`SELECT public.brain_worker_principal_lookup(${q(hash1)})`).revoked, true, 'a revoked principal is still found by the erase channel');
  eq(service(`SELECT public.resolve_service_principal(${q(hash1)})`).code, 'NOT_FOUND', 'but it no longer resolves as a credential');
  eq(service(`SELECT public.brain_worker_principal_count()`), { ok: true, count: 1 }, 'a revoked principal still closes the legacy fallback');
  eq(service(`SELECT public.brain_worker_principal_lookup(${q(hash3)})`).code, 'NOT_FOUND', 'only brain_worker principals');
  eq(service(`SELECT public.brain_worker_principal_lookup(${q(hash2)})`).code, 'NOT_FOUND', 'unknown hash');
  fails(() => service(`SELECT public.brain_worker_principal_lookup('short')`), /INVALID_INPUT/, 'malformed hash');
  eq(db.asUser(null, 'service_role', `SELECT public.principal_observe('/api/brain-machine-worker', 'POST', 'legacy_brain_worker', true, false)`), 't', 'the legacy worker provenance is observable');
  fails(() => service(`SELECT public.principal_observe('/x', 'POST', 'legacy_nonsense', true, false)`), /INVALID_INPUT/, 'unknown provenance still refused');
  for (const fn of ['public.brain_worker_principal_lookup(text)', 'public.brain_worker_principal_count()', 'public.spend_reserve_raise(uuid,bigint)']) {
    eq(db.sql(`SELECT count(*) FROM pg_proc WHERE oid = ${q(fn)}::regprocedure AND prosecdef`), '1', `${fn} is security definer`);
  }

  // ── 11. deletion hold, deletion plan, idempotent re-application ───────────────────────────────────────
  // (11a) the sweep deletes a user's usage before their jobs and leaves other users' usage alone
  const E = addUser(`e-${tag()}@synthetic.test`);
  report(E, M, 'bv1'); limit(E, 5 * M);
  const aE = article(E), sE = started(E, aE);
  eq(access('publish', publishInput(sE.job.id, aE, 1, usageOf(50, 'bv1')), E).ok, true, 'E publishes with usage');
  db.sql(`INSERT INTO brain_machine_private.usage(job_id, attempt, usage, usage_digest) VALUES (${q(sE.job.id)}, 2, '{"synthetic":true}', ${q('d'.repeat(64))})`);
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.usage WHERE job_id = ${q(sE.job.id)}`), '2', 'E has publish usage and an extra attempt row (the shape the erase channel writes)');
  const usageBefore = db.sql(`SELECT count(*) FROM brain_machine_private.usage`);
  fails(() => db.sql(`DELETE FROM brain_machine_private.usage WHERE job_id = ${q(sE.job.id)}`), /BRAIN_IMMUTABLE/, 'no deletion outside the erase sweep');
  fails(() => db.sql(`BEGIN; SELECT set_config('pa.erasure_user', ${q(E)}, true); DELETE FROM brain_machine_private.usage WHERE job_id = ${q(sE.job.id)}; COMMIT;`), /BRAIN_IMMUTABLE/, 'the GUC alone does not permit it');
  db.sql(`INSERT INTO public.user_deletion(user_id, requested_by, step) VALUES (${q(E)}, ${q(OWNER)}, 'pa_erased')`);
  fails(() => db.sql(`BEGIN; SELECT set_config('pa.erasure_user', ${q(A)}, true); DELETE FROM brain_machine_private.usage WHERE job_id = ${q(sE.job.id)}; COMMIT;`), /BRAIN_IMMUTABLE/, 'another user\'s erase session cannot delete it');
  fails(() => db.sql(`DELETE FROM brain_machine_private.job WHERE id = ${q(sE.job.id)}`), /BRAIN_IMMUTABLE|violates foreign key/, 'a job with usage cannot be deleted outside the erase sweep');
  db.sql(`BEGIN; SELECT set_config('pa.erasure_user', ${q(E)}, true); SELECT account_erase_private.sweep(${q(E)}); COMMIT;`);
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.usage WHERE job_id = ${q(sE.job.id)}`), '0', 'the erase sweep removed E\'s usage');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.job WHERE user_id = ${q(E)}`), '0', 'and then E\'s jobs');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.usage`), String(Number(usageBefore) - 2), 'nobody else\'s usage was touched');
  // (11b) deletion hold on the replaced implementations
  const F = addUser(`f-${tag()}@synthetic.test`);
  db.sql(`INSERT INTO public.user_deletion(user_id, requested_by, step) VALUES (${q(F)}, ${q(OWNER)}, 'fenced')`);
  fails(() => db.sql(accessSql('claim', { request_id: randomUUID() }, F)), /ACCOUNT_DELETION_PENDING/, 'brain_machine_access is held for an erasing user');
  fails(() => db.sql(svcSql(`SELECT public.brain_machine_model(${q(F)}, 'get', '{}')`)), /ACCOUNT_DELETION_PENDING/, 'brain_machine_model is held too');
  eq(service(`SELECT public.spend_reserve_raise(${q(rr)}, ${60 * M})`).code, 'SPEND_RAISE_CONFLICT', 'raise on a released reservation is a conflict');
  const G = addUser(`g-${tag()}@synthetic.test`);
  limit(G, 5 * M);
  const gRes = service(`SELECT public.spend_reserve(${q(G)}, 'brain_analysis', ${M}, gen_random_uuid(), 1)`).reservation_id;
  db.sql(`INSERT INTO public.user_deletion(user_id, requested_by, step) VALUES (${q(G)}, ${q(OWNER)}, 'fenced')`);
  eq(service(`SELECT public.spend_reserve_raise(${q(gRes)}, ${2 * M})`).code, 'ACCOUNT_DELETION_PENDING', 'no raise for an account being erased');
  // (11c) re-application changes nothing and keeps everything working
  const snapshot = () => db.sql(`SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (
      SELECT 'excl:' || relation::text || reason AS x FROM account_erase_private.exclusion WHERE relation = 'brain_machine_private.usage'::regclass
      UNION ALL SELECT 'wrapped:' || public_fn::text FROM account_erase_private.wrapped WHERE public_fn::text LIKE '%brain_machine_%'
      UNION ALL SELECT 'con:' || conname || pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid IN ('brain_machine_private.job'::regclass, 'brain_machine_private.claim'::regclass, 'brain_machine_private.usage'::regclass, 'brain_machine_private.runtime_model'::regclass)
      UNION ALL SELECT 'trg:' || tgname FROM pg_trigger WHERE tgrelid = 'brain_machine_private.usage'::regclass AND NOT tgisinternal) s`);
  const shape = snapshot();
  db.sql(migration); db.sql(migration);
  eq(snapshot(), shape, 'applying the migration twice more changes no structure');
  for (const fn of ['public.brain_machine_access(uuid,text,jsonb)', 'public.brain_machine_model(uuid,text,jsonb)']) {
    ok(db.sql(`SELECT account_erase_private.wrapped_pair_ok(${q(fn)}::regprocedure)`) === 't', `${fn}: wrapper pair valid after re-application`);
  }
  eq(db.sql(`SELECT count(*) FROM pg_proc WHERE proname = 'brain_machine_access'`), '2', 'one wrapper and one implementation, no stray overload');
  const aR = article(A);
  limit(A, 80 * M);
  eq(enqueue(A, aR).ok, true, 'enqueue still works after re-application');

  // ── 12. rollback restores the previous behaviour and refuses to lose multi-attempt claims ────────────
  const rb2 = await createDatabase(repoRoot);
  try {
    const rbA = randomUUID();
    rb2.sql(`INSERT INTO auth.users(id,email) VALUES (${q(rbA)}, 'rb@synthetic.test')`);
    rb2.sql(rollback);
    eq(rb2.sql(`SELECT to_regprocedure('public.spend_reserve_raise(uuid,bigint)') IS NULL AND to_regprocedure('public.brain_worker_principal_count()') IS NULL AND to_regprocedure('public.brain_worker_principal_lookup(text)') IS NULL`), 't', 'rollback drops the new functions');
    eq(rb2.sql(`SELECT count(*) FROM pg_constraint WHERE conrelid = 'brain_machine_private.claim'::regclass AND contype = 'u' AND conname = 'claim_job_id_key'`), '1', 'claim is unique per job again');
    eq(rb2.sql(`SELECT count(*) FROM account_erase_private.exclusion WHERE relation = 'brain_machine_private.usage'::regclass`), '1', 'the usage table (evidence) stays, so its deletion handling stays');
    ok(!rb2.sql(`SELECT prosrc FROM pg_proc WHERE oid = 'account_erase_inner.brain_machine_access(uuid,text,jsonb)'::regprocedure`).includes('spend_reserve'), 'the previous implementation is back behind the wrapper');
    ok(rb2.sql(`SELECT account_erase_private.wrapped_pair_ok('public.brain_machine_access(uuid,text,jsonb)'::regprocedure)`) === 't', 'wrapper pair valid after rollback');
    rb2.sql(migration);
    eq(rb2.sql(`SELECT to_regprocedure('public.spend_reserve_raise(uuid,bigint)') IS NOT NULL`), 't', 're-applying after rollback restores the feature');
    // a database that already has a second attempt cannot go back to unique(job_id)
    const fixtureJob = randomUUID();
    rb2.sql(`INSERT INTO brain_machine_private.job(id,user_id,saved_id,pins,model,expires_at) VALUES (${q(fixtureJob)}, ${q(rbA)}, gen_random_uuid(), '{}', 'deepseek-flash', now() + interval '1 day');
      INSERT INTO brain_machine_private.claim(user_id,request_id,job_id,attempt) VALUES (${q(rbA)}, gen_random_uuid(), ${q(fixtureJob)}, 1), (${q(rbA)}, gen_random_uuid(), ${q(fixtureJob)}, 2)`);
    fails(() => rb2.sql(rollback), /BRAIN_MACHINE_TENANCY_ROLLBACK_BLOCKED/, 'rollback refuses while multi-attempt claims exist');
  } finally { rb2.drop(); }

  console.log(`brain machine tenancy gates: ${passed} assertions passed`);
} finally {
  db.drop();
}
