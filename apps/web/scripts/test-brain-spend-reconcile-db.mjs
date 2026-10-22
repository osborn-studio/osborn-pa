#!/usr/bin/env node
// brain_spend_reconcile PostgreSQL gates (docs/superpowers/specs/2026-10-22-brain-spend-reconcile-design.md §3.2) for
// supabase/migrations/20261022160000_brain_spend_reconcile.sql:
//   node apps/web/scripts/test-brain-spend-reconcile-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (trust-boundary harness);
// no application credentials, no network beyond the loopback interface. All articles are synthetic.
// Covers: service-only grants and the deletion-hold wrapper, R1 evidence settles, R2 never-started releases (held
// after a claim, failed before start), R3 unknown is kept and idempotent until Brain's usage_report arrives, the
// cross-attempt rule (an execution of attempt 1 keeps attempt 2 unknown), R4 protocol-1 publish awaits evidence,
// R5 live jobs untouched, R6 tenant isolation + mismatch, R7 busy rows skipped, orphans counted, R8 hold refusal,
// counts-only shape, idempotent re-application and rollback.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createDatabase, q, qj, errorText, PG_HOST, PG_PORT } from './trust-boundary/lib/pg.mjs';
import { DIMENSIONS, analysisDigest, usageDigest } from '../app/api/lib/brain-cloud/contract.js';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const migration = readFileSync(new URL('../../../supabase/migrations/20261022160000_brain_spend_reconcile.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../../supabase/rollbacks/20261022160000_brain_spend_reconcile.sql', import.meta.url), 'utf8');
let passed = 0;
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const M = 1_000_000;

const db = await createDatabase(repoRoot);
const psqlEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))), PGCLIENTENCODING: 'UTF8', PGPASSFILE: `/tmp/${db.name}.no-pgpass` };
const psqlArgs = ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', PG_HOST, '-p', PG_PORT, ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', db.name];
const detachedSql = statement => promisify(execFile)('psql', [...psqlArgs, '-c', statement], { encoding: 'utf8', env: psqlEnv });
const svcSql = statement => db.as(null, 'service_role', statement);
const service = statement => db.asUserJson(null, 'service_role', statement);
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};
const access = (action, input, who) => db.json(svcSql(`SELECT public.brain_machine_access(${q(who)}, ${q(action)}, ${qj(input)})`));
const model = (action, input, who) => service(`SELECT public.brain_machine_model(${q(who)}, ${q(action)}, ${qj(input)})`);
const reconcile = who => service(`SELECT public.brain_spend_reconcile(${q(who)})`);
const ledger = id => db.json(`SELECT to_jsonb(g) FROM public.user_spend_ledger g WHERE reservation_id = ${q(id)}`);
const jobRow = id => db.json(`SELECT to_jsonb(j) FROM brain_machine_private.job j WHERE id = ${q(id)}`);
const reservationOf = jobId => jobRow(jobId).spend_reservation_id;
const addUser = email => { const id = randomUUID(); db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(id)}, ${q(email)})`); return id; };
const tag = () => randomUUID().slice(0, 8);
const limit = (who, micro) => db.sql(`INSERT INTO public.user_spend_limit(user_id, meter, "window", limit_micro_cny) VALUES (${q(who)}, 'brain_analysis', 'total', ${micro}) ON CONFLICT (user_id, meter) DO UPDATE SET limit_micro_cny = EXCLUDED.limit_micro_cny`);
const report = (who, boundMicro, version, m = 'deepseek-flash') => model('report', { model: m, bound_micro_cny: boundMicro, bound_version: version }, who);
const ZERO = { candidates: 0, settled: 0, settled_micro_cny: 0, released: 0, released_micro_cny: 0, unknown: 0, unknown_oldest_hours: null, awaiting_evidence: 0, live: 0, busy: 0, orphan: 0, mismatch: 0, failed: 0 };
const counts = r => { const { ok: okFlag, checked_at, ...rest } = r; assert.equal(okFlag, true); assert.ok(Date.parse(checked_at) > 0); return rest; };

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
const enqueue = (who, a) => access('enqueue', { authorization_id: randomUUID(), saved_id: a.saved, pins: a.pins, model: 'deepseek-flash', authorize_external_processing: true }, who);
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
const usageReport = (who, jobId, attempt, usage) => access('usage_report', { job_id: jobId, attempt, usage, usage_digest: usageDigest(usage) }, who);
/** Revoke every unclaimed job of the user so the next claim leases the job under test. */
const clearPending = who => { for (const id of db.sql(`SELECT id FROM brain_machine_private.job WHERE user_id = ${q(who)} AND state = 'pending'`).split('\n').filter(Boolean)) access('revoke', { job_id: id }, who); };
/** enqueue → claim (attempt 1); optionally start. */
function claimed(who, a, { start = false } = {}) {
  clearPending(who);
  const queued = enqueue(who, a);
  eq(queued.ok, true, 'enqueue ok');
  const claim = access('claim', { request_id: randomUUID() }, who);
  eq(claim.job_id, queued.job.id, 'the claim is the queued job');
  if (start) eq(access('start', { job_id: claim.job_id, attempt: claim.attempt, execution_id: randomUUID() }, who).ok, true, 'start ok');
  return { job: queued.job, claim };
}

try {
  const A = addUser(`a-${tag()}@synthetic.test`), B = addUser(`b-${tag()}@synthetic.test`);
  for (const who of [A, B]) { limit(who, 50 * M); eq(report(who, M, 'bv1').ok, true, 'model bound reported'); }

  // ── 0. Grants and the deletion-hold wrapper ─────────────────────────────────────────────────────────
  eq(db.sql(`SELECT account_erase_private.wrapped_pair_ok('public.brain_spend_reconcile(uuid)'::regprocedure)`), 't', 'wrapped pair installed');
  fails(() => db.asUser(A, 'authenticated', `SELECT public.brain_spend_reconcile(${q(A)})`), /permission denied/, 'authenticated cannot reconcile');
  fails(() => db.asUser(null, 'anon', `SELECT public.brain_spend_reconcile(${q(A)})`), /permission denied/, 'anon cannot reconcile');
  fails(() => db.asUser(null, 'service_role', `SELECT account_erase_inner.brain_spend_reconcile(${q(A)})`), /permission denied/, 'the inner implementation is not callable by service_role');
  fails(() => db.asUser(null, 'service_role', `SELECT public.brain_spend_reconcile(NULL)`), /INVALID_INPUT/, 'null user refused');
  fails(() => db.asUser(A, 'authenticated', `SELECT public.brain_spend_reconcile_users()`), /permission denied/, 'authenticated cannot list users');
  fails(() => db.asUser(null, 'anon', `SELECT public.brain_spend_reconcile_users()`), /permission denied/, 'anon cannot list users');
  eq(counts(reconcile(A)), ZERO, 'nothing to reconcile yet');
  eq(counts(reconcile(randomUUID())), ZERO, 'an unknown user (no limit row) is all zeros, not an error');
  const users = () => service(`SELECT to_jsonb(public.brain_spend_reconcile_users())`);
  eq(users().filter(u => [A, B].includes(u)), [], 'nobody has an outstanding reservation yet');

  // ── R3. started, then report(error_code): unknown, kept, idempotent, resolved by Brain evidence ──────
  const s3 = claimed(A, article(A), { start: true }), r3 = reservationOf(s3.job.id);
  eq(access('report', { job_id: s3.job.id, attempt: 1, error_code: 'outcome_unknown' }, A).state, 'failed', 'report');
  eq(ledger(r3).state, 'reserved', 'the reported failure keeps the reservation');
  let c = counts(reconcile(A));
  eq(c, { ...ZERO, candidates: 1, unknown: 1, unknown_oldest_hours: 0 }, 'an executed job without evidence is unknown');
  eq(ledger(r3).state, 'reserved', 'and stays reserved');
  eq(counts(reconcile(A)), c, 'idempotent');
  db.sql(`UPDATE public.user_spend_ledger SET created_at = created_at - interval '30 hours' WHERE reservation_id = ${q(r3)}`);
  eq(counts(reconcile(A)).unknown_oldest_hours, 30, 'the oldest unknown reservation reports its age in whole hours');
  eq(usageReport(A, s3.job.id, 1, usageOf(120, 'bv1')).ok, true, 'Brain evidence arrives');
  eq([ledger(r3).state, ledger(r3).settled_micro_cny], ['settled', 120], 'usage_report settled it (20261022130000), not the reconciler');
  eq(counts(reconcile(A)), ZERO, 'nothing left');

  // ── R1. a usage row for the current attempt with a reservation still reserved: settle at its total ──
  const s1 = claimed(A, article(A), { start: true }), r1 = reservationOf(s1.job.id);
  eq(access('report', { job_id: s1.job.id, attempt: 1, error_code: 'validation' }, A).state, 'failed', 'report');
  const u1 = usageOf(333, 'bv1', 2);
  db.sql(`INSERT INTO brain_machine_private.usage(job_id, attempt, usage, usage_digest) VALUES (${q(s1.job.id)}, 1, ${qj(u1)}, ${q(usageDigest(u1))})`);
  eq(ledger(r1).state, 'reserved', 'fixture: evidence present, books not settled');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, settled: 1, settled_micro_cny: 333 }, 'R1 settles at the evidence total');
  eq([ledger(r1).state, ledger(r1).settled_micro_cny], ['settled', 333], 'ledger settled');
  eq(counts(reconcile(A)), ZERO, 'idempotent');

  // ── R2. claimed, never started: drift → held keeps the reservation today; the reconciler releases it ──
  const a2 = article(A), s2 = claimed(A, a2), r2 = reservationOf(s2.job.id);
  db.sql(`UPDATE saved_urls SET content = 'Changed after the claim' WHERE id = ${q(a2.saved)}`);
  eq(access('job', { job_id: s2.job.id }, A).code, 'BRAIN_SOURCE_OR_GRANT_HELD', 'drift on a claimed job');
  eq([jobRow(s2.job.id).state, ledger(r2).state], ['held', 'reserved'], 'held claimed job keeps the reservation (20261022130000)');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.execution WHERE job_id = ${q(s2.job.id)}`), '0', 'never started');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, released: 1, released_micro_cny: M }, 'R2 releases a never-started held job');
  eq(ledger(r2).state, 'released', 'ledger released');
  // claimed, failed before start (the worker refused the source before any provider call)
  const s2b = claimed(A, article(A)), r2b = reservationOf(s2b.job.id);
  eq(access('report', { job_id: s2b.job.id, attempt: 1, error_code: 'invalid_source' }, A).state, 'failed', 'failed before start');
  eq(ledger(r2b).state, 'reserved', 'kept by report()');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, released: 1, released_micro_cny: M }, 'R2 releases a never-started failed job');
  eq(ledger(r2b).state, 'released', 'ledger released');
  // claimed, revoked before start
  const s2c = claimed(A, article(A)), r2c = reservationOf(s2c.job.id);
  eq(access('revoke', { job_id: s2c.job.id }, A).state, 'revoked', 'revoked while claimed');
  eq(ledger(r2c).state, 'reserved', 'kept by revoke on a claimed job');
  eq(counts(reconcile(A)).released, 1, 'R2 releases a never-started revoked job');
  eq(ledger(r2c).state, 'released', 'ledger released');

  // ── Attempts: a raise is only possible before any execution (20261022130000:423); the raised attempt that then
  //    fails before start never ran → R2 releases the same, raised reservation. A job whose execution row exists
  //    (here: planted directly, the APIs forbid raising after start) stays unknown whatever its later attempts did.
  limit(A, 50 * M);
  const a4 = article(A), s4 = claimed(A, a4, { start: true }), r4 = reservationOf(s4.job.id);
  const a4b = article(A), s4b = claimed(A, a4b), r4b = reservationOf(s4b.job.id);   // both leased under the M / bv1 bound
  const a4e = article(A), s4e = claimed(A, a4e), r4e = reservationOf(s4e.job.id);   // likewise (used below, after s4b)
  eq(report(A, 2 * M, 'bv2').ok, true, 'Brain reports the new bound first');
  const exceeded = (jobId, attempt = 1) => ({ job_id: jobId, attempt, error_code: 'bound_exceeded', bound_micro_cny: 2 * M, bound_version: 'bv2' });
  eq(access('report', exceeded(s4.job.id), A).code, 'BRAIN_REPORT_CONFLICT', 'a started attempt cannot raise its bound');
  eq(access('report', { job_id: s4.job.id, attempt: 1, error_code: 'outcome_unknown' }, A).state, 'failed', 'so it fails as unknown');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 3, unknown: 1, unknown_oldest_hours: 0, live: 2 }, 'kept (the other two jobs are still claimed: live)');
  eq(usageReport(A, s4.job.id, 1, usageOf(0, 'bv1', 0)).ok, true, 'until Brain reports (zero calls here, priced under the attempt\'s own basis)');
  eq(ledger(r4).state, 'settled', 'settled by usage_report');
  const raised = access('report', exceeded(s4b.job.id), A);
  eq([raised.state, raised.attempt], ['pending', 2], 'an unstarted attempt raises in place to attempt 2');
  eq([ledger(r4b).state, ledger(r4b).reserved_micro_cny], ['reserved', 2 * M], 'same reservation, raised');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, live: 2 }, 'pending again: live (plus the still-claimed s4e)');
  eq(access('claim', { request_id: randomUUID() }, A).attempt, 2, 'attempt 2 claimed');
  eq(access('report', { job_id: s4b.job.id, attempt: 2, error_code: 'quota' }, A).state, 'failed', 'attempt 2 fails before its own start');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, live: 1, released: 1, released_micro_cny: 2 * M }, 'never started on any attempt: the raised reservation is released');
  eq(ledger(r4b).state, 'released', 'ledger released');
  // evidence for the wrong attempt never settles (audit r2 P3-2): attempt 1 raised before start, attempt 2 started and
  // failed; a zero-call usage_report for attempt 1 only records a usage row (20261022130000: non-current attempt)
  eq(access('report', exceeded(s4e.job.id), A).attempt, 2, 'raised to attempt 2 before any start');
  const cl4e = access('claim', { request_id: randomUUID() }, A);
  eq(cl4e.attempt, 2, 'attempt 2 claimed');
  eq(access('start', { job_id: s4e.job.id, attempt: 2, execution_id: randomUUID() }, A).ok, true, 'attempt 2 starts');
  eq(access('report', { job_id: s4e.job.id, attempt: 2, error_code: 'quota' }, A).state, 'failed', 'attempt 2 fails after start');
  eq(usageReport(A, s4e.job.id, 1, usageOf(0, 'bv1', 0)), { ok: true, job_id: s4e.job.id, attempt: 1, usage_digest: usageDigest(usageOf(0, 'bv1', 0)), replayed: false }, 'attempt-1 evidence is recorded');
  eq(ledger(r4e).state, 'reserved', 'but does not settle the current attempt');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, unknown: 1, unknown_oldest_hours: 0 }, 'the reconciler ignores the other attempt\'s evidence: unknown, kept');
  eq(ledger(r4e).state, 'reserved', 'reservation preserved');
  eq(usageReport(A, s4e.job.id, 2, usageOf(9, 'bv2')).ok, true, 'attempt-2 evidence arrives');
  eq([ledger(r4e).state, ledger(r4e).settled_micro_cny], ['settled', 9], 'settled at attempt 2\'s cost');
  // corruption fixture: an execution row planted for a never-started failed job must keep it unknown
  const s4c = claimed(A, article(A)), r4c = reservationOf(s4c.job.id);
  access('report', { job_id: s4c.job.id, attempt: 1, error_code: 'quota' }, A);
  db.sql(`INSERT INTO brain_machine_private.execution(job_id, execution_id) VALUES (${q(s4c.job.id)}, ${q(randomUUID())})`);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, unknown: 1, unknown_oldest_hours: 0 }, 'any execution row means unknown, never release');
  eq(ledger(r4c).state, 'reserved', 'kept');
  eq(usageReport(A, s4c.job.id, 1, usageOf(0, 'bv2', 0)).ok, true, 'cleared by evidence');
  eq(report(A, M, 'bv1').ok, true, 'back to the original bound for the rest of the run');

  // ── A limit row is not a precondition: reservations outlive it ──────────────────────────────────────
  const s4d = claimed(A, article(A)), r4d = reservationOf(s4d.job.id);
  access('report', { job_id: s4d.job.id, attempt: 1, error_code: 'invalid_source' }, A);
  db.sql(`DELETE FROM public.user_spend_limit WHERE user_id = ${q(A)} AND meter = 'brain_analysis'`);
  eq(users().includes(A), true, 'listed for reconciliation without a limit row');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, released: 1, released_micro_cny: M }, 'reconciled without a limit row');
  eq(ledger(r4d).state, 'released', 'released');
  limit(A, 50 * M);

  // ── R4. protocol-1 publish carries no usage: awaiting evidence, untouched ───────────────────────────
  const a5 = article(A), s5 = claimed(A, a5, { start: true }), r5 = reservationOf(s5.job.id);
  const plain = analysisFor(s5.job.id, a5);
  eq(access('publish', { job_id: s5.job.id, analysis: plain, digest: analysisDigest(plain) }, A).ok, true, 'protocol-1 publish');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, awaiting_evidence: 1 }, 'R4 counted, kept');
  eq(ledger(r5).state, 'reserved', 'still reserved');
  eq(usageReport(A, s5.job.id, 1, usageOf(77, 'bv1')).ok, true, 'evidence for the published job');
  eq(counts(reconcile(A)), ZERO, 'settled by usage_report, nothing left');

  // ── R5. live jobs are untouched ───────────────────────────────────────────────────────────────────
  clearPending(A);
  const pending = enqueue(A, article(A)).job, rp = reservationOf(pending.id);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, live: 1 }, 'pending job is live');
  const s6 = claimed(A, article(A)), r6 = reservationOf(s6.job.id);   // clearPending revoked `pending` → released
  eq(ledger(rp).state, 'released', 'fixture: the earlier pending job was revoked unclaimed → released');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, live: 1 }, 'claimed job is live');
  eq(ledger(r6).state, 'reserved', 'untouched');

  // ── R6. tenant isolation and mismatch ──────────────────────────────────────────────────────────────
  eq(counts(reconcile(B)), ZERO, 'B sees none of A\'s reservations');
  const pb = enqueue(B, article(B)).job, rb = reservationOf(pb.id);
  eq(counts(reconcile(B)), { ...ZERO, candidates: 1, live: 1 }, 'B\'s own pending job');
  // A's never-started failed job pointed at B's reservation: a mismatch, nobody's books move
  const s7 = claimed(A, article(A)), r7 = reservationOf(s7.job.id);
  access('report', { job_id: s7.job.id, attempt: 1, error_code: 'invalid_source' }, A);
  db.sql(`UPDATE brain_machine_private.job SET spend_reservation_id = ${q(rb)} WHERE id = ${q(s7.job.id)}`);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, live: 1, mismatch: 1, orphan: 1 }, 'A: own live job, a mismatch, and its own now-unreferenced reservation as an orphan');
  eq([ledger(rb).state, ledger(r7).state], ['reserved', 'reserved'], 'neither reservation moved');
  eq(counts(reconcile(B)), { ...ZERO, candidates: 1, live: 1 }, 'B unchanged');
  db.sql(`UPDATE brain_machine_private.job SET spend_reservation_id = ${q(r7)} WHERE id = ${q(s7.job.id)}`);
  eq(counts(reconcile(A)).released, 1, 'restored pointer: R2 releases it');

  // ── Orphan: a reserved row no job references is counted, never touched ─────────────────────────────
  const orphan = db.sql(`INSERT INTO public.user_spend_ledger(user_id, meter, request_id, attempt_no, reserved_micro_cny, state, window_start) VALUES (${q(A)}, 'brain_analysis', ${q(randomUUID())}, 1, 5, 'reserved', '1970-01-01') RETURNING reservation_id`);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, live: 1, orphan: 1 }, 'orphan counted');
  eq(ledger(orphan).state, 'reserved', 'orphan untouched');
  service(`SELECT public.spend_release(${q(orphan)})`);

  // ── R7. a job row held by another transaction is skipped as busy and picked up next time ───────────
  const s8 = claimed(A, article(A)), r8 = reservationOf(s8.job.id);
  access('report', { job_id: s8.job.id, attempt: 1, error_code: 'invalid_source' }, A);
  const holder = detachedSql(`BEGIN; SELECT id FROM brain_machine_private.job WHERE id = ${q(s8.job.id)} FOR UPDATE; SELECT pg_sleep(3); COMMIT;`);
  await new Promise(resolve => setTimeout(resolve, 800));
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, live: 1, busy: 1 }, 'the locked job is busy');
  eq(ledger(r8).state, 'reserved', 'untouched while busy');
  await holder;
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, live: 1, released: 1, released_micro_cny: M }, 'released on the next run');
  eq(users().filter(u => [A, B].includes(u)), [A, B].sort(), 'both users have outstanding reservations (their live jobs)');

  // ── Races (audit r1 P2-4): reconcile against a concurrent usage_report, both orders; one ledger transition ──
  const svcTx = statement => detachedSql(db.as(null, 'service_role', `BEGIN; ${statement}; SELECT pg_sleep(2); COMMIT;`));
  const timed = async promise => { const t0 = Date.now(); await promise; return Date.now() - t0; };
  // (a) worker's usage_report in flight (job row locked, ledger settled, uncommitted) → reconcile sees busy
  const s9 = claimed(A, article(A), { start: true }), r9 = reservationOf(s9.job.id);
  access('report', { job_id: s9.job.id, attempt: 1, error_code: 'outcome_unknown' }, A);
  const u9 = usageOf(40, 'bv1');
  const inflight = svcTx(`SELECT public.brain_machine_access(${q(A)}, 'usage_report', ${qj({ job_id: s9.job.id, attempt: 1, usage: u9, usage_digest: usageDigest(u9) })})`);
  await new Promise(resolve => setTimeout(resolve, 800));
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, live: 1, busy: 1 }, 'the job under usage_report is busy, not unknown');
  await inflight;
  eq([ledger(r9).state, ledger(r9).settled_micro_cny], ['settled', 40], 'usage_report settled it once');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, live: 1 }, 'nothing for the reconciler');
  // (b) reconcile in flight (unknown kept, job row locked) → usage_report waits, then settles; no deadlock
  const s9b = claimed(A, article(A), { start: true }), r9b = reservationOf(s9b.job.id);
  access('report', { job_id: s9b.job.id, attempt: 1, error_code: 'outcome_unknown' }, A);
  const reconciling = svcTx(`SELECT public.brain_spend_reconcile(${q(A)})`);
  await new Promise(resolve => setTimeout(resolve, 800));
  const u9b = usageOf(41, 'bv1');
  const waited = await timed(detachedSql(db.as(null, 'service_role', `SELECT public.brain_machine_access(${q(A)}, 'usage_report', ${qj({ job_id: s9b.job.id, attempt: 1, usage: u9b, usage_digest: usageDigest(u9b) })})`)));
  await reconciling;
  ok(waited >= 1000, `usage_report waited for the reconciler's lock (${waited} ms), no deadlock`);
  eq([ledger(r9b).state, ledger(r9b).settled_micro_cny], ['settled', 41], 'then settled exactly once at the reported cost');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, live: 1 }, 'unknown was preserved for the evidence');
  // (c) reconcile in flight releasing a never-started job → a late usage_report with calls is a conflict, books unchanged
  const s9c = claimed(A, article(A)), r9c = reservationOf(s9c.job.id);
  access('report', { job_id: s9c.job.id, attempt: 1, error_code: 'invalid_source' }, A);
  const releasing = svcTx(`SELECT public.brain_spend_reconcile(${q(A)})`);
  await new Promise(resolve => setTimeout(resolve, 800));
  const u9c = usageOf(5, 'bv1');
  const late = JSON.parse((await detachedSql(db.as(null, 'service_role', `SELECT public.brain_machine_access(${q(A)}, 'usage_report', ${qj({ job_id: s9c.job.id, attempt: 1, usage: u9c, usage_digest: usageDigest(u9c) })})`))).stdout.trim());
  await releasing;
  eq(late.code, 'USAGE_CONFLICT', 'evidence for a job that never started cannot settle a released reservation (protocol violation surfaced, not hidden)');
  eq(ledger(r9c).state, 'released', 'released stays released');
  eq(db.sql(`SELECT count(*) FROM brain_machine_private.usage WHERE job_id = ${q(s9c.job.id)}`), '0', 'and no usage row was recorded for it');

  // ── R8. deletion: the hold refuses a user with a user_deletion row at any step; the erase channel's own fallback
  //    scan (brain_erase_receipt, 20261022150000:491-499, covered by test-brain-erase-channel-db.mjs) clears the books.
  //    The reconciler's shared advisory lock is held only for the call: an erase's exclusive lock waits for it.
  const s10 = claimed(A, article(A), { start: true });
  access('report', { job_id: s10.job.id, attempt: 1, error_code: 'outcome_unknown' }, A);
  const holding = svcTx(`SELECT public.brain_spend_reconcile(${q(A)})`);
  await new Promise(resolve => setTimeout(resolve, 800));
  const erasing = await timed(detachedSql(`BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('account-erase:' || ${q(A)}, 0)); INSERT INTO public.user_deletion(user_id, requested_by, step, brain_state) VALUES (${q(A)}, ${q(B)}, 'fenced', 'never_enrolled'); COMMIT;`));
  await holding;
  ok(erasing >= 1000, `the erase's exclusive lock waited for the reconciler (${erasing} ms)`);
  fails(() => db.asUser(null, 'service_role', `SELECT public.brain_spend_reconcile(${q(A)})`), /ACCOUNT_DELETION_PENDING/, 'deletion hold refuses the service call');
  db.sql(`UPDATE public.user_deletion SET step = 'drained' WHERE user_id = ${q(A)}`);
  fails(() => db.asUser(null, 'service_role', `SELECT public.brain_spend_reconcile(${q(A)})`), /ACCOUNT_DELETION_PENDING/, 'still refused at a later step (the fence lasts as long as the record)');
  eq(users().includes(A), true, 'the list still names the user; the route counts the refusal as deleting');
  eq(counts(reconcile(B)).candidates, 1, 'B is unaffected');
  db.sql(`DELETE FROM public.user_deletion WHERE user_id = ${q(A)}`);
  eq(counts(reconcile(A)).live, 1, 'reconcile answers again once the deletion record is gone');

  // ── R9. shape: counts and amounts only ─────────────────────────────────────────────────────────────
  const r = reconcile(A);
  eq(Object.keys(r).sort().join(','), 'awaiting_evidence,busy,candidates,checked_at,failed,live,mismatch,ok,orphan,released,released_micro_cny,settled,settled_micro_cny,unknown,unknown_oldest_hours', 'exact keys');
  ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(JSON.stringify(r)), 'no uuid in the result');

  // ── Idempotent re-apply, rollback, re-apply ────────────────────────────────────────────────────────
  const before = db.sql(`SELECT count(*) FROM account_erase_private.wrapped`);
  db.sql(migration);
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped`), before, 'idempotent re-apply');
  eq(counts(reconcile(A)).live, 1, 'still answers after re-apply');
  db.sql(rollback);
  eq(db.sql(`SELECT to_regprocedure('public.brain_spend_reconcile(uuid)') IS NULL AND to_regprocedure('account_erase_inner.brain_spend_reconcile(uuid)') IS NULL AND to_regprocedure('public.brain_spend_reconcile_users()') IS NULL`), 't', 'rollback removes both halves and the user list');
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped w WHERE w.public_fn::text LIKE '%brain_spend_reconcile%'`), '0', 'wrapper record gone');
  db.sql(migration);
  eq(db.sql(`SELECT account_erase_private.wrapped_pair_ok('public.brain_spend_reconcile(uuid)'::regprocedure)`), 't', 'migration applies again after rollback');
  eq(counts(reconcile(A)).live, 1, 'and answers');

  console.log(`PASS: brain_spend_reconcile ${passed} checks — grants, deletion-hold wrapper, user list, R1 evidence settles, R2 never-started releases, R3 unknown kept, attempts, no limit row, R4 awaiting evidence, R5 live, R6 isolation/mismatch, R7 busy, orphan, races, R8 hold, shape, idempotent apply and rollback`);
} finally {
  db.drop();
}
