#!/usr/bin/env node
// Second-user Phase 3 P3-e: Brain reading loop + policy multi-tenancy, PostgreSQL gates
// (docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md §6).
//   node apps/web/scripts/test-brain-reading-tenancy-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (trust-boundary
// harness). The database is built WITHOUT 20261022140000, seeded with the owner's pre-migration Brain state,
// then upgraded, so the "existing data" path is the real one.
// Covers: upgrade with existing data (A's rows unchanged), back-fill + B's first use via brain_tenant_init
// (invite trigger, direct call, lazy), shape + deletion-hold wrappers + registry, every policy/learning RPC action
// over the four actor/user combinations (A->A, A->B, B->B, B->A) plus an unrelated user, the scheduler
// capabilities (policy_control only cannot evaluate, evaluate out of scope, revoked), a real scheduler principal
// writing a pause receipt through the policy_operation foreign keys, audit rows, replay/actor conflict,
// per-user runtime generation / epoch reset / daily health, deletion registry by user_id, idempotent
// re-application, rollback and re-application after rollback.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { psqlRunner, assertLocalPg, q, qj, errorText } from './trust-boundary/lib/pg.mjs';
import { realMigrationSteps, recordVersion } from './bridge/local-schema.mjs';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const MIGRATION_VERSION = '20261022140000';
const migration = readFileSync(new URL('../../../supabase/migrations/20261022140000_brain_reading_tenancy.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../../supabase/rollbacks/20261022140000_brain_reading_tenancy.sql', import.meta.url), 'utf8');
const A = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';   // owner + admin
const BASE = 'a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02';
const CAND = '3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae';
const MANIFEST = '6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753';
let passed = 0;
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };
const sha = value => createHash('sha256').update(value).digest('hex');

assertLocalPg();
const database = `pa_p3e_${randomUUID().replaceAll('-', '')}`;
const { call, sql } = psqlRunner(database);
const claims = (user, role) => JSON.stringify(user ? { sub: user, role, aud: role } : { role });
const asService = statement => sql(`DO $tb$ BEGIN PERFORM set_config('request.jwt.claims', ${q(claims(null, 'service_role'))}, false); END $tb$; SET ROLE service_role; ${statement}`);
const json = text => (text === '' ? null : JSON.parse(text));
const svc = statement => json(asService(statement));
const rpc = (name, ...args) => svc(`SELECT public.${name}(${args.map(a => (typeof a === 'object' && a !== null ? qj(a) : a === null ? 'null' : q(a))).join(', ')})`);
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};
const addUser = (email, id = randomUUID()) => { sql(`INSERT INTO auth.users(id,email) VALUES (${q(id)}, ${q(email)})`); return id; };
const policyOf = id => json(sql(`SELECT to_jsonb(p) FROM brain_reading_private.policy p WHERE user_id = ${q(id)}`));
const configOf = id => json(sql(`SELECT to_jsonb(c) FROM brain_reading_private.learning_config c WHERE user_id = ${q(id)}`));
const opsOf = (user, where = 'true') => json(sql(`SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.created_at, o.id), '[]') FROM brain_reading_private.policy_operation o WHERE o.user_id = ${q(user)} AND ${where}`));
const auditOf = (event, user) => Number(sql(`SELECT count(*) FROM public.audit_log WHERE event = ${q(event)} AND payload->>'user_id' = ${q(user)}`));
const policyAccess = (actor, user, action, input) => rpc('brain_policy_access', actor, user, action, input);
const learningAccess = (actor, user, action, input) => rpc('brain_learning_access', actor, user, action, input);
const reading = (user, action, input) => rpc('brain_reading_access', user, action, { runtime_generation: 1, manifest_hash: MANIFEST, ...input });

call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`);
try {
  // ── 0. chain without P3-e, seeded with the owner's single-tenant state ────────────────────────────
  for (const step of await realMigrationSteps(repoRoot)) {
    if (step.version === MIGRATION_VERSION) continue;
    sql(step.sql.replaceAll('alter database postgres set', `alter database ${database} set`));
    if (step.version) sql(recordVersion(step.version));
  }
  ok(sql(`SELECT count(*) FROM information_schema.columns WHERE table_schema='brain_reading_private' AND table_name='policy' AND column_name='singleton'`) === '1', 'pre-state: policy is the singleton');
  const B1 = addUser('b1-existing@synthetic.test');      // holds brain_reading before the migration
  sql(`INSERT INTO public.feature_grant(user_id, feature, granted_by) VALUES (${q(B1)}, 'brain_reading', ${q(A)})`);
  // The owner's real pre-migration state: enrolled operator, learning on, a recommendation receipt.
  sql(`UPDATE brain_reading_private.policy SET operator_id=${q(A)}, enabled=true, traffic_class='personal', generation=7, artifact=${q(CAND)}, last_good=${q(BASE)}, runtime_generation=3`);
  sql(`UPDATE brain_reading_private.learning_config SET enabled=true, disabled_reason=NULL`);
  const oldOp = randomUUID();
  const oldReceipt = { ok: true, request_id: oldOp, decision: 'hold', applied: false, criteria_version: 'explicit-outcomes/1', stats: {} };
  sql(`INSERT INTO brain_reading_private.policy_operation(actor, runtime_generation, id, request, receipt) VALUES (${q(A)}, 3, ${q(oldOp)}, '{"k":1}', ${qj(oldReceipt)})`);
  const before = {
    policy: json(sql(`SELECT to_jsonb(p) - 'singleton' - 'operator_id' FROM brain_reading_private.policy p`)),
    config: json(sql(`SELECT to_jsonb(c) - 'singleton' FROM brain_reading_private.learning_config c`)),
    ops: json(sql(`SELECT jsonb_agg(to_jsonb(o) - 'actor' ORDER BY o.id) FROM brain_reading_private.policy_operation o`)),
  };

  // ── 1. upgrade ────────────────────────────────────────────────────────────────────────────────────
  sql(migration);
  sql(recordVersion(MIGRATION_VERSION));
  eq(sql(`SELECT string_agg(a.attname, ',' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid='brain_reading_private.policy'::regclass AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('singleton','operator_id','user_id')`), 'user_id', 'policy: user_id replaces singleton/operator_id');
  eq(sql(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='brain_reading_private.policy'::regclass AND contype='p'`), 'PRIMARY KEY (user_id)', 'policy primary key');
  eq(sql(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='brain_reading_private.learning_config'::regclass AND contype='p'`), 'PRIMARY KEY (user_id)', 'learning_config primary key');
  eq(sql(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='brain_reading_private.policy_operation'::regclass AND contype='p'`), 'PRIMARY KEY (user_id, runtime_generation, id)', 'policy_operation primary key');
  ok(sql(`SELECT indexdef FROM pg_indexes WHERE schemaname='brain_reading_private' AND indexname='policy_operation_actor_target_id'`).includes('COALESCE(actor_user, actor_principal), user_id, runtime_generation, id'), 'unique actor/target/generation/id index');
  eq(sql(`SELECT attgenerated FROM pg_attribute WHERE attrelid='brain_reading_private.policy_operation'::regclass AND attname='actor_kind'`), 's', 'actor_kind is a stored generated column');
  eq(json(sql(`SELECT to_jsonb(p) - 'user_id' FROM brain_reading_private.policy p WHERE user_id=${q(A)}`)), before.policy, 'A: policy row carried over unchanged (generation, artifact, enabled, generations)');
  eq(json(sql(`SELECT to_jsonb(c) - 'user_id' FROM brain_reading_private.learning_config c WHERE user_id=${q(A)}`)), before.config, 'A: learning_config carried over unchanged');
  const afterOps = json(sql(`SELECT jsonb_agg(to_jsonb(o) - 'actor_user' - 'actor_principal' - 'actor_kind' - 'user_id' ORDER BY o.id) FROM brain_reading_private.policy_operation o`));
  eq(afterOps, before.ops, 'A: policy_operation rows carried over unchanged');
  eq(json(sql(`SELECT jsonb_build_array(actor_user, actor_principal, actor_kind, user_id) FROM brain_reading_private.policy_operation WHERE id=${q(oldOp)}`)), [A, null, 'user', A], 'old operation: actor_user = target = A');
  eq(Number(sql(`SELECT count(*) FROM brain_reading_private.policy`)), 2, 'A + back-filled B1 only');
  eq(policyOf(B1) && [policyOf(B1).enabled, policyOf(B1).generation, policyOf(B1).runtime_generation, policyOf(B1).artifact, policyOf(B1).traffic_class], [false, 1, 1, BASE, null], 'B1 (existing brain_reading holder) back-filled with disabled defaults');
  eq(configOf(B1), { user_id: B1, enabled: false, disabled_reason: 'default_off' }, 'B1 learning_config default off');
  ok(sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('brain_policy_access','brain_learning_access') AND pronargs=3`) === '0', 'no 3-argument overloads left (public or inner)');
  eq(sql(`SELECT count(*) FROM account_erase_private.wrapped WHERE public_fn::text LIKE 'brain_policy_access%' OR public_fn::text LIKE 'brain_learning_access%' OR public_fn::text LIKE 'brain_tenant_init%'`), '3', 'three wrapper rows');
  for (const fn of ['public.brain_policy_access(uuid,uuid,text,jsonb)', 'public.brain_learning_access(uuid,uuid,text,jsonb)', 'public.brain_tenant_init(uuid)', 'public.brain_daily_health(uuid)', 'public.brain_reading_access(uuid,text,jsonb)']) {
    ok(sql(`SELECT account_erase_private.wrapped_pair_ok(${q(fn)}::regprocedure)`) === 't', `${fn}: behind the P6-a deletion-hold wrapper`);
    eq(sql(`SELECT has_function_privilege('service_role', ${q(fn)}, 'EXECUTE')::text || has_function_privilege('authenticated', ${q(fn)}, 'EXECUTE')::text || has_function_privilege('anon', ${q(fn)}, 'EXECUTE')::text`), 'truefalsefalse', `${fn}: service_role only`);
  }
  for (const fn of ['brain_reading_private.brain_principal_can(uuid,text,uuid)', 'brain_reading_private.authorize(uuid,uuid,text)', 'brain_reading_private.tenant_init(uuid)', 'brain_reading_private.ensure_tenant(uuid)']) {
    eq(sql(`SELECT has_function_privilege('service_role', ${q(fn)}, 'EXECUTE')::text || has_function_privilege('authenticated', ${q(fn)}, 'EXECUTE')::text`), 'falsefalse', `${fn}: no API role`);
  }
  eq(sql(`SELECT count(*) FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace,'brain_reading_private'::regnamespace,'account_erase_inner'::regnamespace) AND p.prokind='f' AND p.prosrc ~ 'where singleton|operator_id'`), '0', 'no function still reads the singleton or operator_id');

  // ── 2. capabilities column ────────────────────────────────────────────────────────────────────────
  eq(sql(`SELECT column_default FROM information_schema.columns WHERE table_name='service_principal' AND column_name='capabilities'`), "'{}'::text[]", 'capabilities default is empty');
  const principal = (kind, capabilities, users) => {
    const id = randomUUID();
    sql(`INSERT INTO public.service_principal(id, kind, token_hash, tenant_scope, label, capabilities) VALUES (${q(id)}, ${q(kind)}, ${q(sha(id))}, ${qj({ users })}, 'p3e-test', ${q(`{${capabilities.join(',')}}`)})`);
    return id;
  };
  fails(() => sql(`INSERT INTO public.service_principal(kind, token_hash, tenant_scope, capabilities) VALUES ('scheduler', ${q(sha('x'))}, '{}', '{root}')`), /service_principal_capabilities_check/, 'unknown capability refused');

  // ── 3. tenants: invite trigger, direct call, lazy ─────────────────────────────────────────────────
  const B = addUser('b-lazy@synthetic.test');                       // never granted anything: no rows
  eq([policyOf(B), configOf(B)], [null, null], 'a plain account has no Brain rows');
  eq(rpc('brain_tenant_init', B), { ok: true, created: true }, 'brain_tenant_init creates B');
  eq(rpc('brain_tenant_init', B), { ok: true, created: false }, 'and is idempotent');
  eq([policyOf(B).enabled, policyOf(B).generation, configOf(B).enabled], [false, 1, false], 'B defaults: disabled, generation 1, learning off');
  eq(rpc('brain_tenant_init', randomUUID()), { ok: false, code: 'NOT_FOUND' }, 'unknown account has no tenant');
  eq(rpc('brain_tenant_init', A), { ok: true, created: false }, 'A is untouched by tenant init');
  const inviteMail = `invited-${randomUUID().slice(0, 8)}@synthetic.test`;
  eq(rpc('admin_invite_create', A, inviteMail, ['knowledge_reader', 'brain_reading']).ok, true, 'invite with brain_reading');
  const C = addUser(inviteMail);
  ok(policyOf(C) !== null && configOf(C) !== null, 'the invite trigger initialised C on the brain_reading grant');
  const noBrainMail = `plain-${randomUUID().slice(0, 8)}@synthetic.test`;
  eq(rpc('admin_invite_create', A, noBrainMail, ['knowledge_reader']).ok, true, 'invite without brain_reading');
  const P = addUser(noBrainMail);
  eq(policyOf(P), null, 'no brain_reading grant, no tenant rows');
  const lazy = reading(P, 'restore', { epoch: 1 });
  eq(lazy.ok, true, 'reading_access still works for an account without rows');
  ok(policyOf(P) !== null && configOf(P) !== null, 'and creates its defaults lazily');
  // ── 4. the §6 matrix over the four actor/user combinations (+ an unrelated user) ────────────────────
  const U = randomUUID().slice(0, 8);
  const Cu = C;   // unrelated, initialised, non-admin
  for (const [u, rg] of [[A, 3], [B, 1]]) eq(reading(u, 'restore', { epoch: 1, runtime_generation: rg }).ok, true, `account for ${u === A ? 'A' : 'B'}`);
  // Restoring A's account to its runtime generation is itself a reset (purge_learning): re-establish A's learning state.
  sql(`UPDATE brain_reading_private.learning_config SET enabled=true, disabled_reason=NULL WHERE user_id=${q(A)}`);
  sql(`UPDATE brain_reading_private.policy SET traffic_class='synthetic' WHERE user_id IN (${q(A)}, ${q(B)})`);
  const gen = u => policyOf(u).generation, rgOf = u => policyOf(u).runtime_generation;
  const COMBOS = [['A->A (admin, self)', A, A], ['A->B (admin, other)', A, B], ['B->B (self)', B, B], ['B->A (non-admin, other)', B, A], ['C->B (unrelated)', Cu, B]];
  const verdict = r => (r && r.code === 'FORBIDDEN' ? 'forbid' : 'allow');
  const request = () => randomUUID();
  const ACTIONS = {
    'policy status': { run: (a, u) => policyAccess(a, u, 'status', { runtime_generation: rgOf(u) }), allow: [1, 1, 1, 0, 0] },
    'policy activate': { run: (a, u) => policyAccess(a, u, 'activate', { request_id: request(), reason: 'owner_reviewed', actor_kind: 'control_bearer', generation: 99999, runtime_generation: rgOf(u), target: CAND, manifest_hash: MANIFEST }), allow: [1, 1, 0, 0, 0] },
    'policy rollback': { run: (a, u) => policyAccess(a, u, 'rollback', { request_id: request(), reason: 'baseline_recovery', actor_kind: 'control_bearer', generation: 99999, runtime_generation: rgOf(u), manifest_hash: MANIFEST }), allow: [1, 1, 0, 0, 0] },
    'policy shadow_snapshot': { run: (a, u) => policyAccess(a, u, 'shadow_snapshot', { runtime_generation: rgOf(u), epoch: 1, manifest_hash: MANIFEST, budget_minutes: 90 }), allow: [1, 1, 0, 0, 0] },
    'policy shadow_get': { run: (a, u) => policyAccess(a, u, 'shadow_get', { runtime_generation: rgOf(u), epoch: 1, manifest_hash: MANIFEST, budget_minutes: 90, request_id: request(), generation: gen(u) }), allow: [1, 1, 0, 0, 0] },
    'policy shadow_commit': { run: (a, u) => policyAccess(a, u, 'shadow_commit', { runtime_generation: rgOf(u), epoch: 1, manifest_hash: MANIFEST, budget_minutes: 90, request_id: request(), generation: 99999, write_revision: 0, pins: [], metrics: {} }), allow: [1, 1, 0, 0, 0] },
    'learning status': { run: (a, u) => learningAccess(a, u, 'status', { runtime_generation: rgOf(u) }), allow: [1, 1, 1, 0, 0] },
    'learning configure': { run: (a, u) => learningAccess(a, u, 'configure', { request_id: request(), generation: 99999, runtime_generation: rgOf(u), enabled: false }), allow: [1, 1, 0, 0, 0] },
    'learning exposure': { run: (a, u) => learningAccess(a, u, 'exposure', { epoch: 1, runtime_generation: rgOf(u), plan_id: request(), body_hash: 'a'.repeat(64) }), allow: [1, 0, 1, 0, 0] },
    'learning evaluate': { run: (a, u) => learningAccess(a, u, 'evaluate', { request_id: request(), generation: 99999, runtime_generation: rgOf(u), manifest_hash: MANIFEST, bundled_artifacts: [BASE, CAND] }), allow: [1, 1, 0, 0, 0] },
  };
  const snapshotBefore = JSON.stringify([policyOf(A), policyOf(B), opsOf(A), opsOf(B)]);
  for (const [name, def] of Object.entries(ACTIONS)) {
    COMBOS.forEach(([label, actor, user], i) => {
      eq([name, label, verdict(def.run(actor, user))], [name, label, def.allow[i] ? 'allow' : 'forbid'], `${name}: ${label}`);
    });
  }
  eq(JSON.stringify([policyOf(A), policyOf(B), opsOf(A), opsOf(B)]), snapshotBefore, 'the probes above changed nothing (stale generations / forbidden)');
  eq(policyAccess(B, A, 'status', { runtime_generation: 3 }), { ok: false, code: 'FORBIDDEN' }, 'forbidden answers are exactly {ok:false, code:FORBIDDEN}');
  eq(policyAccess(randomUUID(), B, 'status', { runtime_generation: 1 }), { ok: false, code: 'FORBIDDEN' }, 'an actor that is neither a user nor a principal is refused');
  eq(policyAccess(A, randomUUID(), 'status', { runtime_generation: 1 }), { ok: false, code: 'FORBIDDEN' }, 'an unknown target is refused');
  eq(policyAccess(A, B, 'bogus', {}).code, 'INVALID_INPUT', 'unknown policy action');
  eq(learningAccess(A, B, 'bogus', {}).code, 'INVALID_INPUT', 'unknown learning action');

  // ── 5. operator action on another tenant: success, audit, isolation ─────────────────────────────────
  const aBefore = JSON.stringify(policyOf(A));
  const act = request();
  const activated = policyAccess(A, B, 'activate', { request_id: act, reason: 'owner_reviewed', actor_kind: 'owner_session', generation: gen(B), runtime_generation: rgOf(B), target: CAND, manifest_hash: MANIFEST });
  eq([activated.ok, activated.active, activated.generation], [true, CAND, 2], 'A activates the candidate for B');
  eq([policyOf(B).artifact, policyOf(B).generation], [CAND, 2], "B's policy changed");
  eq(JSON.stringify(policyOf(A)), aBefore, "A's policy did not");
  eq(auditOf('brain.policy.activate', B), 1, 'admin-on-other audited, payload.user_id = B');
  eq(sql(`SELECT user_id FROM public.audit_log WHERE event='brain.policy.activate'`), A, 'audit row is attributed to the acting admin');
  eq(policyAccess(A, B, 'activate', { request_id: act, reason: 'owner_reviewed', actor_kind: 'owner_session', generation: 1, runtime_generation: rgOf(B), target: CAND, manifest_hash: MANIFEST }), activated, 'an identical replay returns the stored receipt');
  eq(auditOf('brain.policy.activate', B), 1, 'a replay writes no second audit row');
  eq(policyAccess(A, B, 'activate', { request_id: act, reason: 'owner_reviewed', actor_kind: 'owner_session', generation: 1, runtime_generation: rgOf(B), target: BASE, manifest_hash: MANIFEST }).code, 'EVENT_CONFLICT', 'same id, different request: conflict');
  eq(opsOf(B, `o.id = ${q(act)}`).map(o => [o.actor_user, o.actor_principal, o.actor_kind, o.user_id]), [[A, null, 'user', B]], 'receipt rows the actor and the TARGET separately');
  const rolled = policyAccess(A, B, 'rollback', { request_id: request(), reason: 'baseline_recovery', actor_kind: 'control_bearer', generation: gen(B), runtime_generation: rgOf(B), manifest_hash: MANIFEST });
  eq([rolled.ok, rolled.active, rolled.generation], [true, BASE, 3], 'rollback goes to last_good');

  // Admin on itself uses the admin column (no actor = user dependence) and is audited; self-service is not.
  sql(`UPDATE brain_reading_private.policy SET enabled=true WHERE user_id IN (${q(A)}, ${q(B)})`);
  const pA = policyAccess(A, A, 'pause', { request_id: request(), reason: 'owner_emergency', actor_kind: 'owner_session' });
  eq([pA.ok, pA.enabled, policyOf(A).enabled], [true, false, false], 'A (admin) pauses itself');
  eq(auditOf('brain.policy.pause', A), 1, 'an admin pause is audited even on itself');
  const bAudit = auditOf('brain.policy.pause', B);
  const pB = policyAccess(B, B, 'pause', { request_id: request(), reason: 'owner_emergency', actor_kind: 'user_session' });
  eq([pB.ok, policyOf(B).enabled, policyOf(A).enabled], [true, false, false], 'B pauses its own recommendations');
  eq(auditOf('brain.policy.pause', B), bAudit, 'self-service pause by a non-admin writes no audit row');
  eq(opsOf(B, `o.id = ${q(pB.request_id)}`).map(o => [o.actor_user, o.user_id]), [[B, B]], 'self-service receipt');
  eq(policyAccess(B, B, 'pause', { request_id: request(), reason: 'owner_emergency', actor_kind: 'nope' }).code, 'INVALID_INPUT', 'actor_kind is validated');

  // ── 6. scheduler principals ─────────────────────────────────────────────────────────────────────────
  const ctl = principal('scheduler', ['policy_control'], [A, B]);
  const ev = principal('scheduler', ['evaluate'], [A, B]);
  const none = principal('scheduler', [], [A, B]);
  const worker = principal('brain_worker', ['evaluate', 'policy_control'], [A, B]);
  const gone = principal('scheduler', ['policy_control', 'evaluate'], [A, B]);
  sql(`UPDATE public.service_principal SET revoked_at = now() WHERE id = ${q(gone)}`);
  eq(sql(`SELECT brain_reading_private.brain_principal_can(${q(ctl)}, 'policy_control', ${q(B)})`), 't', 'brain_principal_can: capability + scope');
  eq(sql(`SELECT brain_reading_private.brain_principal_can(${q(ctl)}, 'evaluate', ${q(B)})`), 'f', 'brain_principal_can: capability missing');
  eq(sql(`SELECT brain_reading_private.brain_principal_can(${q(ctl)}, 'policy_control', ${q(Cu)})`), 'f', 'brain_principal_can: user outside tenant_scope');
  eq(sql(`SELECT brain_reading_private.brain_principal_can(${q(gone)}, 'policy_control', ${q(B)})`), 'f', 'brain_principal_can: revoked');
  eq(sql(`SELECT brain_reading_private.brain_principal_can(${q(worker)}, 'evaluate', ${q(B)})`), 'f', 'brain_principal_can: only kind scheduler');
  sql(`UPDATE brain_reading_private.policy SET enabled=true WHERE user_id = ${q(B)}`);
  const sp = request();
  const paused = policyAccess(ctl, B, 'pause', { request_id: sp, reason: 'owner_emergency', actor_kind: 'control_bearer' });
  eq([paused.ok, policyOf(B).enabled], [true, false], 'a real scheduler principal pauses B and the policy_operation foreign keys accept it');
  eq(opsOf(B, `o.id = ${q(sp)}`).map(o => [o.actor_user, o.actor_principal, o.actor_kind, o.user_id]), [[null, ctl, 'service', B]], 'service actor row: actor_principal, actor_kind service, target B');
  eq(auditOf('brain.policy.pause', B) > bAudit, true, 'scheduler pause audited');
  eq(sql(`SELECT user_id FROM public.audit_log WHERE event='brain.policy.pause' AND payload->>'actor_principal' = ${q(ctl)}`), B, 'service audit attributed to the target tenant (no auth user to blame)');
  eq(policyAccess(ctl, B, 'pause', { request_id: sp, reason: 'owner_emergency', actor_kind: 'control_bearer' }), paused, 'scheduler replay of its own request');
  eq(policyAccess(A, B, 'pause', { request_id: sp, reason: 'owner_emergency', actor_kind: 'control_bearer' }).code, 'EVENT_CONFLICT', "another actor cannot replay the scheduler's request id");
  eq(sql(`SELECT count(*) FROM brain_reading_private.policy_operation WHERE id = ${q(sp)}`), '1', 'one row per request id');
  const sched = (p, u) => [
    policyAccess(p, u, 'status', { runtime_generation: rgOf(u) }), policyAccess(p, u, 'activate', { request_id: request(), reason: 'owner_reviewed', actor_kind: 'control_bearer', generation: 1, runtime_generation: rgOf(u), target: CAND, manifest_hash: MANIFEST }),
    policyAccess(p, u, 'shadow_snapshot', { runtime_generation: rgOf(u), epoch: 1, manifest_hash: MANIFEST, budget_minutes: 90 }),
    learningAccess(p, u, 'configure', { request_id: request(), generation: 1, runtime_generation: rgOf(u), enabled: true }), learningAccess(p, u, 'exposure', { epoch: 1, runtime_generation: rgOf(u), plan_id: request(), body_hash: 'a'.repeat(64) }),
  ];
  for (const [label, p] of [['policy_control only', ctl], ['evaluate only', ev], ['no capability', none]]) {
    eq(sched(p, B).map(verdict), ['forbid', 'forbid', 'forbid', 'forbid', 'forbid'], `${label}: no policy status/activate/shadow/configure/exposure`);
  }
  eq(learningAccess(ctl, B, 'evaluate', { request_id: request(), generation: gen(B), runtime_generation: rgOf(B), manifest_hash: MANIFEST, bundled_artifacts: [BASE, CAND] }), { ok: false, code: 'FORBIDDEN' }, 'a scheduler with only policy_control cannot evaluate');
  eq(learningAccess(none, B, 'evaluate', { request_id: request(), generation: gen(B), runtime_generation: rgOf(B), manifest_hash: MANIFEST, bundled_artifacts: [BASE, CAND] }).code, 'FORBIDDEN', 'no capability: no evaluate');
  eq(policyAccess(ev, B, 'pause', { request_id: request(), reason: 'owner_emergency', actor_kind: 'control_bearer' }).code, 'FORBIDDEN', 'evaluate-only cannot pause');
  eq(policyAccess(ctl, Cu, 'pause', { request_id: request(), reason: 'owner_emergency', actor_kind: 'control_bearer' }).code, 'FORBIDDEN', 'policy_control principal out of scope: FORBIDDEN');
  eq(learningAccess(ev, Cu, 'evaluate', { request_id: request(), generation: 1, runtime_generation: 1, manifest_hash: MANIFEST, bundled_artifacts: [BASE, CAND] }).code, 'FORBIDDEN', 'evaluate principal out of scope: FORBIDDEN');
  eq(learningAccess(gone, B, 'evaluate', { request_id: request(), generation: 1, runtime_generation: 1, manifest_hash: MANIFEST, bundled_artifacts: [BASE, CAND] }).code, 'FORBIDDEN', 'revoked principal: FORBIDDEN');
  eq(policyAccess(gone, B, 'pause', { request_id: request(), reason: 'owner_emergency', actor_kind: 'control_bearer' }).code, 'FORBIDDEN', 'revoked principal cannot pause');
  eq(policyAccess(worker, B, 'pause', { request_id: request(), reason: 'owner_emergency', actor_kind: 'control_bearer' }).code, 'FORBIDDEN', 'a brain_worker principal never acts here, whatever its capabilities');

  // evaluate-capability principal: minimal status, then a real evaluation; A configures B's learning first.
  const minimal = learningAccess(ev, B, 'status', { runtime_generation: rgOf(B) });
  eq(Object.keys(minimal).sort(), ['generation', 'learning_enabled', 'ok', 'runtime_generation'], 'evaluate principal sees only what it needs to evaluate');
  eq(learningAccess(A, B, 'configure', { request_id: request(), generation: gen(B), runtime_generation: rgOf(B), enabled: true }).learning_enabled, true, 'A enables learning for B');
  eq(configOf(B).enabled, true, "B's learning_config changed");
  eq(configOf(A).enabled, true, "A's learning_config unchanged");
  eq(auditOf('brain.policy.learning_configure', B), 1, 'configure audited');
  sql(`UPDATE brain_reading_private.policy SET enabled=true, traffic_class='personal' WHERE user_id=${q(B)};
       UPDATE brain_reading_private.account SET state=jsonb_set(state,'{profile,personalization_enabled}','true') WHERE user_id=${q(B)}`);
  const evId = request();
  const evalInput = { request_id: evId, generation: gen(B), runtime_generation: rgOf(B), manifest_hash: MANIFEST, bundled_artifacts: [BASE, CAND] };
  const evaluated = learningAccess(ev, B, 'evaluate', evalInput);
  eq([evaluated.ok, evaluated.decision, evaluated.applied], [true, 'hold', false], 'the evaluate principal evaluates B (recommend only)');
  eq(opsOf(B, `o.id = ${q(evId)}`).map(o => [o.actor_user, o.actor_principal, o.actor_kind, o.user_id]), [[null, ev, 'service', B]], 'evaluation receipt rows the principal and the target');
  eq(learningAccess(ev, B, 'evaluate', evalInput), evaluated, 'evaluation replay');
  eq(auditOf('brain.policy.learning_evaluate', B), 0, 'scheduler evaluation is not audited (matrix: no audit)');
  const adminEval = learningAccess(A, B, 'evaluate', { ...evalInput, request_id: request() });
  eq(adminEval.ok, true, 'admin evaluates B too');
  eq(auditOf('brain.policy.learning_evaluate', B), 1, 'admin-on-other evaluation is audited');

  // Recommendation visibility (§9.4): only the admin operator view sees a recommendation about B.
  sql(`INSERT INTO brain_reading_private.policy_operation(actor_principal, user_id, runtime_generation, id, request, receipt)
       SELECT ${q(ev)}, ${q(B)}, p.runtime_generation, ${q(randomUUID())}, '{}', jsonb_build_object('ok',true,'decision','promote','applied',false,'recommended',${q(CAND)},'criteria_version','explicit-outcomes/1','active',p.artifact)
       FROM brain_reading_private.policy p WHERE p.user_id=${q(B)}`);
  const seenByA = learningAccess(A, B, 'status', { runtime_generation: rgOf(B) });
  const seenByB = learningAccess(B, B, 'status', { runtime_generation: rgOf(B) });
  eq([seenByA.learning_recommendation?.decision, seenByA.learning_recommendation?.target], ['promote', CAND], 'A (admin) sees the recommendation about B');
  eq(seenByB.learning_recommendation, null, "B's own view carries no recommendation");
  eq('learning_recommendation' in learningAccess(ev, B, 'status', { runtime_generation: rgOf(B) }), false, 'nor does the evaluation principal get it');
  eq(learningAccess(A, A, 'status', { runtime_generation: 3 }).learning_recommendation ?? null, null, "A's own status is unaffected by B's recommendation");
  eq([seenByA.generation, seenByA.runtime_generation, seenByB.generation, seenByB.runtime_generation], [gen(B), rgOf(B), gen(B), rgOf(B)], 'every learning status carries the generation hints the evaluation needs (admin cron fallback included)');

  // ── 7. per-user runtime generation, epoch reset, daily health ───────────────────────────────────────
  eq(reading(B, 'restore', { epoch: 1, runtime_generation: 2 }).ok, true, 'B restores at runtime generation 2');
  eq([policyOf(B).runtime_generation, policyOf(B).enabled, rgOf(A), policyOf(A).enabled], [2, false, 3, false], "B's generation moved and B was disabled; A's generation did not");
  sql(`UPDATE brain_reading_private.policy SET enabled=true WHERE user_id=${q(B)}`);
  const health = u => svc(`SELECT public.brain_daily_health(${q(u)})`);
  eq([health(B).policy_enabled, health(A).policy_enabled, health(Cu).policy_enabled], [true, false, false], 'brain_daily_health reads each user\'s own policy row');
  sql(`UPDATE brain_reading_private.policy SET enabled=true WHERE user_id=${q(A)}`);
  eq([health(B).policy_enabled, health(A).policy_enabled], [true, true], 'and each follows its own row');
  sql(`UPDATE brain_reading_private.policy SET artifact=${q(CAND)} WHERE user_id IN (${q(A)}, ${q(B)})`);
  const aOpsBefore = opsOf(A).length;
  sql(`UPDATE brain_reading_private.account SET epoch = epoch + 1 WHERE user_id = ${q(B)}`);
  eq([policyOf(B).artifact, configOf(B).enabled, configOf(B).disabled_reason], [BASE, false, 'owner_epoch_reset'], "B's epoch reset returns B's policy to last_good and turns B's learning off");
  eq(opsOf(B, `o.receipt->>'criteria_version' = 'explicit-outcomes/1'`).length, 0, "B's learning receipts erased");
  eq([policyOf(A).artifact, configOf(A).enabled, opsOf(A).length], [CAND, true, aOpsBefore], "A's policy, learning and receipts are untouched by B's reset");
  sql(`UPDATE brain_reading_private.account SET epoch = epoch + 1 WHERE user_id = ${q(A)}`);
  eq([policyOf(A).artifact, configOf(A).enabled], [BASE, false], "A's own epoch reset still resets A (the former operator behaviour)");

  // ── 8. deletion hold on every changed RPC, both for the target and the actor ────────────────────────
  const D = addUser(`erasing-${U}@synthetic.test`);
  rpc('brain_tenant_init', D);
  sql(`INSERT INTO public.user_deletion(user_id, requested_by, step) VALUES (${q(D)}, ${q(A)}, 'fenced')`);
  const heldCalls = {
    policy: (a, u) => policyAccess(a, u, 'status', { runtime_generation: 1 }), learning: (a, u) => learningAccess(a, u, 'status', { runtime_generation: 1 }),
    tenant: (a, u) => rpc('brain_tenant_init', u), reading: (a, u) => reading(u, 'state', { epoch: 1 }), health: (a, u) => svc(`SELECT public.brain_daily_health(${q(u)})`),
  };
  for (const [name, run] of Object.entries(heldCalls)) {
    fails(() => run(A, D), /ACCOUNT_DELETION_PENDING/, `${name}: blocked while the target is being erased`);
    if (name === 'policy' || name === 'learning') fails(() => run(D, A), /ACCOUNT_DELETION_PENDING/, `${name}: blocked while the ACTOR is being erased`);
  }

  // ── 9. deletion registry by user_id ─────────────────────────────────────────────────────────────────
  const planPred = rel => sql(`SELECT predicate FROM account_erase_private.plan WHERE relation = ${q(rel)}::regclass`);
  eq(['brain_reading_private.policy_operation', 'brain_reading_private.policy', 'brain_reading_private.learning_config'].map(planPred), ['user_id = $1', 'user_id = $1', 'user_id = $1'], 'policy_operation / policy / learning_config erased by user_id');
  eq(sql(`SELECT count(*) FROM account_erase_private.exclusion WHERE relation = 'brain_reading_private.policy'::regclass`), '0', 'the global-policy exclusion is gone');
  sql(`INSERT INTO brain_reading_private.policy_operation(actor_user, user_id, runtime_generation, id, request, receipt) VALUES (${q(A)}, ${q(D)}, 1, ${q(randomUUID())}, '{}', '{"ok":true}')`);
  const remaining = json(sql(`SELECT account_erase_private.remaining(${q(D)})`));
  eq(Object.keys(remaining).filter(k => k.startsWith('brain_reading_private.')).sort(), ['brain_reading_private.learning_config', 'brain_reading_private.policy', 'brain_reading_private.policy_operation'], 'remaining() sees the target\'s rows');
  const swept = json(sql(`SELECT set_config('pa.erasure_user', ${q(D)}, false); SELECT account_erase_private.sweep(${q(D)})`).split('\n').pop());
  eq([swept['brain_reading_private.policy'], swept['brain_reading_private.learning_config'], swept['brain_reading_private.policy_operation']], [1, 1, 1], 'the sweep erases the target tenant rows');
  eq(Number(sql(`SELECT count(*) FROM brain_reading_private.policy WHERE user_id IN (${q(A)}, ${q(B)})`)), 2, "other tenants' rows stay");
  // Actor deletion: an admin's rows as ACTOR on other tenants are cascade-deleted with the admin account.
  const F = addUser(`f-admin-${U}@synthetic.test`);
  sql(`UPDATE public.profiles SET role='admin' WHERE id=${q(F)}`);
  const fOp = request();
  eq(policyAccess(F, B, 'pause', { request_id: fOp, reason: 'owner_emergency', actor_kind: 'owner_session' }).ok, true, 'a second admin pauses B');
  eq(opsOf(B, `o.id = ${q(fOp)}`).length, 1, 'receipt exists');
  sql(`DELETE FROM public.audit_log WHERE user_id=${q(F)}; DELETE FROM auth.users WHERE id=${q(F)}`);
  eq(opsOf(B, `o.id = ${q(fOp)}`).length, 0, "deleting the actor cascades the actor's receipts (the audit trail keeps the redacted event)");
  eq(Number(sql(`SELECT count(*) FROM brain_reading_private.policy WHERE user_id=${q(B)}`)), 1, "B's policy row stays");
  // Deleting a principal (never done by the app: revocation is soft) cascades only its own rows.
  const gone2 = principal('scheduler', ['policy_control'], [B]);
  const g2 = request();
  policyAccess(gone2, B, 'pause', { request_id: g2, reason: 'owner_emergency', actor_kind: 'control_bearer' });
  eq(opsOf(B, `o.id = ${q(g2)}`).length, 1, 'principal receipt written');
  sql(`DELETE FROM public.service_principal WHERE id=${q(gone2)}`);
  eq(opsOf(B, `o.id = ${q(g2)}`).length, 0, 'hard-deleting a principal removes its rows only');

  // ── 10. idempotent re-application ───────────────────────────────────────────────────────────────────
  const fingerprint = () => sql(`SELECT md5(string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)), '|' ORDER BY p.oid::regprocedure::text)) FROM pg_proc p WHERE p.prokind='f' AND p.pronamespace IN ('public'::regnamespace,'brain_reading_private'::regnamespace,'account_erase_inner'::regnamespace) AND (p.proname LIKE 'brain%' OR p.proname IN ('handle_new_user_invite','resolve_service_principal'))`);
  const rowsFp = () => sql(`SELECT md5(coalesce((SELECT string_agg(to_jsonb(p)::text, '|' ORDER BY user_id) FROM brain_reading_private.policy p),'') || coalesce((SELECT string_agg(to_jsonb(c)::text, '|' ORDER BY user_id) FROM brain_reading_private.learning_config c),'') || coalesce((SELECT string_agg(to_jsonb(o)::text, '|' ORDER BY user_id, id) FROM brain_reading_private.policy_operation o),'')) || ':' || (SELECT count(*) FROM account_erase_private.wrapped) || ':' || (SELECT count(*) FROM account_erase_private.plan)`);
  const fpBefore = [fingerprint(), rowsFp()];
  sql(migration);
  eq([fingerprint(), rowsFp()], fpBefore, 'a second application changes no function, row, wrapper or plan entry');
  // A pre-existing install that kept an older implementation behind the wrapper gets the current one back.
  sql(`CREATE OR REPLACE FUNCTION account_erase_inner.brain_tenant_init(p_user uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $o$ SELECT '{"ok":false}'::jsonb $o$`);
  sql(migration);
  eq(fingerprint(), fpBefore[0], 're-application restores the implementation behind the wrapper');
  for (const fn of ['public.brain_policy_access(uuid,uuid,text,jsonb)', 'public.brain_learning_access(uuid,uuid,text,jsonb)', 'public.brain_tenant_init(uuid)']) ok(sql(`SELECT account_erase_private.wrapped_pair_ok(${q(fn)}::regprocedure)`) === 't', `${fn}: wrapper pair valid after re-application`);

  // ── 11. rollback, then re-application ───────────────────────────────────────────────────────────────
  const aRow = JSON.stringify(policyOf(A)), aCfg = JSON.stringify(configOf(A));
  sql(rollback);
  eq(sql(`SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid='brain_reading_private.policy'::regclass AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN ('singleton','operator_id','user_id')`), 'operator_id,singleton', 'rollback: policy is the singleton again');
  eq(Number(sql(`SELECT count(*) FROM brain_reading_private.policy`)), 1, 'rollback: only the owner tenant survives');
  eq(sql(`SELECT operator_id FROM brain_reading_private.policy`), A, 'rollback: the owner is the operator again');
  eq(sql(`SELECT count(*) FROM information_schema.columns WHERE table_name='service_principal' AND column_name='capabilities'`), '0', 'rollback: capabilities column gone');
  eq(sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('brain_tenant_init','authorize','tenant_init','ensure_tenant','audit_policy','brain_principal_can','actor_kind')`), '0', 'rollback: new functions gone');
  eq(sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('brain_policy_access','brain_learning_access') AND pronargs = 4`), '0', 'rollback: tenant signatures gone');
  for (const fn of ['public.brain_policy_access(uuid,text,jsonb)', 'public.brain_learning_access(uuid,text,jsonb)', 'public.brain_reading_access(uuid,text,jsonb)', 'public.brain_daily_health(uuid)']) {
    ok(sql(`SELECT account_erase_private.wrapped_pair_ok(${q(fn)}::regprocedure)`) === 't', `rollback: ${fn} wrapper pair valid`);
  }
  eq(sql(`SELECT count(*) FROM account_erase_private.wrapped w WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = w.public_fn) OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = w.inner_fn)`), '0', 'rollback: no dangling wrapper rows');
  eq(svc(`SELECT public.brain_policy_access(${q(A)}, 'status', '{"runtime_generation":3}')`).ok, true, 'rollback: the single-tenant operator gate works for the owner');
  eq(svc(`SELECT public.brain_policy_access(${q(B)}, 'status', '{"runtime_generation":3}')`).code, 'OPERATOR_REQUIRED', 'rollback: and refuses everyone else');
  eq(planPred('brain_reading_private.policy_operation'), 'actor = $1', 'rollback: policy_operation erased by actor again');
  eq(sql(`SELECT count(*) FROM account_erase_private.exclusion WHERE relation='brain_reading_private.policy'::regclass`), '1', 'rollback: global policy exclusion restored');
  sql(migration);
  eq([JSON.stringify(policyOf(A)), JSON.stringify(configOf(A))], [aRow, aCfg], "re-application after rollback: A's rows are exactly as they were");
  eq(Number(sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('brain_policy_access','brain_learning_access') AND pronargs = 4`)), 4, 're-application restores the tenant signatures (wrapper + inner each)');
  ok(policyOf(B1) !== null, 're-application back-fills the brain_reading holders again');
  eq(fingerprint(), fpBefore[0], 'and the functions are byte-identical to the first application');
  // @@SECTIONS@@
  console.log(`brain reading tenancy gates: ${passed} assertions passed`);
} finally {
  call('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
}
