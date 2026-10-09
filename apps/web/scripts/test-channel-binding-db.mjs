import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-user-spend-db). No application
// environment, credentials, provider or production database. All users and ids are synthetic.
// Proves the verified channel binding (second-user design §3.4, I6): clients can no longer write
// channel_identities, the one-time /link code is hashed, single-use and expires, bindings are
// written only by the RPCs, an external_id change un-verifies the binding, admins can bootstrap the
// owner with an audit row, feature_grant_users is service-only, and the rollback is complete.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_channel_binding_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
// A separate psql process per call so two transactions really overlap (stdin keeps them in one session).
const sessionSql = input => new Promise((resolve, reject) => {
  const child = spawn('psql', args(database), { env });
  let out = '', err = '';
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(err || out)));
  child.stdin.end(input);
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern = /permission denied/) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, `Expected SQL failure for: ${statement}`); assert.match(String(failure.stderr || failure.message), pattern);
};
// Runs a statement the way PostgREST would: the JWT subject (or none) and the database role.
const as = (who, role, statement) => `SET request.jwt.claim.sub = ${q(who ?? '')}; SET ROLE ${role}; ${statement}`;
const json = (who, role, statement) => { const out = sql(as(who, role, statement)); return out === '' ? null : JSON.parse(out); };
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const A = randomUUID(), B = randomUUID();
const migration = '../../../supabase/migrations/20261011120000_channel_binding.sql';
const rollback = '../../../supabase/rollbacks/20261011120000_channel_binding.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users(id,email) VALUES(${q(OWNER)},'owner@synthetic.test'),(${q(A)},'a@synthetic.test'),(${q(B)},'b@synthetic.test');`);
  sql(file('../../../supabase/migrations/20260703191700_multi_tenant_tables.sql'));
  sql(file('../../../supabase/migrations/20260904090000_account_profiles.sql'));
  // Supabase grants clients table privileges by default; the migrations must take them back themselves.
  sql(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.api_tokens, public.audit_log, public.channel_identities TO anon, authenticated, service_role;`);
  sql(file('../../../supabase/migrations/20261010100000_access_model.sql'));

  // Preconditions are checked before anything is created.
  fails(`BEGIN; DROP TABLE public.feature_grant CASCADE; ${file(migration).replace(/^BEGIN;/m, '')}`, /CHANNEL_BINDING_SCHEMA_REQUIRED/);
  // Baseline (trust-boundary case table:public.channel_identities:insert_own): a client can insert today.
  sql(as(B, 'authenticated', `INSERT INTO public.channel_identities(user_id, channel, external_id) VALUES (${q(B)}, 'telegram', 'pre-existing')`));
  sql(as(B, 'authenticated', `DELETE FROM public.channel_identities WHERE user_id = ${q(B)}`));

  // Idempotent: applying twice leaves exactly the same state.
  sql(file(migration)); sql(file(migration));

  // ── channel_identities: read own, never write ──────────────────────────────────────────────
  fails(as(B, 'authenticated', `INSERT INTO public.channel_identities(user_id, channel, external_id) VALUES (${q(B)}, 'telegram', '777')`));
  fails(as(B, 'authenticated', `UPDATE public.channel_identities SET external_id = 'x'`));
  fails(as(B, 'authenticated', `DELETE FROM public.channel_identities`));
  fails(as(null, 'anon', `SELECT count(*) FROM public.channel_identities`));
  assert.equal(sql(as(B, 'authenticated', `SELECT count(*) FROM public.channel_identities`)), '0');
  for (const table of ['channel_binding', 'channel_link_nonce']) {
    for (const role of ['anon', 'authenticated', 'service_role']) fails(as(B, role, `SELECT count(*) FROM public.${table}`));
    fails(as(B, 'authenticated', `INSERT INTO public.${table} VALUES (${q(B)})`), /permission denied|INSERT has more|INSERT has fewer/);
  }

  // ── service-only / authenticated-only surfaces ─────────────────────────────────────────────
  for (const role of ['anon', 'authenticated']) {
    fails(as(B, role, `SELECT public.channel_link_complete('telegram', ${q('x'.repeat(20))}, '1')`));
    fails(as(B, role, `SELECT public.channel_binding_for(${q(B)}, 'telegram')`));
    fails(as(B, role, `SELECT * FROM public.feature_grant_users('brain_reading')`));
    fails(as(B, role, `SELECT public.channel_binding_write(${q(B)}, 'telegram', '1', NULL)`));
  }
  fails(as(null, 'service_role', `SELECT public.channel_link_begin('telegram')`));
  fails(as(null, 'service_role', `SELECT public.channel_unbind('telegram')`));
  fails(as(null, 'service_role', `SELECT public.channel_binding_status('telegram')`));
  fails(as(null, 'anon', `SELECT public.channel_link_begin('telegram')`));
  fails(as(null, 'authenticated', `SELECT public.channel_link_begin('telegram')`), /ACCESS_AUTH_REQUIRED/);
  fails(as(B, 'authenticated', `SELECT public.channel_link_begin('wechat')`), /INVALID_INPUT/);
  fails(as(B, 'authenticated', `SELECT public.channel_binding_status('wechat')`), /INVALID_INPUT/);
  fails(as(B, 'authenticated', `SELECT public.channel_unbind(NULL)`), /INVALID_INPUT/);
  fails(as(null, 'service_role', `SELECT public.channel_link_complete('telegram', 'short', '1')`), /INVALID_INPUT/);
  fails(as(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q('a'.repeat(32))}, 'not valid!')`), /INVALID_INPUT/);
  fails(as(null, 'service_role', `SELECT public.channel_link_complete('wechat', ${q('a'.repeat(32))}, '1')`), /INVALID_INPUT/);

  // ── /link flow: begin (hash stored, plaintext once) → complete (atomic, single use) ───────
  const begun = json(B, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  assert.equal(begun.ok, true); assert.equal(begun.channel, 'telegram');
  assert.match(begun.nonce, /^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url: 256 bits ≥ 128
  const stored = JSON.parse(sql(`SELECT to_jsonb(n) FROM public.channel_link_nonce n WHERE n.user_id = ${q(B)}`));
  assert.equal(stored.nonce_hash, sha256(begun.nonce)); assert.equal(stored.used_at, null);
  assert.ok(!JSON.stringify(stored).includes(begun.nonce), 'plaintext nonce must never be stored');
  const ttlMinutes = Number(sql(`SELECT round(extract(epoch FROM (expires_at - created_at)) / 60) FROM public.channel_link_nonce WHERE nonce_hash = ${q(stored.nonce_hash)}`));
  assert.equal(ttlMinutes, 10);
  assert.equal(json(B, 'authenticated', `SELECT public.channel_binding_status('telegram')`), null);
  assert.equal(json(null, 'service_role', `SELECT public.channel_binding_for(${q(B)}, 'telegram')`), null);
  // A second begin retires the first code: the old one is no longer accepted.
  const begun2 = json(B, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  assert.notEqual(begun2.nonce, begun.nonce);
  assert.equal(sql(`SELECT count(*) FROM public.channel_link_nonce WHERE user_id = ${q(B)}`), '1');
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begun.nonce)}, '4242')`), { ok: false, code: 'CHANNEL_LINK_INVALID' });
  // Wrong nonce (unknown) and an expired code are refused and nothing is written.
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q('z'.repeat(43))}, '4242')`), { ok: false, code: 'CHANNEL_LINK_INVALID' });
  sql(`UPDATE public.channel_link_nonce SET expires_at = now() - interval '1 second' WHERE user_id = ${q(B)}`);
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begun2.nonce)}, '4242')`), { ok: false, code: 'CHANNEL_LINK_INVALID' });
  assert.equal(sql(`SELECT count(*) FROM public.channel_binding`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.channel_identities`), '0');
  sql(`UPDATE public.channel_link_nonce SET expires_at = now() + interval '5 minutes' WHERE user_id = ${q(B)}`);
  // Valid code: binding and identity are written, verified, and audited; the code is consumed.
  let linked = json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begun2.nonce)}, '4242')`);
  assert.equal(linked.ok, true); assert.equal(linked.user_id, B); assert.equal(linked.external_id, '4242'); assert.ok(linked.verified_at);
  assert.notEqual(sql(`SELECT used_at FROM public.channel_link_nonce WHERE nonce_hash = ${q(sha256(begun2.nonce))}`), '');
  // Reuse of the consumed code is refused.
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begun2.nonce)}, '9999')`), { ok: false, code: 'CHANNEL_LINK_INVALID' });
  let binding = json(null, 'service_role', `SELECT public.channel_binding_for(${q(B)}, 'telegram')`);
  assert.equal(binding.external_id, '4242'); assert.ok(binding.verified_at);
  assert.equal(sql(`SELECT verified_by_nonce FROM public.channel_binding WHERE user_id = ${q(B)}`), sha256(begun2.nonce));
  assert.deepEqual(JSON.parse(sql(as(B, 'authenticated', `SELECT jsonb_agg(jsonb_build_object('channel', channel, 'external_id', external_id)) FROM public.channel_identities`))),
    [{ channel: 'telegram', external_id: '4242' }]);
  assert.equal(json(B, 'authenticated', `SELECT public.channel_binding_status('telegram')`).external_id, '4242');
  assert.equal(json(A, 'authenticated', `SELECT public.channel_binding_status('telegram')`), null);
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id = ${q(B)} AND event = 'channel.link_begun'`), '2');
  assert.deepEqual(JSON.parse(sql(`SELECT payload FROM public.audit_log WHERE user_id = ${q(B)} AND event = 'channel.linked'`)), { channel: 'telegram', external_id: '4242', via: 'link' });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE payload::text LIKE '%' || ${q(begun2.nonce)} || '%'`), '0');

  // ── one external id belongs to one user; re-linking the same user replaces the identity ─────
  const begunA = json(A, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begunA.nonce)}, '4242')`), { ok: false, code: 'CHANNEL_BINDING_CONFLICT' });
  assert.equal(json(null, 'service_role', `SELECT public.channel_binding_for(${q(A)}, 'telegram')`), null);
  assert.equal(sql(`SELECT count(*) FROM public.channel_identities WHERE user_id = ${q(A)}`), '0');
  // (the conflicting attempt consumed the code: a new one is needed)
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begunA.nonce)}, '5555')`), { ok: false, code: 'CHANNEL_LINK_INVALID' });
  const begunA2 = json(A, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  assert.equal(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begunA2.nonce)}, '5555')`).ok, true);
  const begunB3 = json(B, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  linked = json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begunB3.nonce)}, '4343')`);
  assert.equal(linked.external_id, '4343');
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_agg(external_id ORDER BY external_id) FROM public.channel_identities WHERE user_id = ${q(B)}`)), ['4343']);
  assert.equal(sql(`SELECT count(*) FROM public.channel_binding WHERE user_id = ${q(B)}`), '1');
  assert.ok(json(null, 'service_role', `SELECT public.channel_binding_for(${q(B)}, 'telegram')`).verified_at);

  // ── trigger: a change to channel_identities.external_id un-verifies, a delete too ──────────
  sql(as(null, 'service_role', `UPDATE public.channel_identities SET external_id = '4444' WHERE user_id = ${q(B)} AND channel = 'telegram'`));
  binding = json(null, 'service_role', `SELECT public.channel_binding_for(${q(B)}, 'telegram')`);
  assert.deepEqual(binding, { external_id: '4343', verified_at: null, revoked_at: null }); // row stays, verification is gone
  assert.equal(sql(`SELECT verified_by_nonce IS NULL FROM public.channel_binding WHERE user_id = ${q(B)}`), 't');
  // Metadata-only updates do not un-verify.
  sql(as(null, 'service_role', `UPDATE public.channel_identities SET metadata = '{"note":1}' WHERE user_id = ${q(A)}`));
  assert.ok(json(null, 'service_role', `SELECT public.channel_binding_for(${q(A)}, 'telegram')`).verified_at);
  sql(as(null, 'service_role', `DELETE FROM public.channel_identities WHERE user_id = ${q(A)}`));
  assert.equal(json(null, 'service_role', `SELECT public.channel_binding_for(${q(A)}, 'telegram')`).verified_at, null);

  // ── channel_unbind: explicit revocation keeps the row (never "never bound" again) ───────────
  assert.deepEqual(json(B, 'authenticated', `SELECT public.channel_unbind('telegram')`), { ok: true, channel: 'telegram', removed: true });
  binding = json(null, 'service_role', `SELECT public.channel_binding_for(${q(B)}, 'telegram')`);
  assert.equal(binding.external_id, '4343'); assert.equal(binding.verified_at, null); assert.ok(binding.revoked_at);
  assert.equal(json(B, 'authenticated', `SELECT public.channel_binding_status('telegram')`), null); // the settings page shows "not bound"
  assert.equal(sql(`SELECT count(*) FROM public.channel_identities WHERE user_id = ${q(B)}`), '0');
  assert.deepEqual(json(B, 'authenticated', `SELECT public.channel_unbind('telegram')`), { ok: true, channel: 'telegram', removed: false });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id = ${q(B)} AND event = 'channel.unlinked'`), '1');
  assert.equal(sql(`SELECT count(*) FROM public.channel_binding WHERE user_id = ${q(A)} AND revoked_at IS NULL`), '1'); // untouched
  // A revoked id is free for another user, and re-linking clears the revocation.
  const begunA3 = json(A, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  assert.equal(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begunA3.nonce)}, '4343')`).ok, true);
  const begunB4 = json(B, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begunB4.nonce)}, '4343')`), { ok: false, code: 'CHANNEL_BINDING_CONFLICT' });
  const begunB5 = json(B, 'authenticated', `SELECT public.channel_link_begin('telegram')`);
  assert.equal(json(null, 'service_role', `SELECT public.channel_link_complete('telegram', ${q(begunB5.nonce)}, '4545')`).ok, true);
  binding = json(null, 'service_role', `SELECT public.channel_binding_for(${q(B)}, 'telegram')`);
  assert.equal(binding.external_id, '4545'); assert.ok(binding.verified_at); assert.equal(binding.revoked_at, null);
  json(B, 'authenticated', `SELECT public.channel_unbind('telegram')`);
  sql(as(A, 'authenticated', `SELECT public.channel_unbind('telegram')`));

  // ── concurrency (Codex round 3): unbind overlapping a link completion never leaves a verified
  //    binding behind. Both mutations take the (user, channel) lock first.
  const beginB = () => json(B, 'authenticated', `SELECT public.channel_link_begin('telegram')`).nonce;
  const completeB = nonce => sessionSql(`SET ROLE service_role; SELECT public.channel_link_complete('telegram', ${q(nonce)}, '4646');`).then(JSON.parse);
  const unbindB = () => sessionSql(`${as(B, 'authenticated', 'BEGIN;')} SELECT public.channel_unbind('telegram'); SELECT pg_sleep(0.6); COMMIT;`).then(out => JSON.parse(out.split('\n')[0]));
  // (a) unbind starts first and holds the lock: completion waits, then finds the code gone.
  let nonce = beginB();
  let pendingUnbind = unbindB(); await sleep(150);
  let completed = await completeB(nonce);
  assert.deepEqual(completed, { ok: false, code: 'CHANNEL_LINK_INVALID' });
  await pendingUnbind;
  assert.equal(sql(`SELECT count(*) FROM public.channel_binding WHERE user_id = ${q(B)} AND verified_at IS NOT NULL`), '0');
  // (b) completion starts first and holds the lock: unbind waits, then revokes the new binding.
  nonce = beginB();
  const pendingComplete = sessionSql(`BEGIN; SET LOCAL ROLE service_role; SELECT public.channel_link_complete('telegram', ${q(nonce)}, '4646'); SELECT pg_sleep(0.6); COMMIT;`).then(out => JSON.parse(out.split('\n')[0]));
  await sleep(150);
  const unbound = await sessionSql(as(B, 'authenticated', `SELECT public.channel_unbind('telegram')`)).then(JSON.parse);
  completed = await pendingComplete;
  assert.equal(completed.ok, true); assert.equal(completed.external_id, '4646');
  assert.deepEqual(unbound, { ok: true, channel: 'telegram', removed: true });
  binding = json(null, 'service_role', `SELECT public.channel_binding_for(${q(B)}, 'telegram')`);
  assert.equal(binding.verified_at, null); assert.ok(binding.revoked_at);
  assert.equal(sql(`SELECT count(*) FROM public.channel_identities WHERE user_id = ${q(B)}`), '0');

  // ── admin_bind_channel: operator bootstrap for the owner ───────────────────────────────────
  sql(`UPDATE public.profiles SET role = 'admin' WHERE id = ${q(OWNER)}`);
  const adminBind = (who, role, user, ext, actor = null) => `SELECT public.admin_bind_channel(${q(user)}, 'telegram', ${q(ext)}, ${q(actor)})`;
  fails(as(B, 'authenticated', adminBind(B, 'authenticated', OWNER, '1001')), /ACCESS_ADMIN_REQUIRED/);
  fails(as(null, 'service_role', adminBind(null, 'service_role', OWNER, '1001')), /ACCESS_AUTH_REQUIRED/);
  fails(as(null, 'service_role', adminBind(null, 'service_role', OWNER, '1001', B)), /ACCESS_ADMIN_REQUIRED/);
  fails(as(B, 'authenticated', adminBind(B, 'authenticated', OWNER, '1001', OWNER)), /ACCESS_FORBIDDEN/);
  fails(as(null, 'anon', adminBind(null, 'anon', OWNER, '1001')));
  fails(as(OWNER, 'authenticated', adminBind(OWNER, 'authenticated', OWNER, 'bad id!')), /INVALID_INPUT/);
  assert.equal(sql(`SELECT count(*) FROM public.channel_binding WHERE user_id = ${q(OWNER)}`), '0');
  assert.deepEqual(json(OWNER, 'authenticated', adminBind(OWNER, 'authenticated', randomUUID(), '1001')), { ok: false, code: 'CHANNEL_USER_NOT_FOUND' });
  assert.deepEqual(json(OWNER, 'authenticated', adminBind(OWNER, 'authenticated', A, '5555')).ok, true); // A re-bound by the admin
  assert.deepEqual(json(OWNER, 'authenticated', adminBind(OWNER, 'authenticated', OWNER, '5555')), { ok: false, code: 'CHANNEL_BINDING_CONFLICT' }); // A's live id
  assert.deepEqual(json(OWNER, 'authenticated', adminBind(OWNER, 'authenticated', OWNER, '4545')).ok, true); // B's revoked id is free
  assert.equal(sql(`SELECT revoked_at IS NULL AND verified_at IS NOT NULL FROM public.channel_binding WHERE user_id = ${q(OWNER)}`), 't');
  let bound = json(OWNER, 'authenticated', adminBind(OWNER, 'authenticated', OWNER, '1001'));
  assert.equal(bound.ok, true); assert.equal(bound.user_id, OWNER); assert.ok(bound.verified_at);
  assert.equal(sql(`SELECT verified_by_nonce IS NULL FROM public.channel_binding WHERE user_id = ${q(OWNER)}`), 't');
  bound = json(null, 'service_role', adminBind(null, 'service_role', OWNER, '1001', OWNER)); // service acting for the admin, idempotent
  assert.equal(bound.ok, true);
  assert.deepEqual(json(null, 'service_role', `SELECT public.channel_binding_for(${q(OWNER)}, 'telegram')`).external_id, '1001');
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id = ${q(OWNER)} AND event = 'channel.admin_bound'`), '4');
  assert.deepEqual(JSON.parse(sql(`SELECT payload FROM public.audit_log WHERE event = 'channel.admin_bound' ORDER BY id LIMIT 1`)), { user_id: A, channel: 'telegram', external_id: '5555' });

  // ── feature_grant_users ────────────────────────────────────────────────────────────────────
  sql(`INSERT INTO public.feature_grant(user_id, feature, granted_by) VALUES (${q(A)}, 'brain_reading', ${q(OWNER)}), (${q(B)}, 'brain_machine', ${q(OWNER)})`);
  assert.deepEqual(JSON.parse(sql(as(null, 'service_role', `SELECT jsonb_agg(user_id) FROM public.feature_grant_users('brain_reading')`))), [OWNER, A]);
  assert.deepEqual(JSON.parse(sql(as(null, 'service_role', `SELECT jsonb_agg(user_id) FROM public.feature_grant_users('brain_machine')`))), [OWNER, B]);
  assert.equal(sql(as(null, 'service_role', `SELECT count(*) FROM public.feature_grant_users('nothing')`)), '0');
  assert.equal(sql(as(null, 'service_role', `SELECT count(*) FROM public.feature_grant_users(NULL)`)), '0');

  // ── deleting the user cascades ─────────────────────────────────────────────────────────────
  sql(`DELETE FROM auth.users WHERE id = ${q(A)}`);
  assert.equal(sql(`SELECT count(*) FROM public.channel_binding WHERE user_id = ${q(A)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.channel_link_nonce WHERE user_id = ${q(A)}`), '0');

  // ── rollback removes everything added and restores client writes ─────────────────────────
  sql(file(rollback)); sql(file(rollback));
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE proname LIKE 'channel_%' OR proname = 'admin_bind_channel' OR proname = 'feature_grant_users'`), '0');
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE proname = 'channel_binding_lock'`), '0');
  assert.equal(sql(`SELECT count(*) FROM pg_tables WHERE tablename IN ('channel_binding', 'channel_link_nonce')`), '0');
  assert.equal(sql(`SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_channel_identities_unverify'`), '0');
  sql(as(B, 'authenticated', `INSERT INTO public.channel_identities(user_id, channel, external_id) VALUES (${q(B)}, 'telegram', 'after-rollback')`));
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE event LIKE 'channel.%'`), '18');
  console.log('PASS: channel_identities is read-only for clients, /link codes are hashed, single-use and expire in 10 minutes, bindings are RPC-only and un-verified on external_id change, admin_bind_channel is admin-only and audited, feature_grant_users is service-only, and the rollback is complete.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
