#!/usr/bin/env node
// Second-user Phase 1 §4.1 invite flow, PostgreSQL gates (docs/superpowers/specs/2026-10-09-second-user-design.md).
//   node apps/web/scripts/test-user-invite-db.mjs
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (trust-boundary
// harness). No application credentials, no network beyond the loopback interface.
// Covers: admin_invite_create → auth.users insert trigger writes grants + §9 spend limits → status created →
// invite_mark_accepted; duplicate / existing-email / non-admin refusals; expired → resend; revoke; a failing
// grant write rolls the user insert back and leaves the invite pending; deletion-hold wrappers and deletion
// plan registration; rollback + re-apply.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createDatabase, q, qj, errorText } from './trust-boundary/lib/pg.mjs';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const migration = readFileSync(new URL('../../../supabase/migrations/20261020120000_user_invite.sql', import.meta.url), 'utf8');
const rollback = readFileSync(new URL('../../../supabase/rollbacks/20261020120000_user_invite.sql', import.meta.url), 'utf8');
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const PHASE1 = ['article_quality', 'knowledge_capture', 'knowledge_reader', 'semantic_search'];
const RPCS = [
  'public.admin_invite_create(uuid,text,jsonb)', 'public.admin_invite_resend(uuid,uuid)', 'public.admin_invite_revoke(uuid,uuid)',
  'public.admin_invite_list(uuid)', 'public.invite_mark_accepted(uuid)',
];
let passed = 0;
const ok = (cond, message) => { assert.ok(cond, message); passed += 1; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); passed += 1; };

const db = await createDatabase(repoRoot);
const service = statement => db.asUserJson(null, 'service_role', statement);
const fails = (fn, pattern, message) => {
  let error = null; try { fn(); } catch (e) { error = e; }
  assert.ok(error, `${message}: expected failure`); assert.match(errorText(error), pattern, message); passed += 1;
};
const create = (actor, email, grants = PHASE1) => service(`SELECT public.admin_invite_create(${q(actor)}, ${q(email)}, ${qj(grants)})`);
const invite = id => db.json(`SELECT to_jsonb(i) FROM public.user_invite i WHERE id = ${q(id)}`);
const grantsOf = id => db.sql(`SELECT coalesce(string_agg(feature, ',' ORDER BY feature), '') FROM public.feature_grant WHERE user_id = ${q(id)}`);
const limitsOf = id => db.json(`SELECT coalesce(jsonb_object_agg(meter, jsonb_build_array("window", limit_micro_cny)), '{}') FROM public.user_spend_limit WHERE user_id = ${q(id)}`);
const addUser = (email, id = randomUUID()) => { db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(id)}, ${q(email)})`); return id; };

try {
  eq(db.sql(`SELECT role FROM public.profiles WHERE id = ${q(OWNER)}`), 'admin', 'the owner is the admin (P0-a bootstrap)');
  const plain = addUser(`plain-${randomUUID().slice(0, 8)}@synthetic.test`);

  // ── 0. Shape: service-only table and RPCs, behind the deletion hold, in the deletion plan ──────────
  eq(db.sql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.user_invite'::regclass`), 't', 'RLS on');
  eq(db.sql(`SELECT count(*) FROM pg_policy WHERE polrelid = 'public.user_invite'::regclass`), '0', 'no policies');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    eq(db.sql(`SELECT has_table_privilege('${role}', 'public.user_invite', 'SELECT') OR has_table_privilege('${role}', 'public.user_invite', 'INSERT')`), 'f', `${role} has no table privilege`);
  }
  for (const fn of RPCS) {
    eq(db.sql(`SELECT has_function_privilege('service_role', ${q(fn)}, 'EXECUTE')::text || has_function_privilege('authenticated', ${q(fn)}, 'EXECUTE')::text || has_function_privilege('anon', ${q(fn)}, 'EXECUTE')::text`), 'truefalsefalse', `${fn}: service_role only`);
    ok(db.sql(`SELECT account_erase_private.wrapped_pair_ok(${q(fn)}::regprocedure)`) === 't', `${fn}: behind the P6-a deletion-hold wrapper`);
  }
  eq(db.sql(`SELECT count(*) FROM account_erase_private.exclusion WHERE relation = 'public.user_invite'::regclass`), '1', 'user_invite is a reviewed deletion exclusion (erased by its auth.users delete trigger)');
  fails(() => db.asUser(plain, 'authenticated', `SELECT public.admin_invite_create(${q(plain)}, 'x@synthetic.test', '[]'::jsonb)`), /permission denied/, 'authenticated cannot call create');
  fails(() => db.asUser(null, 'anon', `SELECT public.admin_invite_list(${q(OWNER)})`), /permission denied/, 'anon cannot list');

  // ── 1. create → user insert → grants + limits → created → accepted ────────────────────────────────
  const tagB = randomUUID().slice(0, 8);
  const b = create(OWNER, `  Invitee-${tagB}@Synthetic.TEST `);
  eq(b.ok, true, 'create ok');
  eq(b.invite.email, `invitee-${tagB}@synthetic.test`, 'email normalized (trim + lower case)');
  eq(b.invite.status, 'pending', 'status pending');
  eq([...b.invite.grants].sort(), PHASE1, 'grants recorded');
  const hours = Number(db.sql(`SELECT round(extract(epoch FROM expires_at - invited_at) / 3600) FROM public.user_invite WHERE id = ${q(b.invite.id)}`));
  eq(hours, 24, 'expires 24 h after invitation');
  eq(create(OWNER, `invitee-${tagB}@synthetic.test`), { ok: false, code: 'INVITE_EXISTS' }, 'second active invite for the same email refused');
  eq(create(OWNER, db.sql(`SELECT upper(email) FROM auth.users WHERE id = ${q(plain)}`)), { ok: false, code: 'INVITE_EMAIL_EXISTS' }, 'existing account email refused');
  fails(() => create(plain, `n-${tagB}@synthetic.test`), /ACCESS_ADMIN_REQUIRED/, 'non-admin actor refused');
  fails(() => create(OWNER, 'not-an-email'), /INVALID_INPUT/, 'malformed email refused');
  fails(() => create(OWNER, `g-${tagB}@synthetic.test`, ['knowledge_reader', 'root_shell']), /INVALID_INPUT/, 'grant outside the catalogue refused');
  fails(() => service(`SELECT public.admin_invite_create(${q(OWNER)}, 'h-${tagB}@synthetic.test', '{"a":1}'::jsonb)`), /INVALID_INPUT/, 'grants must be an array');
  eq(db.sql(`SELECT count(*) FROM public.audit_log WHERE user_id = ${q(OWNER)} AND event = 'invite.created' AND payload->>'invite_id' = ${q(b.invite.id)}`), '1', 'create audited');
  ok(!db.sql(`SELECT payload::text FROM public.audit_log WHERE event = 'invite.created' AND payload->>'invite_id' = ${q(b.invite.id)}`).includes('invitee-'), 'audit carries no email');

  const bId = addUser(`INVITEE-${tagB}@synthetic.test`);   // GoTrue's insert, case differs on purpose
  eq(db.sql(`SELECT count(*) FROM public.profiles WHERE id = ${q(bId)}`), '1', 'handle_new_profile still creates the profile');
  eq(grantsOf(bId), PHASE1.join(','), 'trigger wrote the invite grants');
  eq(db.sql(`SELECT count(DISTINCT granted_by) || ':' || min(granted_by::text) FROM public.feature_grant WHERE user_id = ${q(bId)}`), `1:${OWNER}`, 'granted_by is the inviting admin');
  eq(limitsOf(bId), { llm_text: ['day', 2000000], embedding: ['day', 1000000], brain_analysis: ['total', 50000000] }, '§9 spend limits written');
  const afterInsert = invite(b.invite.id);
  eq([afterInsert.status, afterInsert.created_user_id], ['created', bId], 'status created with the new user id');
  ok(afterInsert.user_created_at !== null && afterInsert.accepted_at === null, 'user_created_at set, not accepted yet');
  eq(service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(b.invite.id)})`).ok, true, 'a created (not yet accepted) invite can be resent');
  eq(invite(b.invite.id).status, 'created', 'resend keeps created');

  // Accept only once a password exists (GoTrue sets encrypted_password on updateUser({password})); the
  // invite-link session alone must not end onboarding.
  eq(service(`SELECT public.invite_mark_accepted(${q(bId)})`), { ok: false, code: 'PASSWORD_NOT_SET' }, 'accept refused before a password is set');
  eq(invite(b.invite.id).status, 'created', 'status stays created without a password');
  db.sql(`UPDATE auth.users SET encrypted_password = '' WHERE id = ${q(bId)}`);
  eq(service(`SELECT public.invite_mark_accepted(${q(bId)})`), { ok: false, code: 'PASSWORD_NOT_SET' }, 'an empty encrypted_password is not a password');
  eq(invite(b.invite.id).status, 'created', 'status still created');
  db.sql(`UPDATE auth.users SET encrypted_password = '$2a$10$syntheticsyntheticsyntheticsyntheticsyntheticsynthe' WHERE id = ${q(bId)}`);
  const acc = service(`SELECT public.invite_mark_accepted(${q(bId)})`);
  eq([acc.ok, acc.status, acc.already], [true, 'accepted', false], 'accepted on first password login');
  const again = service(`SELECT public.invite_mark_accepted(${q(bId)})`);
  eq([again.ok, again.already, again.accepted_at], [true, true, acc.accepted_at], 'idempotent');
  eq(service(`SELECT public.invite_mark_accepted(${q(plain)})`), { ok: false, code: 'NOT_FOUND' }, 'a user without an invite has nothing to accept');
  eq(service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(b.invite.id)})`), { ok: false, code: 'INVITE_ACCEPTED' }, 'accepted invite cannot be resent');
  eq(service(`SELECT public.admin_invite_revoke(${q(OWNER)}, ${q(b.invite.id)})`), { ok: false, code: 'INVITE_ACCEPTED' }, 'accepted invite cannot be revoked');
  eq(service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(randomUUID())})`), { ok: false, code: 'NOT_FOUND' }, 'unknown invite');

  // ── 2. expired → listed as expired → resend renews → user insert applies grants ───────────────────
  const tagC = randomUUID().slice(0, 8);
  const c = create(OWNER, `late-${tagC}@synthetic.test`, ['knowledge_reader']);
  db.sql(`UPDATE public.user_invite SET invited_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE id = ${q(c.invite.id)}`);
  const listed = service(`SELECT public.admin_invite_list(${q(OWNER)})`);
  eq(listed.ok, true, 'list ok');
  eq(listed.invites.find(i => i.id === c.invite.id)?.status, 'expired', 'an overdue invite is listed as expired');
  ok(listed.invites.every(i => !('created_user_id' in i) && !('invited_by' in i)), 'list exposes invite rows only');
  fails(() => service(`SELECT public.admin_invite_list(${q(plain)})`), /ACCESS_ADMIN_REQUIRED/, 'non-admin cannot list');
  const lateEarly = addUser(`other-${tagC}@synthetic.test`);
  eq(grantsOf(lateEarly), '', 'an unrelated account gets nothing');
  const resent = service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(c.invite.id)})`);
  eq([resent.ok, resent.invite.status], [true, 'pending'], 'expired invite resent → pending');
  ok(Number(db.sql(`SELECT round(extract(epoch FROM expires_at - now()) / 3600) FROM public.user_invite WHERE id = ${q(c.invite.id)}`)) === 24, 'new 24 h expiry');
  const cId = addUser(`late-${tagC}@synthetic.test`);
  eq(grantsOf(cId), 'knowledge_reader', 'grants applied after the resend');
  fails(() => service(`SELECT public.admin_invite_resend(${q(plain)}, ${q(c.invite.id)})`), /ACCESS_ADMIN_REQUIRED/, 'non-admin cannot resend');

  // An invite that expired before the account appeared is not honoured by the trigger.
  const tagX = randomUUID().slice(0, 8);
  const x = create(OWNER, `stale-${tagX}@synthetic.test`);
  db.sql(`UPDATE public.user_invite SET expires_at = now() - interval '1 minute' WHERE id = ${q(x.invite.id)}`);
  const xId = addUser(`stale-${tagX}@synthetic.test`);
  eq([grantsOf(xId), invite(x.invite.id).status], ['', 'pending'], 'expired pending invite writes nothing');
  eq(service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(x.invite.id)})`), { ok: false, code: 'INVITE_EMAIL_EXISTS' }, 'resend refused once an account exists without the invite');
  eq(create(OWNER, `stale-${tagX}@synthetic.test`), { ok: false, code: 'INVITE_EMAIL_EXISTS' }, 'and a new invite too');

  // Superseding an expired, never-used invite with a fresh one is allowed.
  const tagS = randomUUID().slice(0, 8);
  const s1 = create(OWNER, `again-${tagS}@synthetic.test`);
  db.sql(`UPDATE public.user_invite SET expires_at = now() - interval '1 minute' WHERE id = ${q(s1.invite.id)}`);
  const s2 = create(OWNER, `again-${tagS}@synthetic.test`);
  eq([s2.ok, invite(s1.invite.id).status], [true, 'expired'], 'new invite supersedes the expired one');
  eq(service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(s1.invite.id)})`), { ok: false, code: 'INVITE_EXISTS' }, 'the superseded invite cannot be revived');

  // Erasing the account (auth_erased deletes auth.users) removes every invite to its email.
  const sId = addUser(`again-${tagS}@synthetic.test`);
  eq(invite(s2.invite.id).status, 'created', 'the fresh invite was consumed');
  db.sql(`DELETE FROM public.audit_log WHERE user_id = ${q(sId)}; DELETE FROM auth.users WHERE id = ${q(sId)}`);
  eq(db.sql(`SELECT count(*) FROM public.user_invite WHERE email = 'again-${tagS}@synthetic.test'`), '0', 'auth.users delete erases the consumed and the superseded invite');

  // Erasure follows the account, not only its current email: an expired invite A and the accepted
  // replacement B for the original address are both removed after the user changed their email.
  const tagE = randomUUID().slice(0, 8);
  const eMail = `moved-${tagE}@synthetic.test`, eMail2 = `renamed-${tagE}@synthetic.test`;
  const eA = create(OWNER, eMail);
  db.sql(`UPDATE public.user_invite SET invited_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = ${q(eA.invite.id)}`);
  const eB = create(OWNER, eMail);
  eq([eB.ok, invite(eA.invite.id).status], [true, 'expired'], 'replacement invite B supersedes expired A');
  const eId = addUser(eMail);
  eq([invite(eA.invite.id).linked_user_id, invite(eB.invite.id).linked_user_id], [eId, eId], 'account creation links every invite row for its email');
  eq([invite(eA.invite.id).status, invite(eA.invite.id).created_user_id], ['expired', null], 'the superseded invite stays unconsumed');
  db.sql(`UPDATE auth.users SET encrypted_password = 'synthetic-hash' WHERE id = ${q(eId)}`);
  eq(service(`SELECT public.invite_mark_accepted(${q(eId)})`).status, 'accepted', 'B accepted');
  eq(service(`SELECT public.admin_invite_revoke(${q(OWNER)}, ${q(eA.invite.id)})`).invite.status, 'revoked', 'the old invite can still be revoked');
  eq(grantsOf(eId), PHASE1.join(','), 'revoking the superseded invite leaves the live account’s grants alone');
  db.sql(`UPDATE auth.users SET email = ${q(eMail2)} WHERE id = ${q(eId)}`);
  db.sql(`DELETE FROM public.audit_log WHERE user_id = ${q(eId)}; DELETE FROM auth.users WHERE id = ${q(eId)}`);
  eq(db.sql(`SELECT count(*) FROM public.user_invite WHERE email IN (${q(eMail)}, ${q(eMail2)})`), '0', 'after an email change, deletion still erases every invite for either address');

  // ── 3. revoke ──────────────────────────────────────────────────────────────────────────────────────
  const tagR = randomUUID().slice(0, 8);
  const r = create(OWNER, `revoked-${tagR}@synthetic.test`);
  eq(service(`SELECT public.admin_invite_revoke(${q(OWNER)}, ${q(r.invite.id)})`).invite.status, 'revoked', 'pending invite revoked');
  const rId = addUser(`revoked-${tagR}@synthetic.test`);
  eq(grantsOf(rId), '', 'a revoked invite writes nothing');
  eq(service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(r.invite.id)})`), { ok: false, code: 'INVITE_REVOKED' }, 'revoked invite cannot be resent');
  const tagR2 = randomUUID().slice(0, 8);
  const r2 = create(OWNER, `revoked2-${tagR2}@synthetic.test`);
  const r2Id = addUser(`revoked2-${tagR2}@synthetic.test`);
  eq(grantsOf(r2Id), PHASE1.join(','), 'created before revoke');
  eq(service(`SELECT public.admin_invite_revoke(${q(OWNER)}, ${q(r2.invite.id)})`).invite.status, 'revoked', 'created invite revoked');
  eq(grantsOf(r2Id), '', 'revoking a created invite removes the dormant account’s grants');
  eq(service(`SELECT public.invite_mark_accepted(${q(r2Id)})`), { ok: false, code: 'INVITE_REVOKED' }, 'a revoked invite cannot be accepted');
  fails(() => service(`SELECT public.admin_invite_revoke(${q(plain)}, ${q(r.invite.id)})`), /ACCESS_ADMIN_REQUIRED/, 'non-admin cannot revoke');

  // Acceptance is durable without the browser: an account with a password is never stripped by a revoke,
  // never re-invited, and the admin list reconciles its invite to accepted.
  const pwd = id => db.sql(`UPDATE auth.users SET encrypted_password = 'synthetic-hash' WHERE id = ${q(id)}`);
  const tagK = randomUUID().slice(0, 8);
  const k = create(OWNER, `active-${tagK}@synthetic.test`);
  const kId = addUser(`active-${tagK}@synthetic.test`);
  pwd(kId);   // password set, but /api/invite/accept never arrived
  eq(service(`SELECT public.admin_invite_revoke(${q(OWNER)}, ${q(k.invite.id)})`), { ok: false, code: 'ACCOUNT_ACTIVE' }, 'revoke refused for an onboarded account');
  eq(grantsOf(kId), PHASE1.join(','), 'its grants are untouched');
  eq(invite(k.invite.id).status, 'accepted', 'and the invite is reconciled to accepted');
  eq(db.sql(`SELECT count(*) FROM public.audit_log WHERE user_id = ${q(kId)} AND event = 'invite.accepted' AND payload->>'reconciled' = 'true'`), '1', 'reconciliation audited');
  const tagK2 = randomUUID().slice(0, 8);
  const k2 = create(OWNER, `active2-${tagK2}@synthetic.test`);
  const k2Id = addUser(`active2-${tagK2}@synthetic.test`);
  pwd(k2Id);
  eq(service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(k2.invite.id)})`), { ok: false, code: 'ACCOUNT_ACTIVE' }, 'resend refused for an onboarded account');
  eq(invite(k2.invite.id).status, 'accepted', 'resend reconciles too');
  const tagK3 = randomUUID().slice(0, 8);
  const k3 = create(OWNER, `active3-${tagK3}@synthetic.test`);
  const k3Id = addUser(`active3-${tagK3}@synthetic.test`);
  const tagK4 = randomUUID().slice(0, 8);
  const k4 = create(OWNER, `idle-${tagK4}@synthetic.test`);
  addUser(`idle-${tagK4}@synthetic.test`);
  pwd(k3Id);
  db.sql(`UPDATE public.user_invite SET expires_at = now() - interval '1 minute' WHERE id = ${q(k3.invite.id)}`);
  const rec = service(`SELECT public.admin_invite_list(${q(OWNER)})`).invites;
  eq(rec.find(i => i.id === k3.invite.id)?.status, 'accepted', 'list reconciles a consumed invite with a password (even past its link expiry)');
  eq(rec.find(i => i.id === k4.invite.id)?.status, 'created', 'an account without a password stays created');
  eq(service(`SELECT public.invite_mark_accepted(${q(k3Id)})`).already, true, 'a later accept call is a no-op');

  // ── 4. a failing grant write rolls the user creation back; the invite stays pending ────────────────
  const tagF = randomUUID().slice(0, 8);
  const badId = randomUUID();
  db.sql(`INSERT INTO public.user_invite(email, invited_by, grants) VALUES ('broken-${tagF}@synthetic.test', ${q(OWNER)}, '["Not A Feature"]'::jsonb)`);
  fails(() => addUser(`broken-${tagF}@synthetic.test`, badId), /feature_grant|check constraint|INVITE_GRANTS_INVALID/, 'user insert fails when the grant write fails');
  eq(db.sql(`SELECT count(*) FROM auth.users WHERE id = ${q(badId)}`), '0', 'user creation rolled back');
  eq(db.sql(`SELECT count(*) FROM public.profiles WHERE id = ${q(badId)}`), '0', 'no orphan profile');
  eq(db.sql(`SELECT status || ':' || (created_user_id IS NULL) FROM public.user_invite WHERE email = 'broken-${tagF}@synthetic.test'`), 'pending:true', 'invite stays pending');
  fails(() => db.sql(`INSERT INTO public.user_invite(email, invited_by, grants) VALUES ('Mixed@Case.test', ${q(OWNER)}, '[]'::jsonb)`), /check constraint/, 'table refuses an unnormalized email');

  // A created invite whose account is being erased is never re-sent (P6-a deletion hold).
  const tagD = randomUUID().slice(0, 8);
  const d = create(OWNER, `erasing-${tagD}@synthetic.test`);
  const dId = addUser(`erasing-${tagD}@synthetic.test`);
  db.sql(`INSERT INTO public.user_deletion(user_id, requested_by, step) VALUES (${q(dId)}, ${q(OWNER)}, 'fenced')`);
  fails(() => service(`SELECT public.admin_invite_resend(${q(OWNER)}, ${q(d.invite.id)})`), /ACCOUNT_DELETION_PENDING/, 'resend refused while the account is being erased');
  fails(() => service(`SELECT public.invite_mark_accepted(${q(dId)})`), /ACCOUNT_DELETION_PENDING/, 'accept refused while the account is being erased');

  // ── 5. idempotent re-apply; rollback; re-apply after rollback ─────────────────────────────────────
  // An install that predates the password check gets it on re-application (implementation behind the wrapper).
  db.sql(`CREATE OR REPLACE FUNCTION account_erase_inner.invite_mark_accepted(p_user uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $o$ SELECT '{"ok":true,"status":"accepted"}'::jsonb $o$`);
  db.sql(`CREATE OR REPLACE FUNCTION account_erase_inner.admin_invite_revoke(p_actor uuid, p_invite uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $o$ SELECT '{"ok":true}'::jsonb $o$`);
  db.sql(migration);
  eq(db.sql(`SELECT count(*) FROM account_erase_private.wrapped WHERE public_fn::text LIKE '%invite%'`), '5', 'second application changes nothing');
  ok(db.sql(`SELECT prosrc FROM pg_proc WHERE oid = 'account_erase_inner.invite_mark_accepted(uuid)'::regprocedure`).includes('PASSWORD_NOT_SET'), 're-application installs the current invite_mark_accepted behind its wrapper');
  ok(db.sql(`SELECT prosrc FROM pg_proc WHERE oid = 'account_erase_inner.admin_invite_revoke(uuid,uuid)'::regprocedure`).includes('ACCOUNT_ACTIVE'), 're-application installs the current admin_invite_revoke too');
  for (const fn of RPCS) ok(db.sql(`SELECT account_erase_private.wrapped_pair_ok(${q(fn)}::regprocedure)`) === 't', `${fn}: wrapper pair still valid after re-application`);
  eq(db.sql(`SELECT count(*) FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND tgname = 'on_auth_user_profile_invite'`), '1', 'one invite trigger');
  const rb = await createDatabase(repoRoot);
  try {
    rb.sql(rollback);
    eq(rb.sql(`SELECT to_regclass('public.user_invite') IS NULL`), 't', 'rollback drops the table');
    eq(rb.sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('admin_invite_create','admin_invite_resend','admin_invite_revoke','admin_invite_list','invite_mark_accepted','handle_new_user_invite','handle_deleted_user_invite')`), '0', 'rollback drops the functions (public and inner)');
    eq(rb.sql(`SELECT count(*) FROM account_erase_private.wrapped w WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = w.public_fn) OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = w.inner_fn)`), '0', 'no dangling wrapper rows');
    eq(rb.sql(`SELECT count(*) FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND tgname = 'on_auth_user_profile_created'`), '1', 'profile trigger untouched');
    rb.sql(migration);
    eq(rb.sql(`SELECT count(*) FROM account_erase_private.wrapped WHERE public_fn::text LIKE '%invite%'`), '5', 're-applying after rollback restores the wrappers');
  } finally { rb.drop(); }

  console.log(`user invite gates: ${passed} assertions passed`);
} finally {
  db.drop();
}
