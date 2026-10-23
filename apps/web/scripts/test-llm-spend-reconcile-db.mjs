#!/usr/bin/env node
// llm_spend_reconcile PostgreSQL gates (docs/superpowers/specs/2026-10-23-llm-spend-reconcile-design.md §4.2) for
// supabase/migrations/20261023120000_llm_spend_reconcile.sql:
//   node apps/web/scripts/test-llm-spend-reconcile-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (trust-boundary harness);
// no application credentials, no provider, no network beyond the loopback interface. Everything is synthetic.
// Covers: service-only grants and the deletion-hold wrapper, L1 priced usage settles (llm_text and embedding,
// overrun, priced+unbilled / NULL+priced mixes), L2 provably unbilled releases, L3/L4 the 24 h no-trace waiver
// (young kept, old released and reported, `used` unchanged, `total` budget reopened), L5 unknown kept and the
// usage-retention guard, L6 ambiguous, L7 mismatch, the (call_id, attempt = attempt_no - 1) key, tenant isolation,
// brain_analysis never touched, bounded locking + write budget (no starvation by kept rows), races against an
// in-flight settle, the lock_timeout the client sees, deletion hold, counts-only shape, replay and rollback.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createDatabase, q, qj, errorText, PG_HOST, PG_PORT } from './trust-boundary/lib/pg.mjs';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const migration = readFileSync(new URL('../../../supabase/migrations/20261023120000_llm_spend_reconcile.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../../supabase/rollbacks/20261023120000_llm_spend_reconcile.sql', import.meta.url), 'utf8');
let passed = 0;
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const M = 1_000_000;

const db = await createDatabase(repoRoot);
const psqlEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))), PGCLIENTENCODING: 'UTF8', PGPASSFILE: `/tmp/${db.name}.no-pgpass` };
const psqlArgs = ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', PG_HOST, '-p', PG_PORT, ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', db.name];
const detachedSql = statement => promisify(execFile)('psql', [...psqlArgs, '-c', statement], { encoding: 'utf8', env: psqlEnv });
const service = statement => db.asUserJson(null, 'service_role', statement);
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const timed = async promise => { const t0 = Date.now(); const out = await promise; return [Date.now() - t0, out]; };
const svcTx = statement => detachedSql(db.as(null, 'service_role', `BEGIN; ${statement}; SELECT pg_sleep(2); COMMIT;`));

const reconcile = who => service(`SELECT public.llm_spend_reconcile(${q(who)})`);
const users = () => service(`SELECT to_jsonb(public.llm_spend_reconcile_users())`);
const ledger = id => db.json(`SELECT to_jsonb(g) FROM public.user_spend_ledger g WHERE reservation_id = ${q(id)}`);
const addUser = email => { const id = randomUUID(); db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(id)}, ${q(email)})`); return id; };
const tag = () => randomUUID().slice(0, 8);
const limit = (who, meter, window, micro) => db.sql(`INSERT INTO public.user_spend_limit(user_id, meter, "window", limit_micro_cny) VALUES (${q(who)}, ${q(meter)}, ${q(window)}, ${micro}) ON CONFLICT (user_id, meter) DO UPDATE SET "window" = EXCLUDED."window", limit_micro_cny = EXCLUDED.limit_micro_cny`);
const ZERO = { candidates: 0, settled: 0, settled_micro_cny: 0, released: 0, released_micro_cny: 0, released_unevidenced: 0, released_unevidenced_micro_cny: 0,
  unknown: 0, unknown_oldest_hours: null, young: 0, busy: 0, mismatch: 0, ambiguous: 0, failed: 0, truncated: false };
const counts = r => { const { ok: okFlag, checked_at, ...rest } = r; assert.equal(okFlag, true); assert.ok(Date.parse(checked_at) > 0); return rest; };
const status = (who, meter) => service(`SELECT public.spend_status(${q(who)}, ${q(meter)})`);

/** A reservation through the real spend_reserve; `hours` back-dates it. Returns { rid, call }. */
function reserve(who, meter, { bound = 1000, attemptNo = 1, hours = 0, call = randomUUID() } = {}) {
  const r = service(`SELECT public.spend_reserve(${q(who)}, ${q(meter)}, ${bound}, ${q(call)}, ${attemptNo})`);
  eq(r.ok, true, `reserve ${meter}`);
  if (hours) db.sql(`UPDATE public.user_spend_ledger SET created_at = now() - make_interval(hours => ${hours}) WHERE reservation_id = ${q(r.reservation_id)}`);
  return { rid: r.reservation_id, call };
}
/** A usage row through the real llm_usage_record RPC (the same path the application uses). */
function usage(call, { attempt = 0, task = 'translate', who = null, cost = null, cls = null } = {}) {
  const tokens = cost == null ? null : 10;
  const row = { call_id: call, attempt, task, config_version: 1, provider_id: 'openai', model: 'm', response_model: null, ok: cls == null, error_class: cls,
    input_tokens: tokens, output_tokens: tokens == null ? null : 0, unit_price_input: 1, unit_price_output: 1, price_version: 1, cost_micro_cny: cost, latency_ms: 5, user_id: who };
  eq(service(`SELECT public.llm_usage_record(${qj([row])})`).inserted, 1, 'usage recorded');
}
const mk = (who, usageOpts, resOpts = {}, meter = 'llm_text') => { const r = reserve(who, meter, resOpts); if (usageOpts) usage(r.call, { who, ...usageOpts }); return r; };

try {
  const A = addUser(`a-${tag()}@synthetic.test`), B = addUser(`b-${tag()}@synthetic.test`), C = addUser(`c-${tag()}@synthetic.test`);
  for (const who of [A, B]) { limit(who, 'llm_text', 'day', 50 * M); limit(who, 'embedding', 'day', 10 * M); limit(who, 'brain_analysis', 'total', 50 * M); }
  limit(C, 'llm_text', 'total', 1000);

  // ── 0. Grants, wrapper, helper ─────────────────────────────────────────────────────────────────────
  eq(db.sql(`SELECT account_erase_private.wrapped_pair_ok('public.llm_spend_reconcile(uuid)'::regprocedure)`), 't', 'wrapped pair installed');
  fails(() => db.asUser(A, 'authenticated', `SELECT public.llm_spend_reconcile(${q(A)})`), /permission denied/, 'authenticated cannot reconcile');
  fails(() => db.asUser(null, 'anon', `SELECT public.llm_spend_reconcile(${q(A)})`), /permission denied/, 'anon cannot reconcile');
  fails(() => db.asUser(null, 'service_role', `SELECT account_erase_inner.llm_spend_reconcile(${q(A)})`), /permission denied/, 'inner implementation not callable');
  fails(() => db.asUser(null, 'service_role', `SELECT public.llm_spend_reconcile(NULL)`), /INVALID_INPUT/, 'null user refused');
  fails(() => db.asUser(A, 'authenticated', `SELECT public.llm_spend_reconcile_users()`), /permission denied/, 'authenticated cannot list users');
  fails(() => db.asUser(null, 'anon', `SELECT public.llm_spend_reconcile_users()`), /permission denied/, 'anon cannot list users');
  for (const role of ['public', 'anon', 'authenticated', 'service_role']) {
    eq(db.sql(`SELECT has_function_privilege(${q(role)}, 'llm_private.llm_reconcile_scan(uuid,uuid)', 'EXECUTE')`), 'f', `${role} cannot execute the scan helper`);
  }
  eq(counts(reconcile(A)), ZERO, 'nothing to reconcile yet');
  eq(counts(reconcile(randomUUID())), ZERO, 'an unknown user is all zeros, not an error');
  eq(users().filter(u => [A, B, C].includes(u)), [], 'nobody has an outstanding reservation yet');

  // ── L1. priced usage settles at the recorded cost (the retry #162 deferred) ────────────────────────
  const l1 = mk(A, { cost: 120 });
  eq(ledger(l1.rid).state, 'reserved', 'fixture: usage written, settlement lost');
  eq(users().includes(A), true, 'listed');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, settled: 1, settled_micro_cny: 120 }, 'L1 settles');
  eq([ledger(l1.rid).state, ledger(l1.rid).settled_micro_cny], ['settled', 120], 'ledger settled');
  eq(counts(reconcile(A)), ZERO, 'idempotent');
  eq(users().includes(A), false, 'no longer listed');
  // embedding meter: task embed
  const l1e = mk(A, { task: 'embed', cost: 7 }, {}, 'embedding');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, settled: 1, settled_micro_cny: 7 }, 'embedding settles');
  eq(ledger(l1e.rid).state, 'settled', 'embedding ledger settled');
  // cost above the bound books at actual (overrun)
  const l1o = mk(A, { cost: 1500 }, { bound: 1000 });
  eq(counts(reconcile(A)).settled, 1, 'overrun settles');
  eq([ledger(l1o.rid).state, ledger(l1o.rid).settled_micro_cny], ['overrun', 1500], 'booked at actual');
  // key: usage.attempt = attempt_no - 1
  const k2 = reserve(A, 'llm_text', { attemptNo: 2 });
  usage(k2.call, { who: A, attempt: 0, cost: 33 });   // belongs to attempt_no 1, not 2
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, young: 1 }, 'attempt 0 evidence does not settle attempt_no 2');
  usage(k2.call, { who: A, attempt: 1, cost: 34 });
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, settled: 1, settled_micro_cny: 34 }, 'attempt 1 evidence does');
  // mixes
  const mixA = mk(A, { cost: 50 }); usage(mixA.call, { who: A, cls: 'auth' });
  const mixB = mk(A, { cost: 60 }); usage(mixB.call, { who: A, cost: null, cls: 'timeout' });
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, settled: 2, settled_micro_cny: 110 }, 'priced + unbilled and priced + NULL mixes settle at the single priced cost');
  eq([ledger(mixA.rid).settled_micro_cny, ledger(mixB.rid).settled_micro_cny], [50, 60], 'amounts');
  // a replayed settle from the client at the same amount is a no-op
  eq(service(`SELECT public.spend_settle(${q(l1.rid)}, 120)`).replayed, true, 'client settle after the reconciler is a replay');
  // client settled first → nothing for the reconciler
  const client = mk(A, { cost: 9 });
  eq(service(`SELECT public.spend_settle(${q(client.rid)}, 9)`).ok, true, 'client settles');
  eq(counts(reconcile(A)), ZERO, 'nothing left');
  // L6 ambiguous
  const amb = mk(A, { cost: 10 }); usage(amb.call, { who: A, cost: 11 });
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, ambiguous: 1 }, 'two different priced costs are ambiguous');
  eq(ledger(amb.rid).state, 'reserved', 'kept');
  db.sql(`UPDATE public.user_spend_ledger SET state = 'released', settled_at = now() WHERE reservation_id = ${q(amb.rid)}`);

  // ── L2. provably unbilled releases at once, whatever the age ──────────────────────────────────────
  const auth = mk(A, { cls: 'auth' }), bad = mk(A, { cls: 'bad_request' }, {}, 'llm_text');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, released: 2, released_micro_cny: 2000 }, 'auth / bad_request with no cost release (not counted as unevidenced)');
  eq([ledger(auth.rid).state, ledger(bad.rid).state], ['released', 'released'], 'released');

  // ── L5. ambiguous failure evidence is kept, reported, never aged out ──────────────────────────────
  const unk = mk(A, { cls: 'timeout' });
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, unknown: 1, unknown_oldest_hours: 0 }, 'timeout without cost is unknown');
  db.sql(`UPDATE public.user_spend_ledger SET created_at = created_at - interval '30 hours' WHERE reservation_id = ${q(unk.rid)}`);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, unknown: 1, unknown_oldest_hours: 30 }, 'kept after 30 h, age reported');
  db.sql(`UPDATE public.user_spend_ledger SET created_at = created_at - interval '400 days' WHERE reservation_id = ${q(unk.rid)}`);
  eq(counts(reconcile(A)).unknown, 1, 'still unknown after 400 days');
  const unkMix = mk(A, { cls: 'auth' }); usage(unkMix.call, { who: A, cls: 'timeout' });
  eq(counts(reconcile(A)).unknown, 2, 'auth + timeout rows: not all provably unbilled → unknown');
  // usage retention keeps the evidence of a reserved row (r1 P2-1) and still trims everything else
  db.sql(`UPDATE llm_private.usage SET at = now() - interval '181 days' WHERE call_id IN (${q(unk.call)}, ${q(unkMix.call)})`);
  const stale = randomUUID();
  db.sql(`INSERT INTO llm_private.usage(at, call_id, attempt, task, config_version, provider_id, model, ok, price_version, latency_ms) VALUES (now() - interval '200 days', ${q(stale)}, 0, 'translate', 1, 'openai', 'm', true, 1, 1)`);
  db.sql(`INSERT INTO llm_private.test_reservation(actor, at) VALUES (${q(A)}, now() - interval '3 days')`);
  const ret = service(`SELECT public.llm_usage_retention()`);
  eq([ret.ok, ret.usage_deleted >= 1, ret.reservations_deleted >= 1], [true, true, true], 'retention still trims old usage and test reservations');
  eq(db.sql(`SELECT count(*) FROM llm_private.usage WHERE call_id = ${q(stale)}`), '0', 'unreferenced old usage deleted');
  eq(db.sql(`SELECT count(*) FROM llm_private.usage WHERE call_id IN (${q(unk.call)}, ${q(unkMix.call)})`), '3', 'evidence of reserved rows survives retention');
  eq(counts(reconcile(A)).unknown, 2, 'so unknown does not decay into a waiver');
  for (const x of [unk, unkMix]) service(`SELECT public.spend_release(${q(x.rid)})`);
  eq(service(`SELECT public.llm_usage_retention()`).usage_deleted >= 3, true, 'once the reservation is closed its old usage is trimmed');
  eq(db.sql(`SELECT has_function_privilege('anon','public.llm_usage_retention()','EXECUTE') OR has_function_privilege('authenticated','public.llm_usage_retention()','EXECUTE') OR has_function_privilege('public','public.llm_usage_retention()','EXECUTE')`), 'f', 'retention is not callable by API roles');
  eq(db.sql(`SELECT has_function_privilege('service_role','public.llm_usage_retention()','EXECUTE')`), 't', 'retention stays callable by service_role');
  eq(db.json(`SELECT jsonb_build_object('definer', prosecdef, 'config', proconfig, 'volatility', provolatile) FROM pg_proc WHERE oid = 'public.llm_usage_retention()'::regprocedure`), { definer: true, config: ['search_path=""'], volatility: 'v' }, 'retention keeps its attributes');

  // ── L3/L4. no trace at all: young is kept, older than 24 h is a reported waiver ─────────────────────
  const young = mk(A, null, { hours: 23, bound: 700 });
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, young: 1 }, 'L4 23 h without usage is young');
  const usedBefore = status(A, 'llm_text').used;
  db.sql(`UPDATE public.user_spend_ledger SET created_at = now() - interval '25 hours' WHERE reservation_id = ${q(young.rid)}`);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, released: 1, released_micro_cny: 700, released_unevidenced: 1, released_unevidenced_micro_cny: 700 }, 'L3 releases and reports the waiver');
  eq(ledger(young.rid).state, 'released', 'ledger released');
  eq(status(A, 'llm_text').used, usedBefore, '`used` is unchanged by a release');
  // a day-window row of an earlier UTC day
  const yday = mk(A, null, { hours: 30 });
  db.sql(`UPDATE public.user_spend_ledger SET window_start = window_start - 1 WHERE reservation_id = ${q(yday.rid)}`);
  eq(counts(reconcile(A)).released_unevidenced, 1, 'earlier-day row released too');
  // total window: releasing reopens the budget (the waiver's direct effect)
  const t1 = reserve(C, 'llm_text', { bound: 900, hours: 26 });
  eq(service(`SELECT public.spend_reserve(${q(C)}, 'llm_text', 200, ${q(randomUUID())}, 1)`).code, 'SPEND_LIMIT', 'the stale reservation blocks the total budget');
  eq(counts(reconcile(C)).released_unevidenced, 1, 'waived');
  eq(service(`SELECT public.spend_reserve(${q(C)}, 'llm_text', 200, ${q(randomUUID())}, 1)`).ok, true, 'budget reopened');
  eq(ledger(t1.rid).state, 'released', 'released');
  // late evidence after the waiver changes nothing (accepted, §2.3)
  usage(t1.call, { who: C, cost: 800 });
  eq(counts(reconcile(C)).candidates, 1, 'only the fresh 200 reservation is a candidate');
  eq(ledger(t1.rid).state, 'released', 'released stays released');
  eq(service(`SELECT public.spend_settle(${q(t1.rid)}, 800)`).code, 'SPEND_SETTLE_CONFLICT', 'and the ledger refuses a late settle');

  // ── L7. mismatching evidence is never used ────────────────────────────────────────────────────────
  const mm1 = mk(A, { who: B, cost: 5 });
  const mm2 = mk(A, { task: 'embed', cost: 5 });
  const mm3 = mk(A, { cost: 5 }); db.sql(`UPDATE llm_private.usage SET user_id = NULL WHERE call_id = ${q(mm3.call)}`);
  const mm4 = mk(A, { cost: 5 }); usage(mm4.call, { who: B, cost: 5 });
  const mm5 = mk(A, { task: 'translate', cost: 5 }, {}, 'embedding');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 5, mismatch: 5 }, 'other-user / wrong-task / NULL-user evidence is a mismatch, nothing moves');
  eq([mm1, mm2, mm3, mm4, mm5].map(x => ledger(x.rid).state), Array(5).fill('reserved'), 'untouched');
  for (const x of [mm1, mm2, mm3, mm4, mm5]) service(`SELECT public.spend_release(${q(x.rid)})`);

  // ── Tenant isolation, other meters ────────────────────────────────────────────────────────────────
  const isoA = mk(A, { cost: 21 }), isoB = mk(B, { cost: 22 });
  eq(counts(reconcile(B)), { ...ZERO, candidates: 1, settled: 1, settled_micro_cny: 22 }, 'B reconciles only B\'s reservation');
  eq([ledger(isoA.rid).state, ledger(isoB.rid).state], ['reserved', 'settled'], 'A untouched by B\'s run');
  eq(counts(reconcile(A)).settled_micro_cny, 21, 'A settles its own');
  const brain = reserve(A, 'brain_analysis', { bound: 5000, hours: 100 });
  eq(users().includes(A), false, 'a user with only a brain_analysis reservation is not listed');
  eq(counts(reconcile(A)), ZERO, 'brain_analysis is never touched, however old');
  eq(ledger(brain.rid).state, 'reserved', 'still reserved');
  service(`SELECT public.spend_release(${q(brain.rid)})`);

  // ── No limit row needed ───────────────────────────────────────────────────────────────────────────
  const nl = mk(A, { cost: 3 });
  db.sql(`DELETE FROM public.user_spend_limit WHERE user_id = ${q(A)}`);
  eq(users().includes(A), true, 'listed without limit rows');
  eq(counts(reconcile(A)).settled, 1, 'reconciled without limit rows');
  eq(ledger(nl.rid).state, 'settled', 'settled');
  for (const [meter, window, micro] of [['llm_text', 'day', 50 * M], ['embedding', 'day', 10 * M], ['brain_analysis', 'total', 50 * M]]) limit(A, meter, window, micro);

  // ── L11. kept rows neither starve nor get locked; the write budget is 1000 ────────────────────────
  db.sql(`INSERT INTO public.user_spend_ledger(user_id, meter, request_id, attempt_no, reserved_micro_cny, state, window_start, created_at)
          SELECT ${q(A)}, 'llm_text', gen_random_uuid(), 1, 10, 'reserved', current_date, now() - interval '40 days' - g * interval '1 second' FROM generate_series(1, 3000) g`);
  db.sql(`INSERT INTO llm_private.usage(call_id, attempt, task, config_version, provider_id, model, ok, error_class, price_version, latency_ms, user_id)
          SELECT request_id, 0, 'translate', 1, 'openai', 'm', false, 'timeout', 1, 1, user_id FROM public.user_spend_ledger WHERE user_id = ${q(A)} AND state = 'reserved' AND reserved_micro_cny = 10`);
  const tail = mk(A, null, { hours: 30, bound: 77 });       // newer than all 3000 kept rows
  const holding = svcTx(`SELECT public.llm_spend_reconcile(${q(A)})`);
  await sleep(800);
  const keptIds = db.sql(`SELECT string_agg(quote_literal(reservation_id::text), ',') FROM public.user_spend_ledger WHERE user_id = ${q(A)} AND reserved_micro_cny = 10 AND state = 'reserved'`);
  eq(db.sql(`SELECT count(*) FROM (SELECT 1 FROM public.user_spend_ledger WHERE reservation_id::text IN (${keptIds}) FOR UPDATE NOWAIT) x`), '3000', 'while the reconciler\'s transaction is open, all 3000 kept rows are lockable (never locked)');
  await holding;
  eq(ledger(tail.rid).state, 'released', 'the actionable row behind 3000 kept rows was processed');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 3000, unknown: 3000, unknown_oldest_hours: 960 }, 'kept rows are only counted');
  db.sql(`DELETE FROM llm_private.usage WHERE call_id IN (SELECT request_id FROM public.user_spend_ledger WHERE user_id = ${q(A)} AND reserved_micro_cny = 10)`);
  db.sql(`UPDATE public.user_spend_ledger SET state = 'released', settled_at = now() WHERE user_id = ${q(A)} AND reserved_micro_cny = 10`);
  // write budget: 1005 old unevidenced rows
  db.sql(`INSERT INTO public.user_spend_ledger(user_id, meter, request_id, attempt_no, reserved_micro_cny, state, window_start, created_at)
          SELECT ${q(A)}, 'embedding', gen_random_uuid(), 1, 11, 'reserved', current_date, now() - interval '30 hours' + g * interval '1 second' FROM generate_series(1, 1005) g`);
  let r = counts(reconcile(A));
  eq([r.released, r.released_unevidenced, r.truncated, r.candidates], [1000, 1000, true, 1005], 'first run stops at the 1000 write budget');
  r = counts(reconcile(A));
  eq([r.released, r.truncated, r.candidates], [5, false, 5], 'second run finishes the rest');

  // the iteration budget counts busy rows too: the first 1000 actionable rows held elsewhere → nothing else is locked
  db.sql(`INSERT INTO public.user_spend_ledger(user_id, meter, request_id, attempt_no, reserved_micro_cny, state, window_start, created_at)
          SELECT ${q(A)}, 'embedding', gen_random_uuid(), 1, 12, 'reserved', current_date, now() - interval '30 hours' + g * interval '1 second' FROM generate_series(1, 1002) g`);
  const allBusy = detachedSql(`BEGIN; SELECT count(*) FROM (SELECT 1 FROM public.user_spend_ledger WHERE user_id = ${q(A)} AND reserved_micro_cny = 12 AND state = 'reserved' ORDER BY created_at, reservation_id LIMIT 1000 FOR UPDATE) x; SELECT pg_sleep(3); COMMIT;`);
  await sleep(800);
  r = counts(reconcile(A));
  eq([r.busy, r.released, r.truncated, r.candidates], [1000, 0, true, 1002], 'a budget spent on busy rows leaves the 1001st unlocked and unprocessed');
  await allBusy;
  r = counts(reconcile(A));
  eq([r.released, r.truncated], [1000, true], 'next run: the full budget again');
  r = counts(reconcile(A));
  eq([r.released, r.truncated], [2, false], 'and the tail');

  // ── Locking: busy is exact; races with the client's settle ───────────────────────────────────────
  const b1 = mk(A, { cost: 14 }), b2 = mk(A, { cost: 15 });
  const holder = detachedSql(`BEGIN; SELECT 1 FROM public.user_spend_ledger WHERE reservation_id = ${q(b1.rid)} FOR UPDATE; SELECT pg_sleep(3); COMMIT;`);
  await sleep(800);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 2, settled: 1, settled_micro_cny: 15, busy: 1 }, 'the row another transaction holds is busy, the other settles');
  eq([ledger(b1.rid).state, ledger(b2.rid).state], ['reserved', 'settled'], 'busy row untouched');
  await holder;
  eq(counts(reconcile(A)).settled_micro_cny, 14, 'picked up next run');
  // (a) client settle in flight (row locked, settled, uncommitted) → busy; exactly one settlement
  const r1 = mk(A, { cost: 40 });
  const inflight = svcTx(`SELECT public.spend_settle(${q(r1.rid)}, 40)`);
  await sleep(800);
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, busy: 1 }, 'the client\'s uncommitted settle makes it busy');
  await inflight;
  eq([ledger(r1.rid).state, ledger(r1.rid).settled_micro_cny], ['settled', 40], 'settled once');
  eq(counts(reconcile(A)), ZERO, 'nothing for the reconciler');
  // (b) reconciler in flight → the client waits, then replays; lock_timeout when it waits too long
  const r2 = mk(A, { cost: 41 });
  const reconciling = svcTx(`SELECT public.llm_spend_reconcile(${q(A)})`);
  await sleep(800);
  const [waited, replay] = await timed(detachedSql(db.as(null, 'service_role', `SELECT public.spend_settle(${q(r2.rid)}, 41)`)));
  await reconciling;
  ok(waited >= 1000, `the client's settle waited for the reconciler's lock (${waited} ms), no deadlock`);
  eq(JSON.parse(replay.stdout.trim()).replayed, true, 'and replayed the same amount');
  const r3 = mk(A, null, { hours: 30, bound: 88 });
  const long = detachedSql(db.as(null, 'service_role', `BEGIN; SELECT public.llm_spend_reconcile(${q(A)}); SELECT pg_sleep(3.5); COMMIT;`));
  await sleep(800);
  let timeoutError = null;
  try { await detachedSql(db.as(null, 'service_role', `SELECT public.spend_settle(${q(r3.rid)}, 5)`)); } catch (e) { timeoutError = e; }
  await long;
  ok(timeoutError && /lock timeout|lock_timeout|55P03/i.test(String(timeoutError.stderr || timeoutError.message)), 'a client waiting longer than its 2 s lock_timeout fails; the books stay as the reconciler left them');
  eq(ledger(r3.rid).state, 'released', 'released by the reconciler');
  // lock-time reclassification uses the single-row mode of the same helper: it must agree with the list mode
  const r4 = mk(A, null, { hours: 30, bound: 90 });
  const act = rid => db.json(`SELECT to_jsonb(s) - 'created_at' FROM llm_private.llm_reconcile_scan(${q(A)}, ${q(rid)}) s`);
  const actList = rid => db.json(`SELECT to_jsonb(s) - 'created_at' FROM llm_private.llm_reconcile_scan(${q(A)}) s WHERE s.reservation_id = ${q(rid)}`);
  eq(act(r4.rid), { reservation_id: r4.rid, reserved_micro_cny: 90, action: 'release_old', cost: null }, 'single-row mode: no trace and old → release_old');
  eq(act(r4.rid), actList(r4.rid), 'single-row and list mode agree (no evidence)');
  usage(r4.call, { who: A, cost: 12 });
  eq(act(r4.rid), { reservation_id: r4.rid, reserved_micro_cny: 90, action: 'settle', cost: 12 }, 'evidence that arrives later wins over the age rule');
  eq(act(r4.rid), actList(r4.rid), 'single-row and list mode agree (evidence)');
  eq(db.json(`SELECT to_jsonb(s) FROM llm_private.llm_reconcile_scan(${q(B)}, ${q(r4.rid)}) s`), null, 'another user\'s scan never returns the row');
  eq(counts(reconcile(A)), { ...ZERO, candidates: 1, settled: 1, settled_micro_cny: 12 }, 'settled at the evidence');
  eq([ledger(r4.rid).state, ledger(r4.rid).settled_micro_cny], ['settled', 12], 'ledger');

  // ── Deletion hold ─────────────────────────────────────────────────────────────────────────────────
  const keptByHold = mk(A, { cls: 'timeout' });   // stays reserved (unknown), so the list keeps naming the user
  const hold = svcTx(`SELECT public.llm_spend_reconcile(${q(A)})`);
  await sleep(800);
  const [erasing] = await timed(detachedSql(`BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('account-erase:' || ${q(A)}, 0)); INSERT INTO public.user_deletion(user_id, requested_by, step, brain_state) VALUES (${q(A)}, ${q(B)}, 'fenced', 'never_enrolled'); COMMIT;`));
  await hold;
  ok(erasing >= 1000, `the erase's exclusive lock waited for the reconciler (${erasing} ms)`);
  fails(() => db.asUser(null, 'service_role', `SELECT public.llm_spend_reconcile(${q(A)})`), /ACCOUNT_DELETION_PENDING/, 'deletion hold refuses');
  eq(users().includes(A), true, 'the list still names the user; the route counts the refusal as deleting');
  const bb = mk(B, { cost: 2 });
  eq(counts(reconcile(B)).settled, 1, 'B is unaffected');
  eq(ledger(bb.rid).state, 'settled', 'B settled');
  db.sql(`DELETE FROM public.user_deletion WHERE user_id = ${q(A)}`);
  eq(counts(reconcile(A)).unknown, 1, 'answers again once the deletion record is gone');
  service(`SELECT public.spend_release(${q(keptByHold.rid)})`);

  // ── Shape: counts and amounts only ────────────────────────────────────────────────────────────────
  const shape = reconcile(A);
  eq(Object.keys(shape).sort().join(','), 'ambiguous,busy,candidates,checked_at,failed,mismatch,ok,released,released_micro_cny,released_unevidenced,released_unevidenced_micro_cny,settled,settled_micro_cny,truncated,unknown,unknown_oldest_hours,young', 'exact keys');
  ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(JSON.stringify(shape)), 'no uuid in the result');

  // ── Replay, rollback, re-apply ────────────────────────────────────────────────────────────────────
  const before = db.sql(`SELECT count(*) FROM account_erase_private.wrapped`);
  db.sql(migration);
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped`), before, 'idempotent re-apply');
  eq(counts(reconcile(A)).candidates, 0, 'still answers after re-apply');
  const unkAgain = mk(A, { cls: 'timeout' });
  db.sql(`UPDATE llm_private.usage SET at = now() - interval '181 days' WHERE call_id = ${q(unkAgain.call)}`);
  db.sql(rollback);
  eq(db.sql(`SELECT to_regprocedure('public.llm_spend_reconcile(uuid)') IS NULL AND to_regprocedure('account_erase_inner.llm_spend_reconcile(uuid)') IS NULL AND to_regprocedure('public.llm_spend_reconcile_users()') IS NULL AND to_regprocedure('llm_private.llm_reconcile_scan(uuid,uuid)') IS NULL AND to_regclass('llm_private.usage_call') IS NULL`), 't', 'rollback removes the functions, the helper and the index');
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped w WHERE w.public_fn::text LIKE '%llm_spend_reconcile%'`), '0', 'wrapper record gone');
  eq(db.json(`SELECT jsonb_build_object('definer', prosecdef, 'config', proconfig, 'anon', has_function_privilege('anon', oid, 'EXECUTE'), 'auth', has_function_privilege('authenticated', oid, 'EXECUTE'), 'service', has_function_privilege('service_role', oid, 'EXECUTE')) FROM pg_proc WHERE oid = 'public.llm_usage_retention()'::regprocedure`),
    { definer: true, config: ['search_path=""'], anon: false, auth: false, service: true }, 'the original retention function is back with its attributes and grants');
  service(`SELECT public.llm_usage_retention()`);
  eq(db.sql(`SELECT count(*) FROM llm_private.usage WHERE call_id = ${q(unkAgain.call)}`), '0', 'after rollback the old retention deletes it again');
  db.sql(migration);
  eq(db.sql(`SELECT account_erase_private.wrapped_pair_ok('public.llm_spend_reconcile(uuid)'::regprocedure)`), 't', 'migration applies again after rollback');
  const unkProtected = mk(A, { cls: 'timeout' });
  db.sql(`UPDATE llm_private.usage SET at = now() - interval '181 days' WHERE call_id = ${q(unkProtected.call)}`);
  service(`SELECT public.llm_usage_retention()`);
  eq(db.sql(`SELECT count(*) FROM llm_private.usage WHERE call_id = ${q(unkProtected.call)}`), '1', 'and the retention guard is back');
  eq(counts(reconcile(A)).unknown, 1, 'answers');

  console.log(`PASS: llm_spend_reconcile ${passed} checks — grants and wrapper, L1 priced settles (+overrun, mixes, key), L2 unbilled release, L3/L4 24 h waiver, L5 unknown + retention guard, L6 ambiguous, L7 mismatch, isolation, brain_analysis untouched, bounded locking and write budget, races and lock_timeout, deletion hold, shape, replay and rollback`);
} finally {
  db.drop();
}
