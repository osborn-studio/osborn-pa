#!/usr/bin/env node
// Second-user Phase 3, P3-d: Brain erase channel + PA deletion state machine, PostgreSQL gates
// (docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md §5, §3.4, §4 "删除归属").
//   node apps/web/scripts/test-brain-erase-channel-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (trust-boundary
// harness; a throwaway pa_trust_boundary_<id> database that is dropped at the end). No credentials, no network.
// Covers: shape and grants, registry completeness, enrollment trigger, every state-machine edge and the
// invalid ones, erased is final, receipt principal/op/user binding and cross-tenant substitution, exact-tuple
// replay (revoked principal included), aborted_jobs processing and spend finalization (claim history, published
// preserved, usage digest conflicts, held/revoked/replaced attempts, fallback scan, aggregate audit event),
// usage deletion ownership, the full begin→…→completed chain, concurrency, rollback + re-apply.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createDatabase, q, qj, errorText, PG_HOST, PG_PORT } from './trust-boundary/lib/pg.mjs';
import { FUNCTION_INVENTORY_SQL, checkRegistry } from './trust-boundary/lib/enumerate.mjs';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const migration = readFileSync(new URL('../../../supabase/migrations/20261022150000_brain_erase_channel.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../../supabase/rollbacks/20261022150000_brain_erase_channel.sql', import.meta.url), 'utf8');
const registry = JSON.parse(readFileSync(new URL('./trust-boundary/rpc-registry.json', import.meta.url), 'utf8'));
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const HEX = c => c.repeat(64);
let passed = 0;
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };

const db = await createDatabase(repoRoot);
const service = statement => db.asUserJson(null, 'service_role', statement);
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};
const count = sql => Number(db.sql(sql));
const step = (id, name) => service(`SELECT public.account_erase_step(${q(id)}, ${q(name)})`);
const begin = id => service(`SELECT public.account_erase_begin(${q(id)}, ${q(OWNER)})`);
const status = id => service(`SELECT public.account_erase_status(${q(id)})`);
const pending = principal => service(`SELECT public.brain_erase_pending(${q(principal)})`);
const canon = v => Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v);
// The HTTP layer precomputes usage_digest = sha256(canonical_json(usage)); SQL compares, never canonicalizes.
const withDigest = items => items.map(i => (i.usage ? { ...i, usage_digest: sha256(canon(i.usage)) } : i));
let seqCounter = 100;
const receipt = (principal, op, user, aborted = [], { seq, lh = HEX('a'), rc = 'rcpt-' + randomUUID() } = {}) =>
  service(`SELECT public.brain_erase_receipt(${q(principal)}, ${q(op)}, ${q(user)}, ${seq ?? ++seqCounter}, ${q(lh)}, ${q(rc)}, ${qj(withDigest(aborted))})`);
const tupleOf = (seq, lh, rc, aborted) => ({ seq, lh, rc, aborted });
const receiptT = (principal, op, user, t) => service(`SELECT public.brain_erase_receipt(${q(principal)}, ${q(op)}, ${q(user)}, ${t.seq}, ${q(t.lh)}, ${q(t.rc)}, ${qj(withDigest(t.aborted))})`);

function newUser(tag) {
  const id = randomUUID();
  db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(id)},${q(`${tag}-${id.slice(0, 8)}@synthetic.test`)});
    INSERT INTO public.knowledge_capture_account(user_id,capture_epoch) VALUES (${q(id)},1) ON CONFLICT DO NOTHING;`);
  return id;
}
const registerWorker = (users, label = 'worker') => {
  const r = service(`SELECT public.admin_register_service_principal('brain_worker', ${q(sha256(randomUUID()))}, ${qj({ users })}, ${q(label)}, ${q(OWNER)})`);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
};
const setScope = (principal, users) => db.sql(`UPDATE public.service_principal SET tenant_scope = ${qj({ users })} WHERE id = ${q(principal)}`);
const limit = (u, micro = 50_000_000) => service(`SELECT public.admin_set_spend_limit(${q(u)}, 'brain_analysis', 'total', ${micro}, ${q(OWNER)})`);

/** A job with N claim rows (attempt 1..N), a reservation, and the given state. */
function mkJob(user, { state = 'pending', attempt = 1, claims = 1, bound = 4_000_000, reserve = true, errorCode = null } = {}) {
  const job = randomUUID(), saved = randomUUID();
  db.sql(`INSERT INTO public.saved_urls(id,user_id,url,title,content) VALUES (${q(saved)},${q(user)},${q('https://synthetic.test/' + job)},'t','body');
    INSERT INTO brain_machine_private.job(id,user_id,saved_id,pins,model,authorized_at,expires_at,state,attempt,error_code)
      VALUES (${q(job)},${q(user)},${q(saved)},${qj({ saved_id: saved, job })},'deepseek-flash',now(),now()+interval '1 day',${q(state)},${attempt},${errorCode ? q(errorCode) : 'NULL'});`);
  for (let a = 1; a <= claims; a += 1) {
    db.sql(hasClaimAttempt()
      ? `INSERT INTO brain_machine_private.claim(user_id,request_id,job_id,attempt) VALUES (${q(user)},${q(randomUUID())},${q(job)},${a})`
      : `INSERT INTO brain_machine_private.claim(user_id,request_id,job_id) VALUES (${q(user)},${q(randomUUID())},${q(job)})`);
  }
  let reservation = null;
  if (reserve) {
    const r = service(`SELECT public.spend_reserve(${q(user)}, 'brain_analysis', ${bound}, ${q(job)}, 1)`);
    assert.equal(r.ok, true, JSON.stringify(r));
    reservation = r.reservation_id;
    db.sql(`UPDATE brain_machine_private.job SET spend_reservation_id = ${q(reservation)} WHERE id = ${q(job)}`);
  }
  return { job, saved, reservation, user };
}
const claimShape = { attempt: false };
const hasClaimAttempt = () => claimShape.attempt;
const usageOf = (total, basis = 'v1') => ({ calls: [{ input_tokens: 10, output_tokens: 5, cost_micro_cny: total }], total_micro_cny: total, basis_version: basis });
const jobRow = id => db.json(`SELECT to_jsonb(j) - 'pins' FROM brain_machine_private.job j WHERE id = ${q(id)}`);
const ledgerRow = id => db.json(`SELECT to_jsonb(g) FROM public.user_spend_ledger g WHERE reservation_id = ${q(id)}`);
const usageRows = job => db.json(`SELECT coalesce(jsonb_agg(jsonb_build_object('attempt', attempt, 'digest', usage_digest, 'usage', usage) ORDER BY attempt), '[]') FROM brain_machine_private.usage WHERE job_id = ${q(job)}`);
const spendEvents = () => db.json(`SELECT coalesce(jsonb_agg(payload ORDER BY id), '[]') FROM public.audit_log WHERE event = 'brain.erase_spend'`);
const reservedLeft = user => count(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id = ${q(user)} AND meter = 'brain_analysis' AND state = 'reserved'`);
const lastSpend = () => { const all = spendEvents(); return all[all.length - 1]; };

/** A Brain-enrolled user at erase_pending, ready for a receipt. */
function pendingUser(tag) {
  const user = newUser(tag);
  const principal = registerWorker([user]);
  limit(user);
  return { user, principal };
}
function reachPending(ctx) {
  const b = begin(ctx.user); assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(step(ctx.user, 'drained').ok, true);
  const r = step(ctx.user, 'brain_cleared');
  assert.equal(r.code, 'BRAIN_ERASE_PENDING', JSON.stringify(r));
  ctx.op = r.brain_erase_op;
  return ctx;
}

function session(sql) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn('psql', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', PG_HOST, '-p', PG_PORT, ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', db.name], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { err += c; });
    child.on('close', code => resolve({ ms: Date.now() - started, out: out.trim(), err, code }));
    child.stdin.end(sql);
  });
}

try {
  db.sql(`UPDATE account_erase_private.settings SET drain_floor = interval '0'`);

  // ── 0. Shape, grants, registry ─────────────────────────────────────────────────────────────────
  const RPCS = ['public.brain_erase_pending(uuid)', 'public.brain_erase_receipt(uuid,uuid,uuid,bigint,text,text,jsonb)'];
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped WHERE public_fn = 'public.admin_brain_erase_resolve(uuid,uuid,uuid)'::regprocedure`), '0', 'admin_brain_erase_resolve is not hold-wrapped');
  for (const fn of RPCS) {
    eq(db.sql(`SELECT has_function_privilege('service_role', ${q(fn)}, 'EXECUTE')::text || has_function_privilege('authenticated', ${q(fn)}, 'EXECUTE')::text || has_function_privilege('anon', ${q(fn)}, 'EXECUTE')::text`), 'truefalsefalse', `${fn}: service_role only`);
    eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped WHERE public_fn = ${q(fn)}::regprocedure`), '0', `${fn}: NOT hold-wrapped`);
    eq(db.sql(`SELECT count(*) FROM account_erase_private.service_exception WHERE fn = ${q(fn)}::regprocedure`), '1', `${fn}: registered as a reviewed deletion-flow service exception`);
  }
  for (const table of ['public.brain_enrollment', 'public.brain_erase_op', 'brain_machine_private.usage']) {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      eq(db.sql(`SELECT has_table_privilege('${role}', ${q(table)}, 'SELECT,INSERT,UPDATE,DELETE')`), 'f', `${role} has no privilege on ${table}`);
    }
  }
  eq(db.sql(`SELECT count(*) FROM account_erase_private.exclusion WHERE relation IN ('public.brain_enrollment'::regclass,'public.brain_erase_op'::regclass)`), '2', 'enrollment and erase_op are reviewed deletion exclusions');
  fails(() => db.asUser(OWNER, 'authenticated', `SELECT public.brain_erase_pending(${q(randomUUID())})`), /permission denied/, 'authenticated cannot call pending');
  fails(() => db.asUser(null, 'anon', `SELECT public.brain_erase_receipt(${q(randomUUID())},${q(randomUUID())},${q(randomUUID())},1,${q(HEX('a'))},'r','[]'::jsonb)`), /permission denied/, 'anon cannot call receipt');
  const inventory = db.json(FUNCTION_INVENTORY_SQL);
  eq(checkRegistry(inventory, registry), [], 'rpc-registry.json covers every function (new RPCs, helpers, trigger functions)');
  for (const prefix of ['public.brain_erase_pending(', 'public.brain_erase_receipt(']) {
    const sig = inventory.find(f => f.signature.startsWith(prefix))?.signature;
    eq(registry[sig]?.audience, 'service', `${prefix}…): registered with audience service`);
  }
  fails(() => db.sql(`INSERT INTO public.user_deletion(user_id,requested_by,step,brain_state) VALUES (${q(randomUUID())},${q(OWNER)},'fenced','bogus')`), /violates check constraint/, 'unknown brain_state refused');
  fails(() => db.sql(`INSERT INTO public.user_deletion(user_id,requested_by,step,brain_state) VALUES (${q(randomUUID())},${q(OWNER)},'fenced','erased')`), /violates check constraint/, 'erased requires a tombstone seq');

  // ── 1. usage structure check ────────────────────────────────────────────────────
  for (const [bad, why] of [[{ calls: [], total_micro_cny: 5, basis_version: 'v' }, 'sum mismatch'], [{ calls: [{ cost_micro_cny: -1 }], total_micro_cny: -1, basis_version: 'v' }, 'negative'],
    [{ calls: [{ cost_micro_cny: 1.5 }], total_micro_cny: 1.5, basis_version: 'v' }, 'fractional'], [{ calls: [{ input_tokens: -1, output_tokens: 1, cost_micro_cny: 1 }], total_micro_cny: 1, basis_version: 'v' }, 'negative input_tokens'], [{ calls: [{ input_tokens: 1, output_tokens: 1.5, cost_micro_cny: 1 }], total_micro_cny: 1, basis_version: 'v' }, 'fractional output_tokens'], [{ calls: [{ input_tokens: 1, cost_micro_cny: 1 }], total_micro_cny: 1, basis_version: 'v' }, 'missing output_tokens'], [{ calls: [{ input_tokens: '1', output_tokens: 1, cost_micro_cny: 1 }], total_micro_cny: 1, basis_version: 'v' }, 'string token count'], [{ calls: [], total_micro_cny: 0 }, 'no basis_version'], [{ total_micro_cny: 0, basis_version: 'v' }, 'no calls']]) {
    eq(db.sql(`SELECT account_erase_private.usage_valid(${qj(bad)})`), 'f', `usage_valid rejects ${why}`);
  }
  eq(db.sql(`SELECT account_erase_private.usage_valid(${qj(usageOf(7))})`), 't', 'usage_valid accepts a consistent usage');

  // ── 2. migration idempotence + rollback/re-apply (before any operation exists) ──────────────────
  const snapshot = () => db.sql(`SELECT (SELECT count(*) FROM account_erase_private.plan) || '/' || (SELECT count(*) FROM account_erase_private.exclusion) || '/' || (SELECT count(*) FROM account_erase_private.service_exception)
    || '/' || (SELECT count(*) FROM pg_trigger WHERE tgname IN ('brain_enrollment_track','brain_state_no_downgrade','brain_erase_op_guard','immutable_usage','immutable_usage_truncate') AND NOT tgisinternal)
    || '/' || (SELECT count(*) FROM pg_constraint WHERE conrelid='public.user_deletion'::regclass AND contype='c')`);
  const before = snapshot();
  db.sql(migration);
  eq(snapshot(), before, 'second application changes nothing');
  db.sql(rollback);
  eq(db.sql(`SELECT to_regclass('public.brain_erase_op') IS NULL AND to_regprocedure('public.brain_erase_receipt(uuid,uuid,uuid,bigint,text,text,jsonb)') IS NULL`), 't', 'rollback removes the channel');
  eq(step(randomUUID(), 'drained').code, 'NOT_FOUND', 'the restored account_erase_step still answers');
  db.sql(migration);
  eq(snapshot(), before, 're-application after rollback restores everything');

  // backfill of principals registered before the migration: newest live holder current, the rest displaced
  const bf = newUser('backfill');
  db.sql(`ALTER TABLE public.service_principal DISABLE TRIGGER brain_enrollment_track`);
  const mkP = (users, created, revoked = null) => db.sql(`INSERT INTO public.service_principal(kind,token_hash,tenant_scope,created_at,revoked_at) VALUES ('brain_worker',${q(sha256(randomUUID()))},${qj({ users })},${q(created)},${revoked ? q(revoked) : 'NULL'}) RETURNING id`);
  const bfOld = mkP([bf], '2026-01-01T00:00:00Z'), bfNew = mkP([bf], '2026-02-01T00:00:00Z'), bfRev = mkP([bf], '2026-03-01T00:00:00Z', '2026-03-02T00:00:00Z');
  db.sql(`ALTER TABLE public.service_principal ENABLE TRIGGER brain_enrollment_track`);
  eq(count(`SELECT count(*) FROM public.brain_enrollment WHERE user_id = ${q(bf)}`), 0, 'precondition: no enrollment yet');
  db.sql(migration);
  const bfRow = db.json(`SELECT to_jsonb(e) FROM public.brain_enrollment e WHERE user_id = ${q(bf)}`);
  eq([bfRow.principal_id, [...bfRow.displaced_principals].sort()], [bfNew, [bfOld, bfRev].sort()], 'backfill: newest LIVE holder is current, every other holder displaced');
  db.sql(`DELETE FROM public.brain_enrollment WHERE user_id = ${q(bf)}; UPDATE public.service_principal SET revoked_at = now() WHERE id IN (${q(bfOld)}, ${q(bfNew)})`);

  // ── 3. enrollment trigger ───────────────────────────────────────────────────────────────────────
  const e1 = newUser('enroll1'), e2 = newUser('enroll2');
  const p1 = registerWorker([e1, e2]);
  const enr = u => db.json(`SELECT to_jsonb(e) FROM public.brain_enrollment e WHERE user_id = ${q(u)}`);
  eq([enr(e1).principal_id, enr(e1).unenrolled_at], [p1, null], 'registering a brain_worker enrolls its tenants');
  setScope(p1, [e1]);
  ok(enr(e2).unenrolled_at !== null && enr(e1).unenrolled_at === null, 'leaving the scope stamps unenrolled_at only for the departed user');
  setScope(p1, [e1, e2]);
  eq(enr(e2).unenrolled_at, null, 're-entering clears unenrolled_at');
  const other = service(`SELECT public.admin_register_service_principal('scheduler', ${q(sha256(randomUUID()))}, ${qj({ users: [newUser('sched')] })}, 's', ${q(OWNER)})`);
  eq(count(`SELECT count(*) FROM public.brain_enrollment WHERE principal_id = ${q(other.id)}`), 0, 'other principal kinds are not Brain enrollment');
  const p1b = registerWorker([e1]);
  eq(enr(e1).principal_id, p1b, 'a user moved to another worker is attributed to the latest principal');
  setScope(p1, [e2]);
  eq(enr(e1).unenrolled_at, null, 'the old principal losing the user does not unenroll the new attribution');

  // overlapping live workers: the erase cannot tell which one holds the data
  const ov = newUser('overlap'); limit(ov);
  const ovOld = registerWorker([ov, newUser('anchor1')], 'old'), ovNew = registerWorker([ov, newUser('anchor2')], 'new');
  eq(db.json(`SELECT to_jsonb(e) - 'enrolled_at' - 'unenrolled_at' FROM public.brain_enrollment e WHERE user_id = ${q(ov)}`), { user_id: ov, principal_id: ovNew, displaced_principals: [ovOld] }, 'the displaced worker is remembered');
  begin(ov); step(ov, 'drained');
  eq(step(ov, 'brain_cleared').code, 'BRAIN_ERASE_AMBIGUOUS', 'two live workers claiming the tenant: no op, deletion stops');
  eq(count(`SELECT count(*) FROM public.brain_erase_op WHERE user_id = ${q(ov)}`), 0, 'no op was created');
  service(`SELECT public.admin_revoke_service_principal(${q(ovOld)}, ${q(OWNER)})`);
  eq(step(ov, 'brain_cleared').code, 'BRAIN_ERASE_PENDING', 'revoking the displaced worker resolves it (credential rotation)');
  eq(pending(ovNew).ops.length, 1, 'the op belongs to the latest worker');
  const shrink = newUser('shrink'); const shOld = registerWorker([shrink], 'o2'); const shNew = registerWorker([shrink], 'n2');
  setScope(shOld, []);
  eq(db.json(`SELECT to_jsonb(displaced_principals) FROM public.brain_enrollment WHERE user_id = ${q(shrink)}`), [], 'a displaced worker that dropped the tenant is no longer ambiguous');

  // two workers scoped ONLY to the deleting user: begin auto-revokes both, which must not hide the ambiguity
  const solo = newUser('solo'); limit(solo);
  registerWorker([solo], 'solo-a'); registerWorker([solo], 'solo-b');
  begin(solo); step(solo, 'drained');
  eq(step(solo, 'brain_cleared').code, 'BRAIN_ERASE_AMBIGUOUS', 'automatic fence revocation does not resolve the ambiguity');
  const soloDisplaced = db.json(`SELECT to_jsonb(displaced_principals) FROM public.brain_enrollment WHERE user_id = ${q(solo)}`);
  eq(soloDisplaced.length, 1, 'one displaced worker recorded');
  const plainAdminless = newUser('notadmin');
  fails(() => db.asUser(plainAdminless, 'authenticated', `SELECT public.admin_brain_erase_resolve(${q(solo)}, ${q(soloDisplaced[0])})`), /ACCESS_ADMIN_REQUIRED/, 'only an admin can resolve');
  eq(service(`SELECT public.admin_brain_erase_resolve(${q(solo)}, ${q(randomUUID())}, ${q(OWNER)})`), { ok: false, code: 'NOT_FOUND' }, 'unknown principal: NOT_FOUND');
  eq(service(`SELECT public.admin_brain_erase_resolve(${q(solo)}, ${q(soloDisplaced[0])}, ${q(OWNER)})`), { ok: true }, 'admin attests the displaced worker is covered');
  eq(count(`SELECT count(*) FROM public.audit_log WHERE event = 'brain.erase_ambiguity_resolved'`), 1, 'audited');
  eq(step(solo, 'brain_cleared').code, 'BRAIN_ERASE_PENDING', 'the ambiguity is resolved through a supported RPC and the op opens');

  // ── 4. state machine: never enrolled, evidence without enrollment, erased is final ───────────────
  const plain = newUser('plain');
  begin(plain);
  eq(step(plain, 'pa_erased').code, 'STEP_OUT_OF_ORDER', 'pa_erased before drained/brain_cleared is out of order');
  eq(step(plain, 'drained').ok, true, 'drained');
  eq(step(plain, 'brain_cleared').ok, true, 'a never-enrolled user passes brain_cleared');
  eq(status(plain).brain_state, 'never_enrolled', 'state never_enrolled');
  eq(step(plain, 'brain_cleared').already, true, 'brain_cleared is idempotent');

  const evidence = newUser('evidence');
  limit(evidence); mkJob(evidence);
  begin(evidence); step(evidence, 'drained');
  const ev = step(evidence, 'brain_cleared');
  eq([ev.ok, ev.code, ev.brain_state], [false, 'BRAIN_ERASE_REQUIRED', 'erase_required'], 'Brain evidence without an enrollment/worker stays erase_required');
  eq(step(evidence, 'pa_erased').code, 'STEP_OUT_OF_ORDER', 'pa_erased cannot skip brain_cleared');
  eq(count(`SELECT count(*) FROM public.brain_erase_op WHERE user_id = ${q(evidence)}`), 0, 'no op without a principal to answer');

  // ── 5. erase_pending + the op, pending listing ─────────────────────────────────────────────────
  const pp = pendingUser('pend');
  reachPending(pp);
  eq(status(pp.user).brain_state, 'erase_pending', 'brain_cleared with an enrollment opens the op');
  const again = step(pp.user, 'brain_cleared');
  eq([again.code, again.brain_state], ['BRAIN_ERASE_PENDING', 'erase_pending'], 'a repeated brain_cleared stays pending');
  eq(count(`SELECT count(*) FROM public.brain_erase_op WHERE user_id = ${q(pp.user)}`), 1, 'still exactly one op');
  const listed = pending(pp.principal);
  eq([listed.ok, listed.ops.length, listed.ops[0].op_id, listed.ops[0].user_id], [true, 1, pp.op, pp.user], 'pending lists the op for its principal');
  ok(/^[0-9a-f]{64}$/.test(listed.ops[0].challenge), 'with a 256-bit challenge');
  eq(pending(registerWorker([newUser('lonely')])).ops, [], 'another principal sees nothing');
  eq(step(pp.user, 'pa_erased').code, 'STEP_OUT_OF_ORDER', 'pa_erased refused while the receipt is outstanding');
  fails(() => db.sql(`UPDATE public.brain_erase_op SET principal_id = ${q(randomUUID())} WHERE op_id = ${q(pp.op)}`), /BRAIN_ERASE_OP_IMMUTABLE/, 'op identity is immutable');
  fails(() => db.sql(`DELETE FROM public.brain_erase_op WHERE op_id = ${q(pp.op)}`), /BRAIN_ERASE_OP_IMMUTABLE/, 'op cannot be deleted');

  // ── 6. receipt binding: principal / op / user, input validation ────────────────────────────────
  const wrongPrincipal = receipt(randomUUID(), pp.op, pp.user);
  eq(wrongPrincipal, { ok: false, code: 'ERASE_OP_NOT_FOUND' }, 'a different principal cannot answer the op');
  const victim = pendingUser('victim'); reachPending(victim);
  eq(receipt(pp.principal, victim.op, victim.user), { ok: false, code: 'ERASE_OP_NOT_FOUND' }, 'cross-tenant: principal P answering the other tenant\'s op by its id is refused');
  eq(receipt(victim.principal, victim.op, pp.user), { ok: false, code: 'ERASE_OP_NOT_FOUND' }, 'cross-tenant: right op, other user substituted, refused');
  eq(receipt(pp.principal, randomUUID(), pp.user), { ok: false, code: 'ERASE_OP_NOT_FOUND' }, 'unknown op refused with the same answer');
  eq([status(victim.user).brain_state, status(pp.user).brain_state], ['erase_pending', 'erase_pending'], 'refusals changed nothing');
  fails(() => db.sql(`SELECT public.brain_erase_receipt(${q(pp.principal)},${q(pp.op)},${q(pp.user)},0,${q(HEX('a'))},'r','[]'::jsonb)`), /INVALID_INPUT/, 'seq must be positive');
  fails(() => db.sql(`SELECT public.brain_erase_receipt(${q(pp.principal)},${q(pp.op)},${q(pp.user)},5,'nothex','r','[]'::jsonb)`), /INVALID_INPUT/, 'log_head_hash must be 64 hex');
  fails(() => db.sql(`SELECT public.brain_erase_receipt(${q(pp.principal)},${q(pp.op)},${q(pp.user)},5,${q(HEX('a'))},'r','{}'::jsonb)`), /INVALID_INPUT/, 'aborted_jobs must be an array');
  fails(() => db.sql(`SELECT public.brain_erase_receipt(${q(pp.principal)},${q(pp.op)},${q(pp.user)},5,${q(HEX('a'))},'r','[{"job_id":"x","attempt":1}]'::jsonb)`), /INVALID_INPUT/, 'aborted_jobs items are validated');
  fails(() => db.sql(`SELECT public.brain_erase_receipt(${q(pp.principal)},${q(pp.op)},${q(pp.user)},5,${q(HEX('a'))},'r','[{"job_id":"${randomUUID()}","attempt":1,"extra":1}]'::jsonb)`), /INVALID_INPUT/, 'extra item keys are refused');
  fails(() => db.sql(`SELECT public.brain_erase_receipt(${q(pp.principal)},${q(pp.op)},${q(pp.user)},5,${q(HEX('a'))},'r',${q(JSON.stringify([{ job_id: randomUUID(), attempt: 1, usage: usageOf(1) }]))}::jsonb)`), /INVALID_INPUT/, 'usage without the precomputed usage_digest is refused');
  const dup = randomUUID();
  fails(() => db.sql(`SELECT public.brain_erase_receipt(${q(pp.principal)},${q(pp.op)},${q(pp.user)},5,${q(HEX('a'))},'r','[{"job_id":"${dup}","attempt":1},{"job_id":"${dup}","attempt":1}]'::jsonb)`), /INVALID_INPUT/, 'duplicate (job, attempt) refused');

  // ── 7. aborted_jobs + spend, legacy claim shape (no attempt column yet) ────────────────────────
  const s1 = pendingUser('spend1');
  const unclaimed = mkJob(s1.user, { state: 'pending', claims: 0, bound: 3_000_000 });
  const claimedNoUsage = mkJob(s1.user, { state: 'claimed', claims: 1, bound: 2_000_000 });
  const claimedUsage = mkJob(s1.user, { state: 'claimed', claims: 1, bound: 2_500_000 });
  const heldJob = mkJob(s1.user, { state: 'held', claims: 1, bound: 1_000_000 });
  const heldNoUsage = mkJob(s1.user, { state: 'held', claims: 1, bound: 700_000 });
  const revokedJob = mkJob(s1.user, { state: 'revoked', claims: 1, bound: 600_000 });
  const settledAlready = mkJob(s1.user, { state: 'failed', claims: 1, bound: 500_000 });
  service(`SELECT public.spend_release(${q(settledAlready.reservation)})`);
  reachPending(s1);
  const foreign = pendingUser('foreign'); const foreignJob = mkJob(foreign.user, { state: 'claimed', claims: 1 });
  eq(reservedLeft(s1.user), 6, 'six open reservations before the receipt');
  // mismatches reject the whole receipt and change nothing
  eq(receipt(s1.principal, s1.op, s1.user, [{ job_id: foreignJob.job, attempt: 1 }]), { ok: false, code: 'ABORTED_JOB_MISMATCH' }, 'another user\'s job refused');
  eq(receipt(s1.principal, s1.op, s1.user, [{ job_id: randomUUID(), attempt: 1 }]), { ok: false, code: 'ABORTED_JOB_MISMATCH' }, 'unknown job refused');
  eq(receipt(s1.principal, s1.op, s1.user, [{ job_id: claimedNoUsage.job, attempt: 2 }]), { ok: false, code: 'ABORTED_JOB_MISMATCH' }, 'an attempt with no claim row is refused');
  eq(receipt(s1.principal, s1.op, s1.user, [{ job_id: claimedUsage.job, attempt: 1, usage: { ...usageOf(10), total_micro_cny: 11 } }]), { ok: false, code: 'USAGE_INVALID' }, 'inconsistent usage refused');
  eq(receipt(s1.principal, s1.op, s1.user, [{ job_id: claimedUsage.job, attempt: 1, usage: usageOf(10) }, { job_id: foreignJob.job, attempt: 1 }]), { ok: false, code: 'ABORTED_JOB_MISMATCH' }, 'a late mismatch rolls back earlier items');
  eq([jobRow(claimedUsage.job).state, ledgerRow(claimedUsage.reservation).state, usageRows(claimedUsage.job)], ['claimed', 'reserved', []], 'rejected receipts leave jobs, ledger and usage untouched');
  eq(status(s1.user).brain_state, 'erase_pending', 'and the op pending');
  const aborted = [
    { job_id: claimedNoUsage.job, attempt: 1 },
    { job_id: claimedUsage.job, attempt: 1, usage: usageOf(1_800_000) },
    { job_id: heldJob.job, attempt: 1, usage: usageOf(900_000) },
    { job_id: heldNoUsage.job, attempt: 1 },
    { job_id: revokedJob.job, attempt: 1, usage: usageOf(650_000) },       // overrun: 650k > 600k reserved
    { job_id: settledAlready.job, attempt: 1, usage: usageOf(1) },          // reservation already released: ignored
  ];
  const t1 = tupleOf(777, HEX('c'), 'rcpt-s1', aborted);
  eq(receiptT(s1.principal, s1.op, s1.user, t1), { ok: true, replayed: false }, 'receipt with mixed aborted jobs succeeds');
  eq(jobRow(claimedNoUsage.job).state + '/' + jobRow(claimedNoUsage.job).error_code, 'failed/tenant_erasing', 'claimed without usage → failed(tenant_erasing)');
  eq(ledgerRow(claimedNoUsage.reservation).state, 'released', '… reservation released');
  eq([jobRow(claimedUsage.job).state, ledgerRow(claimedUsage.reservation).state, ledgerRow(claimedUsage.reservation).settled_micro_cny], ['failed', 'settled', 1_800_000], 'claimed with usage → failed, settled at the reported total');
  eq(usageRows(claimedUsage.job).map(r => r.digest), [sha256(canon(usageOf(1_800_000)))], '… usage row stored with its digest');
  eq([jobRow(heldJob.job).state, ledgerRow(heldJob.reservation).state], ['held', 'settled'], 'held job keeps its state, reservation settled by usage');
  eq([jobRow(heldNoUsage.job).state, ledgerRow(heldNoUsage.reservation).state], ['held', 'released'], 'held without usage → released');
  eq([jobRow(revokedJob.job).state, ledgerRow(revokedJob.reservation).state, ledgerRow(revokedJob.reservation).settled_micro_cny], ['revoked', 'overrun', 650_000], 'revoked keeps its state; usage above the bound books as overrun');
  eq(ledgerRow(settledAlready.reservation).state, 'released', 'an already finalized reservation is ignored');
  eq([jobRow(unclaimed.job).state, ledgerRow(unclaimed.reservation).state], ['pending', 'released'], 'fallback scan releases the unclaimed job\'s reservation without touching the job');
  eq(reservedLeft(s1.user), 0, 'no reserved row survives');
  eq(lastSpend(), { settled_count: 3, settled_micro_cny: 1_800_000 + 900_000 + 650_000, released_count: 3, released_reserved_micro_cny: 2_000_000 + 700_000 + 3_000_000 }, 'brain.erase_spend aggregate is exact');
  ok(!JSON.stringify(lastSpend()).includes(claimedUsage.job), 'the aggregate carries no job id');
  eq(status(s1.user).brain_state, 'erased', 'brain_state erased');
  eq(status(s1.user).detail.brain_erase.settled_count, 3, 'detail records counts only');
  eq(db.sql(`SELECT brain_tombstone_seq FROM public.user_deletion WHERE user_id = ${q(s1.user)}`), '777', 'the ledger seq is recorded');
  // replay
  eq(receiptT(s1.principal, s1.op, s1.user, t1), { ok: true, replayed: true }, 'exact-tuple replay (same list, different order below)');
  eq(receiptT(s1.principal, s1.op, s1.user, { ...t1, aborted: [...aborted].reverse() }), { ok: true, replayed: true }, 'aborted_jobs order does not matter');
  eq(receiptT(s1.principal, s1.op, s1.user, { ...t1, aborted: aborted.slice(1) }), { ok: false, code: 'ERASE_TUPLE_MISMATCH' }, 'aborted_jobs is part of the tuple');
  eq(receiptT(s1.principal, s1.op, s1.user, { ...t1, rc: 'other' }), { ok: false, code: 'ERASE_TUPLE_MISMATCH' }, 'receipt text is part of the tuple');
  eq(receiptT(s1.principal, s1.op, s1.user, { ...t1, seq: 778 }), { ok: false, code: 'ERASE_TUPLE_MISMATCH' }, 'seq is part of the tuple');
  eq(receiptT(s1.principal, s1.op, s1.user, { ...t1, lh: HEX('d') }), { ok: false, code: 'ERASE_TUPLE_MISMATCH' }, 'log_head_hash is part of the tuple');
  eq(receiptT(foreign.principal, s1.op, s1.user, t1), { ok: false, code: 'ERASE_OP_NOT_FOUND' }, 'a replay by another principal is refused');
  eq(lastSpend().settled_count, 3, 'replays write no second aggregate');
  eq(spendEvents().length, 1, 'exactly one aggregate event so far');
  // erased is final
  fails(() => db.sql(`UPDATE public.user_deletion SET brain_state = 'erase_required' WHERE user_id = ${q(s1.user)}`), /BRAIN_STATE_NO_DOWNGRADE/, 'erased cannot be downgraded');
  fails(() => db.sql(`UPDATE public.user_deletion SET brain_state = 'never_enrolled', brain_tombstone_seq = NULL WHERE user_id = ${q(s1.user)}`), /BRAIN_STATE_NO_DOWNGRADE|violates check/, 'nor to never_enrolled');
  fails(() => db.sql(`UPDATE public.user_deletion SET brain_tombstone_seq = 5 WHERE user_id = ${q(s1.user)}`), /BRAIN_STATE_NO_DOWNGRADE/, 'nor re-pointed to another chain entry');
  fails(() => db.sql(`UPDATE public.brain_erase_op SET receipt_seq = 5 WHERE op_id = ${q(s1.op)}`), /BRAIN_ERASE_OP_IMMUTABLE/, 'the erased op is frozen');
  // brain_cleared after erased: evidence (jobs, grants, enrollment) must not reset the state
  const cleared = step(s1.user, 'brain_cleared');
  eq([cleared.ok, cleared.step, cleared.brain_state], [true, 'brain_cleared', 'erased'], 'brain_cleared passes on erased despite the stored evidence');
  eq(step(s1.user, 'brain_cleared').already, true, 'and is idempotent');

  // ── 8. claim history (attempt column) + replaced attempts ──────────────────────────────────────
  db.sql(`ALTER TABLE brain_machine_private.claim DROP CONSTRAINT IF EXISTS claim_job_id_key;
    ALTER TABLE brain_machine_private.claim ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 1;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'claim_job_attempt_key' AND conrelid = 'brain_machine_private.claim'::regclass)
      THEN ALTER TABLE brain_machine_private.claim ADD CONSTRAINT claim_job_attempt_key UNIQUE (job_id, attempt); END IF; END $$;`);   // what 20261022130000 does (no-op once it is in the chain)
  claimShape.attempt = true;
  const s2 = pendingUser('spend2');
  const replaced = mkJob(s2.user, { state: 'pending', attempt: 2, claims: 2, bound: 2_000_000 });  // bound_exceeded raised it once
  const publishedJob = mkJob(s2.user, { state: 'claimed', claims: 1, bound: 1_500_000 });
  // publish committed: usage row + settled reservation + published state
  const pubUsage = usageOf(1_200_000);
  db.sql(`INSERT INTO brain_machine_private.result(job_id,payload,digest) VALUES (${q(publishedJob.job)},'{}',${q(sha256('p'))});
    INSERT INTO brain_machine_private.usage(job_id,attempt,usage,usage_digest) VALUES (${q(publishedJob.job)},1,${qj(pubUsage)},${q(sha256(canon(pubUsage)))});
    UPDATE brain_machine_private.job SET state='published' WHERE id=${q(publishedJob.job)}`);
  service(`SELECT public.spend_settle(${q(publishedJob.reservation)}, 1200000)`);
  reachPending(s2);
  eq(receipt(s2.principal, s2.op, s2.user, [{ job_id: replaced.job, attempt: 3 }]), { ok: false, code: 'ABORTED_JOB_MISMATCH' }, 'attempt 3 has no claim row');
  eq(receipt(s2.principal, s2.op, s2.user, [{ job_id: publishedJob.job, attempt: 1, usage: usageOf(1_200_001) }]), { ok: false, code: 'USAGE_CONFLICT' }, 'published job + different usage → USAGE_CONFLICT for the whole receipt');
  eq([jobRow(publishedJob.job).state, ledgerRow(publishedJob.reservation).settled_micro_cny, ledgerRow(replaced.reservation).state, status(s2.user).brain_state], ['published', 1_200_000, 'reserved', 'erase_pending'], '… and nothing changed');
  const pubReplay = [{ job_id: publishedJob.job, attempt: 1, usage: pubUsage }, { job_id: replaced.job, attempt: 1, usage: usageOf(300_000) }];
  eq(receipt(s2.principal, s2.op, s2.user, pubReplay), { ok: true, replayed: false }, 'identical usage on a published job is ignored; a replaced attempt contributes its usage only');
  eq([jobRow(publishedJob.job).state, ledgerRow(publishedJob.reservation).settled_micro_cny], ['published', 1_200_000], 'published job keeps its terminal state and settlement');
  eq([jobRow(replaced.job).state, jobRow(replaced.job).attempt, ledgerRow(replaced.reservation).state], ['pending', 2, 'released'], 'replaced attempt: job and current attempt untouched, its reservation released by the scan');
  eq(usageRows(replaced.job).map(r => r.attempt), [1], 'usage stored for the replaced attempt (job, attempt 1)');
  eq(lastSpend(), { settled_count: 0, settled_micro_cny: 0, released_count: 1, released_reserved_micro_cny: 2_000_000 }, 'aggregate for the replaced-attempt case');

  // usage on a current attempt whose reservation is already closed is still recorded / compared
  const s2b = pendingUser('spend2b');
  const closed = mkJob(s2b.user, { state: 'failed', claims: 1, bound: 500_000 });
  service(`SELECT public.spend_release(${q(closed.reservation)})`);
  const closedSettled = mkJob(s2b.user, { state: 'held', claims: 1, bound: 500_000 });
  service(`SELECT public.spend_settle(${q(closedSettled.reservation)}, 100000)`);
  db.sql(`INSERT INTO brain_machine_private.usage(job_id,attempt,usage,usage_digest) VALUES (${q(closedSettled.job)},1,${qj(usageOf(100_000))},${q(sha256(canon(usageOf(100_000))))})`);
  reachPending(s2b);
  eq(receipt(s2b.principal, s2b.op, s2b.user, [{ job_id: closedSettled.job, attempt: 1, usage: usageOf(100_001) }]), { ok: false, code: 'USAGE_CONFLICT' }, 'closed reservation: usage that conflicts with the stored row is refused');
  eq(receipt(s2b.principal, s2b.op, s2b.user, [{ job_id: closed.job, attempt: 1, usage: usageOf(42) }, { job_id: closedSettled.job, attempt: 1, usage: usageOf(100_000) }]), { ok: true, replayed: false }, 'closed reservations accept usage');
  eq(usageRows(closed.job).map(r => r.digest), [sha256(canon(usageOf(42)))], 'usage for a released reservation is recorded');
  eq([ledgerRow(closed.reservation).state, ledgerRow(closedSettled.reservation).settled_micro_cny], ['released', 100_000], 'closed reservations keep their books');

  const s3 = pendingUser('spend3');
  const rep3 = mkJob(s3.user, { state: 'claimed', attempt: 2, claims: 2, bound: 800_000 });
  const pub3 = mkJob(s3.user, { state: 'claimed', claims: 1, bound: 800_000 });
  db.sql(`INSERT INTO brain_machine_private.result(job_id,payload,digest) VALUES (${q(pub3.job)},'{}',${q(sha256('p3'))});
    UPDATE brain_machine_private.job SET state='published' WHERE id=${q(pub3.job)}`);   // published without a usage row
  service(`SELECT public.spend_settle(${q(pub3.reservation)}, 700000)`);
  db.sql(`INSERT INTO brain_machine_private.usage(job_id,attempt,usage,usage_digest) VALUES (${q(rep3.job)},1,${qj(usageOf(111))},${q(sha256(canon(usageOf(111))))})`);
  reachPending(s3);
  eq(receipt(s3.principal, s3.op, s3.user, [{ job_id: rep3.job, attempt: 1, usage: usageOf(112) }]), { ok: false, code: 'USAGE_CONFLICT' }, 'a replaced attempt\'s usage must match the stored digest');
  eq(receipt(s3.principal, s3.op, s3.user, [{ job_id: pub3.job, attempt: 1, usage: usageOf(700_000) }]), { ok: false, code: 'USAGE_CONFLICT' }, 'usage for a published job with no usage row conflicts');
  eq(receipt(s3.principal, s3.op, s3.user, [{ job_id: rep3.job, attempt: 1, usage: usageOf(111) }, { job_id: rep3.job, attempt: 2 }, { job_id: pub3.job, attempt: 1 }]), { ok: true, replayed: false }, 'identical replaced-attempt usage; current attempt of a claimed job without usage; published without usage');
  eq([jobRow(rep3.job).state + '/' + jobRow(rep3.job).error_code, ledgerRow(rep3.reservation).state, jobRow(pub3.job).state], ['failed/tenant_erasing', 'released', 'published'], 'current attempt failed + released, published preserved');
  eq(usageRows(rep3.job).length, 1, 'no duplicate usage row');

  // ── 9. the full chain, usage deletion ownership, revoked principal ──────────────────────────────
  const X = pendingUser('chainX'); const Y = pendingUser('chainY');
  const xJob = mkJob(X.user, { state: 'claimed', claims: 1, bound: 900_000 });
  const xPub = mkJob(X.user, { state: 'published', claims: 1, bound: 500_000 });
  const yPub = mkJob(Y.user, { state: 'published', claims: 1, bound: 500_000 });
  for (const j of [xPub, yPub]) {
    db.sql(`INSERT INTO brain_machine_private.result(job_id,payload,digest) VALUES (${q(j.job)},'{}',${q(sha256('r' + j.job))});
      INSERT INTO brain_machine_private.usage(job_id,attempt,usage,usage_digest) VALUES (${q(j.job)},1,${qj(usageOf(400_000))},${q(sha256(canon(usageOf(400_000))))})`);
    service(`SELECT public.spend_settle(${q(j.reservation)}, 400000)`);
  }
  const yBefore = db.sql(`SELECT (SELECT count(*) FROM brain_machine_private.usage WHERE job_id=${q(yPub.job)}) || '/' || (SELECT count(*) FROM brain_machine_private.job WHERE user_id=${q(Y.user)}) || '/' || (SELECT count(*) FROM public.user_spend_ledger WHERE user_id=${q(Y.user)})`);
  eq(begin(X.user).step, 'fenced', 'X: begin');
  ok(db.sql(`SELECT revoked_at IS NOT NULL FROM public.service_principal WHERE id = ${q(X.principal)}`) === 't', 'X\'s only-tenant principal is revoked by begin');
  eq(db.sql(`SELECT unenrolled_at IS NOT NULL FROM public.brain_enrollment WHERE user_id = ${q(X.user)}`), 't', 'and X is marked unenrolled');
  eq(step(X.user, 'drained').ok, true, 'X: drained');
  eq(step(X.user, 'brain_cleared').code, 'BRAIN_ERASE_PENDING', 'X: brain_cleared opens the op');
  X.op = db.sql(`SELECT op_id FROM public.brain_erase_op WHERE user_id = ${q(X.user)}`);
  eq(pending(X.principal).ops.map(o => o.op_id), [X.op], 'a revoked principal still lists its pending op');
  eq(step(X.user, 'pa_erased').code, 'STEP_OUT_OF_ORDER', 'X: pa_erased waits for the receipt');
  const tx = tupleOf(4242, HEX('e'), 'rcpt-X', [{ job_id: xJob.job, attempt: 1, usage: usageOf(850_000) }]);
  eq(receiptT(X.principal, X.op, X.user, tx), { ok: true, replayed: false }, 'X: receipt accepted for a revoked principal while the user is fenced');
  eq(pending(X.principal).ops, [], 'the op is no longer pending');
  eq(step(X.user, 'brain_cleared').brain_state, 'erased', 'X: brain_cleared passes');
  eq(count(`SELECT count(*) FROM brain_machine_private.usage WHERE job_id IN (${q(xJob.job)}, ${q(xPub.job)})`), 2, 'X: two usage rows before the sweep');
  const pa = step(X.user, 'pa_erased');
  eq(pa.ok, true, `X: pa_erased accepts erased: ${JSON.stringify(pa)}`);
  eq(count(`SELECT count(*) FROM brain_machine_private.usage WHERE job_id IN (${q(xJob.job)}, ${q(xPub.job)})`), 0, 'X: usage rows erased through the narrow channel (before job)');
  eq(count(`SELECT count(*) FROM brain_machine_private.job WHERE user_id = ${q(X.user)}`) + count(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id = ${q(X.user)}`), 0, 'X: jobs and ledger erased');
  eq(db.sql(`SELECT (SELECT count(*) FROM brain_machine_private.usage WHERE job_id=${q(yPub.job)}) || '/' || (SELECT count(*) FROM brain_machine_private.job WHERE user_id=${q(Y.user)}) || '/' || (SELECT count(*) FROM public.user_spend_ledger WHERE user_id=${q(Y.user)})`), yBefore, 'Y\'s usage, jobs and ledger are untouched');
  eq(step(X.user, 'auth_erased').ok, true, 'X: auth_erased');
  eq(service(`SELECT public.account_erase_ledger_intent(${q(X.user)}, 2)`).ok, true, 'X: ledger intent');
  eq(service(`SELECT public.account_erase_record_ledger(${q(X.user)}, 2)`).step, 'ledger_tombstoned', 'X: ledger tombstoned');
  const done = step(X.user, 'completed');
  eq([done.ok, done.step, done.brain_state], [true, 'completed', 'erased'], 'X: completed with brain_state erased');
  eq(db.sql(`SELECT brain_tombstone_seq FROM public.user_deletion WHERE user_id = ${q(X.user)}`), '4242', 'the deletion record keeps the ledger seq');
  eq(count(`SELECT count(*) FROM public.brain_erase_op WHERE user_id = ${q(X.user)} AND state = 'erased'`) + count(`SELECT count(*) FROM public.brain_enrollment WHERE user_id = ${q(X.user)}`), 2, 'op and enrollment survive the account');
  eq(receiptT(X.principal, X.op, X.user, tx), { ok: true, replayed: true }, 'after completion the exact tuple still replays');
  eq(receiptT(X.principal, X.op, X.user, { ...tx, aborted: [] }), { ok: false, code: 'ERASE_TUPLE_MISMATCH' }, 'and a different tuple is still refused');

  // ── 10. concurrency: two identical receipts, one effect ────────────────────────────────────────
  const Z = pendingUser('chainZ'); const zJob = mkJob(Z.user, { state: 'claimed', claims: 1, bound: 400_000 });
  reachPending(Z);
  const ev0 = spendEvents().length;
  const sqlFor = `SELECT public.brain_erase_receipt(${q(Z.principal)}, ${q(Z.op)}, ${q(Z.user)}, 9001, ${q(HEX('f'))}, 'rcpt-Z', ${qj([{ job_id: zJob.job, attempt: 1 }])})`;
  const raced = await Promise.all([session(db.as(null, 'service_role', sqlFor)), session(db.as(null, 'service_role', sqlFor))]);
  ok(raced.every(r => r.code === 0), `both sessions finish: ${raced.map(r => r.err).join('|')}`);
  eq(raced.map(r => JSON.parse(r.out).replayed).sort(), [false, true], 'exactly one session did the work, the other replayed');
  eq(spendEvents().length, ev0 + 1, 'one aggregate event');
  eq(ledgerRow(zJob.reservation).state, 'released', 'reservation released once');

  // ── 11. rollback refuses while operations exist ────────────────────────────────────────────────
  fails(() => db.sql(rollback), /P3D_ROLLBACK_REFUSED/, 'rollback refuses once Brain erase operations exist');
  eq(checkRegistry(db.json(FUNCTION_INVENTORY_SQL), registry), [], 'registry still complete at the end');

  console.log(`PASS test-brain-erase-channel-db: ${passed} assertions`);
}
catch (error) {
  console.error(error);
  process.exitCode = 1;
}
finally {
  try { db.drop(); } catch { /* the database may already be gone */ }
}
