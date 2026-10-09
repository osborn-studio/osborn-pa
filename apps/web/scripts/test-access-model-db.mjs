import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-knowledge-reading-outcome-db). No
// application environment, credentials, provider or production database. All users, tokens and
// principals are synthetic and generated in-test.
// Proves the second-user access model (P0-a1): feature grants behind service-only RPC, hashed
// personal API tokens issued/revoked only through RPC with the hash hidden from clients, service
// principals with tenant scope, admin RPCs gated by profiles.role with an audit trail, the owner
// admin + 18-grant bootstrap, idempotent migration and a complete rollback.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_access_model_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern = /permission denied/) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, `Expected SQL failure for: ${statement}`); assert.match(String(failure.stderr || failure.message), pattern);
};
// Runs a statement the way PostgREST would: the JWT subject (or none) and the database role.
const as = (who, role, statement) => `SET request.jwt.claim.sub = ${q(who ?? '')}; SET ROLE ${role}; ${statement}`;
const json = (who, role, statement) => JSON.parse(sql(as(who, role, statement)));
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9'; // the owner constant from articles_queue_user_id_part_a
const FEATURES = ['knowledge_reader', 'knowledge_capture', 'pa_shell_v3', 'knowledge_source_settings', 'life_completion',
  'brain_machine', 'brain_reading', 'brain_daily_loop', 'brain_daily_automation', 'brain_auto_analysis', 'brain_policy_control',
  'brain_jev_grants', 'knowledge_digest', 'semantic_search', 'workspaces', 'article_quality', 'translate', 'digest'];
const B = randomUUID();
const migration = '../../../supabase/migrations/20261010100000_access_model.sql';
const rollback = '../../../supabase/rollbacks/20261010100000_access_model.sql';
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
    INSERT INTO auth.users(id,email) VALUES(${q(OWNER)},'owner@synthetic.test'),(${q(B)},'b@synthetic.test');`);
  sql(file('../../../supabase/migrations/20260703191700_multi_tenant_tables.sql'));
  sql(file('../../../supabase/migrations/20260904090000_account_profiles.sql'));
  // Supabase grants clients table privileges by default; the migration must take them back itself.
  sql(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.api_tokens, public.audit_log TO anon, authenticated, service_role;`);
  assert.equal(sql(`SELECT count(*) FROM public.profiles WHERE role='admin'`), '0');

  // The migration is idempotent: applying it twice leaves exactly the same state.
  sql(file(migration)); sql(file(migration));

  // Owner bootstrap: exactly one admin (the owner) and exactly the reviewed 18 grants.
  assert.equal(sql(`SELECT string_agg(id::text, ',') FROM public.profiles WHERE role='admin'`), OWNER);
  assert.deepEqual(JSON.parse(sql(`SELECT coalesce(jsonb_agg(feature ORDER BY feature), '[]') FROM public.feature_grant WHERE user_id=${q(OWNER)}`)),
    [...FEATURES].sort());
  assert.equal(sql(`SELECT count(*) FROM public.feature_grant WHERE user_id<>${q(OWNER)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.feature_grant WHERE granted_by IS DISTINCT FROM ${q(OWNER)}`), '0');

  // Every new function is SECURITY DEFINER with an empty search_path.
  const functions = ['has_feature', 'issue_api_token', 'revoke_api_token', 'resolve_api_token', 'resolve_service_principal',
    'admin_grant_feature', 'admin_revoke_feature', 'admin_register_service_principal', 'admin_revoke_service_principal'];
  assert.equal(sql(`SELECT count(DISTINCT proname) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname = ANY(${q('{' + functions.join(',') + '}')}::text[])
    AND prosecdef AND 'search_path=""' = ANY(proconfig)`), String(functions.length));
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname = ANY(${q('{' + functions.join(',') + '}')}::text[])
    AND (prosecdef IS FALSE OR proconfig IS NULL OR NOT ('search_path=""' = ANY(proconfig)))`), '0');
  assert.equal(sql(`SELECT provolatile FROM pg_proc WHERE proname='has_feature'`), 's');

  // Tables: RLS on, no policies, no client or service access (RPC only).
  for (const table of ['feature_grant', 'service_principal']) {
    assert.equal(sql(`SELECT relrowsecurity FROM pg_class WHERE oid='public.${table}'::regclass`), 't');
    assert.equal(sql(`SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='${table}'`), '0');
    for (const role of ['anon', 'authenticated', 'service_role']) {
      fails(as(B, role, `SELECT count(*) FROM public.${table}`));
      fails(as(B, role, `INSERT INTO public.${table} DEFAULT VALUES`));
    }
  }

  // has_feature: service-only, fail closed on unknown users and null input.
  const has = (user, feature) => sql(as(null, 'service_role', `SELECT public.has_feature(${user === null ? 'NULL' : q(user)}, ${q(feature)})`));
  assert.equal(has(OWNER, 'knowledge_reader'), 't');
  assert.equal(has(OWNER, 'translate'), 't');
  assert.equal(has(B, 'knowledge_reader'), 'f');
  assert.equal(has(OWNER, 'not_granted'), 'f');
  assert.equal(has(null, 'knowledge_reader'), 'f');
  assert.equal(has(randomUUID(), 'knowledge_reader'), 'f');
  for (const role of ['anon', 'authenticated']) fails(as(B, role, `SELECT public.has_feature(${q(B)}, 'knowledge_reader')`));

  // api_tokens: clients keep reading their own rows without the hash and lose direct writes.
  assert.equal(sql(`SELECT relrowsecurity FROM pg_class WHERE oid='public.api_tokens'::regclass`), 't');
  assert.deepEqual(json(B, 'authenticated', `SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT id, user_id, name, scopes, kind, label, created_at, last_used_at, revoked_at FROM public.api_tokens) t`), []);
  fails(as(B, 'authenticated', `SELECT token_hash FROM public.api_tokens`));
  fails(as(B, 'authenticated', `SELECT * FROM public.api_tokens`));
  fails(as(B, 'authenticated', `INSERT INTO public.api_tokens(user_id, name, token_hash) VALUES (${q(B)}, 'direct', repeat('a', 64))`));
  fails(as(B, 'authenticated', `UPDATE public.api_tokens SET name='x' WHERE user_id=${q(B)}`));
  fails(as(B, 'authenticated', `DELETE FROM public.api_tokens WHERE user_id=${q(B)}`));
  fails(as(null, 'anon', `SELECT id FROM public.api_tokens`));
  assert.equal(sql(`SELECT count(*) FROM public.api_tokens`), '0');

  // issue_api_token: the plaintext is returned exactly once, only the sha256 hex is stored.
  const issue = (who, kind, label) => json(who, 'authenticated', `SELECT public.issue_api_token(${q(kind)}, ${label === null ? 'NULL' : q(label)})`);
  const first = issue(B, 'clipper', '  Mac mini Safari  ');
  assert.equal(first.ok, true);
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.kind, 'clipper');
  assert.equal(first.label, 'Mac mini Safari');
  assert.ok(first.id && first.created_at);
  assert.equal(sql(`SELECT user_id::text || '|' || token_hash || '|' || kind || '|' || name || '|' || coalesce(label,'') || '|' || (revoked_at IS NULL)::text FROM public.api_tokens WHERE id=${q(first.id)}`),
    `${B}|${sha256(first.token)}|clipper|Mac mini Safari|Mac mini Safari|true`);
  assert.equal(sql(`SELECT count(*) FROM public.api_tokens WHERE token_hash=${q(first.token)}`), '0');
  assert.deepEqual(JSON.parse(sql(`SELECT payload FROM public.audit_log WHERE user_id=${q(B)} AND event='token.issued'`)),
    { id: first.id, kind: 'clipper', label: 'Mac mini Safari' });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE payload::text LIKE '%' || ${q(first.token)} || '%' OR payload::text LIKE '%' || ${q(sha256(first.token))} || '%'`), '0');
  // B reads back her own row (no hash column) and nobody else's.
  const mine = json(B, 'authenticated', `SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT id, kind, label, revoked_at FROM public.api_tokens) t`);
  assert.deepEqual(mine, [{ id: first.id, kind: 'clipper', label: 'Mac mini Safari', revoked_at: null }]);
  assert.deepEqual(json(OWNER, 'authenticated', `SELECT coalesce(jsonb_agg(t), '[]') FROM (SELECT id FROM public.api_tokens) t`), []);
  // Null label falls back to the kind; a long label is refused; bad kinds and callers are refused.
  const unlabeled = issue(B, 'bot', null);
  assert.equal(unlabeled.label, null);
  assert.equal(sql(`SELECT name FROM public.api_tokens WHERE id=${q(unlabeled.id)}`), 'bot');
  fails(as(B, 'authenticated', `SELECT public.issue_api_token('clipper', repeat('x', 81))`), /INVALID_INPUT/);
  fails(as(B, 'authenticated', `SELECT public.issue_api_token('calendar_feed', 'x')`), /TOKEN_KIND_INVALID/);
  fails(as(B, 'authenticated', `SELECT public.issue_api_token(NULL, 'x')`), /TOKEN_KIND_INVALID/);
  fails(as(null, 'anon', `SELECT public.issue_api_token('clipper', 'x')`));
  fails(as(null, 'service_role', `SELECT public.issue_api_token('clipper', 'x')`), /ACCESS_AUTH_REQUIRED/);
  fails(as(null, 'authenticated', `SELECT public.issue_api_token('clipper', 'x')`), /ACCESS_AUTH_REQUIRED/);
  // Two tokens never collide and every token is distinct.
  const second = issue(B, 'clipper', 'Chrome');
  assert.notEqual(second.token, first.token);

  // TOKEN_LIMIT: at most 10 unrevoked tokens per user per kind; other kinds and users unaffected.
  const clipperTokens = [first, second];
  for (let i = clipperTokens.length; i < 10; i++) clipperTokens.push(issue(B, 'clipper', `clipper-${i}`));
  assert.ok(clipperTokens.every(t => t.ok === true));
  assert.deepEqual(issue(B, 'clipper', 'eleventh'), { ok: false, code: 'TOKEN_LIMIT' });
  assert.equal(sql(`SELECT count(*) FROM public.api_tokens WHERE user_id=${q(B)} AND kind='clipper'`), '10');
  assert.equal(issue(B, 'ima_connector', 'ima').ok, true);
  assert.equal(issue(OWNER, 'clipper', 'owner clipper').ok, true);

  // resolve_api_token: service-only, hash in, {user_id, kind} out, last_used_at throttled to once a minute.
  const resolve = hash => json(null, 'service_role', `SELECT public.resolve_api_token(${q(hash)})`);
  const resolved = resolve(sha256(first.token));
  assert.deepEqual(resolved, { ok: true, id: first.id, user_id: B, kind: 'clipper' });
  const usedAt = sql(`SELECT last_used_at FROM public.api_tokens WHERE id=${q(first.id)}`);
  assert.ok(usedAt);
  resolve(sha256(first.token));
  assert.equal(sql(`SELECT last_used_at FROM public.api_tokens WHERE id=${q(first.id)}`), usedAt);
  sql(`UPDATE public.api_tokens SET last_used_at = now() - interval '2 minutes' WHERE id=${q(first.id)}`);
  resolve(sha256(first.token));
  assert.equal(sql(`SELECT last_used_at > now() - interval '1 minute' FROM public.api_tokens WHERE id=${q(first.id)}`), 't');
  assert.deepEqual(resolve(sha256(randomBytes(32).toString('base64url'))), { ok: false, code: 'NOT_FOUND' });
  fails(as(null, 'service_role', `SELECT public.resolve_api_token(${q(first.token)})`), /INVALID_INPUT/);
  fails(as(null, 'service_role', `SELECT public.resolve_api_token(NULL)`), /INVALID_INPUT/);
  fails(as(null, 'service_role', `SELECT public.resolve_api_token(${q(sha256(first.token).toUpperCase())})`), /INVALID_INPUT/);
  for (const role of ['anon', 'authenticated']) fails(as(B, role, `SELECT public.resolve_api_token(${q(sha256(first.token))})`));

  // revoke_api_token: only the owner of the token; revoked tokens stop resolving and free the limit.
  const revoke = (who, id) => json(who, 'authenticated', `SELECT public.revoke_api_token(${q(id)})`);
  assert.deepEqual(revoke(OWNER, first.id), { ok: false, code: 'NOT_FOUND' });
  assert.equal(resolve(sha256(first.token)).ok, true);
  const revokedResult = revoke(B, first.id);
  assert.equal(revokedResult.ok, true);
  assert.ok(revokedResult.revoked_at);
  assert.deepEqual(resolve(sha256(first.token)), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(revoke(B, first.id), revokedResult);
  assert.deepEqual(revoke(B, randomUUID()), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(JSON.parse(sql(`SELECT payload FROM public.audit_log WHERE user_id=${q(B)} AND event='token.revoked'`)), { id: first.id, kind: 'clipper' });
  assert.equal(sql(as(B, 'authenticated', `SELECT revoked_at IS NOT NULL FROM public.api_tokens WHERE id=${q(first.id)}`)), 't');
  assert.equal(issue(B, 'clipper', 'after revoke').ok, true);
  assert.deepEqual(issue(B, 'clipper', 'twelfth'), { ok: false, code: 'TOKEN_LIMIT' });
  fails(as(null, 'service_role', `SELECT public.revoke_api_token(${q(second.id)})`), /ACCESS_AUTH_REQUIRED/);
  fails(as(null, 'anon', `SELECT public.revoke_api_token(${q(second.id)})`));

  // admin_*: callable by authenticated, but only an admin profile may act; every action is audited.
  const grant = (who, role, user, feature, actor) => as(who, role, `SELECT public.admin_grant_feature(${q(user)}, ${q(feature)}${actor ? ', ' + q(actor) : ''})`);
  fails(grant(B, 'authenticated', B, 'knowledge_reader'), /ACCESS_ADMIN_REQUIRED/);
  fails(grant(B, 'authenticated', B, 'knowledge_reader', OWNER), /ACCESS_FORBIDDEN/);
  fails(grant(null, 'anon', B, 'knowledge_reader'));
  fails(grant(null, 'service_role', B, 'knowledge_reader'), /ACCESS_AUTH_REQUIRED/);
  fails(grant(null, 'service_role', B, 'knowledge_reader', B), /ACCESS_ADMIN_REQUIRED/);
  fails(grant(null, 'authenticated', B, 'knowledge_reader', OWNER), /ACCESS_FORBIDDEN/);
  assert.equal(has(B, 'knowledge_reader'), 'f');
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE event LIKE 'access.%'`), '0');
  assert.deepEqual(JSON.parse(sql(grant(OWNER, 'authenticated', B, 'knowledge_reader'))), { ok: true, user_id: B, feature: 'knowledge_reader', granted: true });
  assert.equal(has(B, 'knowledge_reader'), 't');
  assert.deepEqual(JSON.parse(sql(grant(OWNER, 'authenticated', B, 'knowledge_reader'))), { ok: true, user_id: B, feature: 'knowledge_reader', granted: false });
  assert.deepEqual(JSON.parse(sql(grant(OWNER, 'authenticated', B, 'knowledge_reader', OWNER))), { ok: true, user_id: B, feature: 'knowledge_reader', granted: false });
  assert.equal(sql(`SELECT granted_by::text FROM public.feature_grant WHERE user_id=${q(B)} AND feature='knowledge_reader'`), OWNER);
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id=${q(OWNER)} AND event='access.feature_granted' AND payload=${q(JSON.stringify({ user_id: B, feature: 'knowledge_reader' }))}::jsonb`), '1');
  // The service path acts on behalf of an explicit admin actor.
  assert.deepEqual(JSON.parse(sql(grant(null, 'service_role', B, 'translate', OWNER))), { ok: true, user_id: B, feature: 'translate', granted: true });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id=${q(OWNER)} AND event='access.feature_granted' AND payload->>'feature'='translate'`), '1');
  fails(grant(OWNER, 'authenticated', B, 'Knowledge-Reader'), /INVALID_INPUT/);
  fails(grant(OWNER, 'authenticated', B, 'x'), /INVALID_INPUT/);
  fails(grant(OWNER, 'authenticated', B, '3d_view'), /INVALID_INPUT/);
  fails(grant(OWNER, 'authenticated', B, 'a'.repeat(41)), /INVALID_INPUT/);
  assert.deepEqual(JSON.parse(sql(grant(OWNER, 'authenticated', randomUUID(), 'translate'))), { ok: false, code: 'ACCESS_USER_NOT_FOUND' });
  const revokeFeature = (who, role, user, feature, actor) => as(who, role, `SELECT public.admin_revoke_feature(${q(user)}, ${q(feature)}${actor ? ', ' + q(actor) : ''})`);
  fails(revokeFeature(B, 'authenticated', B, 'knowledge_reader'), /ACCESS_ADMIN_REQUIRED/);
  assert.deepEqual(JSON.parse(sql(revokeFeature(OWNER, 'authenticated', B, 'translate'))), { ok: true, user_id: B, feature: 'translate', revoked: true });
  assert.deepEqual(JSON.parse(sql(revokeFeature(OWNER, 'authenticated', B, 'translate'))), { ok: true, user_id: B, feature: 'translate', revoked: false });
  assert.equal(has(B, 'translate'), 'f');
  assert.equal(has(B, 'knowledge_reader'), 't');
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id=${q(OWNER)} AND event='access.feature_revoked' AND payload=${q(JSON.stringify({ user_id: B, feature: 'translate' }))}::jsonb`), '1');
  // A's own grants are untouched by all of the above.
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_agg(feature ORDER BY feature) FROM public.feature_grant WHERE user_id=${q(OWNER)}`)), [...FEATURES].sort());

  // Service principals: registered by an admin with a hash and tenant scope; resolved by service_role only.
  const principalToken = randomBytes(32).toString('base64url');
  const register = (who, role, kind, hash, scope, label, actor) => as(who, role,
    `SELECT public.admin_register_service_principal(${q(kind)}, ${hash === null ? 'NULL' : q(hash)}, ${q(JSON.stringify(scope))}::jsonb, ${label === null ? 'NULL' : q(label)}${actor ? ', ' + q(actor) : ''})`);
  fails(register(B, 'authenticated', 'owner_integration', sha256(principalToken), { users: [OWNER] }, 'integration'), /ACCESS_ADMIN_REQUIRED/);
  fails(register(null, 'anon', 'owner_integration', sha256(principalToken), { users: [OWNER] }, 'integration'));
  fails(register(OWNER, 'authenticated', 'cron', sha256(principalToken), { users: [OWNER] }, 'integration'), /INVALID_INPUT/);
  fails(register(OWNER, 'authenticated', 'owner_integration', principalToken, { users: [OWNER] }, 'integration'), /INVALID_INPUT/);
  fails(register(OWNER, 'authenticated', 'owner_integration', null, { users: [OWNER] }, 'integration'), /INVALID_INPUT/);
  fails(register(OWNER, 'authenticated', 'owner_integration', sha256(principalToken), [OWNER], 'integration'), /INVALID_INPUT/);
  fails(register(OWNER, 'authenticated', 'owner_integration', sha256(principalToken), { users: [OWNER] }, 'x'.repeat(81)), /INVALID_INPUT/);
  assert.equal(sql(`SELECT count(*) FROM public.service_principal`), '0');
  const principal = JSON.parse(sql(register(OWNER, 'authenticated', 'owner_integration', sha256(principalToken), { users: [OWNER] }, 'integration')));
  assert.equal(principal.ok, true);
  assert.equal(principal.kind, 'owner_integration');
  assert.equal(principal.label, 'integration');
  assert.ok(principal.id && principal.created_at);
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_build_object('created_by', created_by, 'token_hash', token_hash, 'tenant_scope', tenant_scope, 'revoked_at', revoked_at) FROM public.service_principal WHERE id=${q(principal.id)}`)),
    { created_by: OWNER, token_hash: sha256(principalToken), tenant_scope: { users: [OWNER] }, revoked_at: null });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id=${q(OWNER)} AND event='access.principal_registered' AND payload=${q(JSON.stringify({ id: principal.id, kind: 'owner_integration', label: 'integration', tenant_scope: { users: [OWNER] } }))}::jsonb`), '1');
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE payload::text LIKE '%' || ${q(sha256(principalToken))} || '%'`), '0');
  assert.deepEqual(JSON.parse(sql(register(OWNER, 'authenticated', 'brain_worker', sha256(principalToken), {}, null))), { ok: false, code: 'ACCESS_PRINCIPAL_EXISTS' });
  const worker = JSON.parse(sql(register(null, 'service_role', 'brain_worker', sha256('worker-' + principalToken), { users: [OWNER, B] }, null, OWNER)));
  assert.equal(worker.ok, true);
  assert.equal(worker.label, null);
  const resolvePrincipal = hash => json(null, 'service_role', `SELECT public.resolve_service_principal(${q(hash)})`);
  assert.deepEqual(resolvePrincipal(sha256(principalToken)), { ok: true, id: principal.id, kind: 'owner_integration', tenant_scope: { users: [OWNER] } });
  const principalUsedAt = sql(`SELECT last_used_at FROM public.service_principal WHERE id=${q(principal.id)}`);
  assert.ok(principalUsedAt);
  resolvePrincipal(sha256(principalToken));
  assert.equal(sql(`SELECT last_used_at FROM public.service_principal WHERE id=${q(principal.id)}`), principalUsedAt);
  sql(`UPDATE public.service_principal SET last_used_at = now() - interval '2 minutes' WHERE id=${q(principal.id)}`);
  resolvePrincipal(sha256(principalToken));
  assert.equal(sql(`SELECT last_used_at > now() - interval '1 minute' FROM public.service_principal WHERE id=${q(principal.id)}`), 't');
  assert.deepEqual(resolvePrincipal(sha256('unknown')), { ok: false, code: 'NOT_FOUND' });
  fails(as(null, 'service_role', `SELECT public.resolve_service_principal(${q(principalToken)})`), /INVALID_INPUT/);
  for (const role of ['anon', 'authenticated']) fails(as(OWNER, role, `SELECT public.resolve_service_principal(${q(sha256(principalToken))})`));
  // A personal token hash never resolves as a principal and vice versa.
  assert.deepEqual(resolvePrincipal(sha256(second.token)), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(resolve(sha256(principalToken)), { ok: false, code: 'NOT_FOUND' });
  const revokePrincipal = (who, role, id, actor) => as(who, role, `SELECT public.admin_revoke_service_principal(${q(id)}${actor ? ', ' + q(actor) : ''})`);
  fails(revokePrincipal(B, 'authenticated', principal.id), /ACCESS_ADMIN_REQUIRED/);
  fails(revokePrincipal(null, 'service_role', principal.id, B), /ACCESS_ADMIN_REQUIRED/);
  assert.equal(resolvePrincipal(sha256(principalToken)).ok, true);
  const principalRevoked = JSON.parse(sql(revokePrincipal(OWNER, 'authenticated', principal.id)));
  assert.equal(principalRevoked.ok, true);
  assert.ok(principalRevoked.revoked_at);
  assert.deepEqual(resolvePrincipal(sha256(principalToken)), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(JSON.parse(sql(revokePrincipal(OWNER, 'authenticated', principal.id))), principalRevoked);
  assert.deepEqual(JSON.parse(sql(revokePrincipal(null, 'service_role', randomUUID(), OWNER))), { ok: false, code: 'NOT_FOUND' });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE user_id=${q(OWNER)} AND event='access.principal_revoked' AND payload=${q(JSON.stringify({ id: principal.id, kind: 'owner_integration' }))}::jsonb`), '1');
  assert.equal(resolvePrincipal(sha256('worker-' + principalToken)).ok, true);
  // Audit rows are attributed to the acting admin, never to the subject.
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE event LIKE 'access.%' AND user_id<>${q(OWNER)}`), '0');

  // Deleting a user cascades its grants and tokens.
  const C = randomUUID();
  sql(`INSERT INTO auth.users(id,email) VALUES(${q(C)},'c@synthetic.test')`);
  sql(grant(OWNER, 'authenticated', C, 'knowledge_reader'));
  issue(C, 'bot', 'c-bot');
  sql(`DELETE FROM auth.users WHERE id=${q(C)}`);
  assert.equal(sql(`SELECT count(*) FROM public.feature_grant WHERE user_id=${q(C)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.api_tokens WHERE user_id=${q(C)}`), '0');

  // Rollback: every added object disappears, pre-existing columns and audit rows stay, the owner is a user again.
  const auditRows = sql(`SELECT count(*) FROM public.audit_log`);
  sql(file(rollback)); sql(file(rollback));
  for (const name of functions) assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=${q(name)}`), '0', name);
  for (const table of ['feature_grant', 'service_principal']) assert.equal(sql(`SELECT to_regclass('public.${table}') IS NULL`), 't', table);
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_agg(column_name::text ORDER BY column_name) FROM information_schema.columns WHERE table_schema='public' AND table_name='api_tokens'`)),
    ['created_at', 'id', 'last_used_at', 'name', 'revoked_at', 'scopes', 'token_hash', 'user_id']);
  assert.equal(sql(`SELECT count(*) FROM public.profiles WHERE role='admin'`), '0');
  assert.equal(sql(`SELECT role FROM public.profiles WHERE id=${q(OWNER)}`), 'user');
  assert.equal(sql(`SELECT count(*) FROM public.audit_log`), auditRows);
  assert.equal(sql(`SELECT count(*) FROM public.api_tokens WHERE user_id=${q(B)}`), '13');
  // Client privileges on api_tokens are back to the pre-migration shape (own rows, all columns, direct writes).
  assert.equal(json(B, 'authenticated', `SELECT count(*) FROM public.api_tokens`), 13);
  assert.equal(json(B, 'authenticated', `SELECT count(token_hash) FROM public.api_tokens`), 13);
  sql(as(B, 'authenticated', `INSERT INTO public.api_tokens(user_id, name, token_hash) VALUES (${q(B)}, 'direct', repeat('b', 64))`));
  assert.equal(json(B, 'authenticated', `SELECT count(*) FROM public.api_tokens`), 14);
  // Re-applying the migration after a rollback restores the bootstrap.
  sql(file(migration));
  assert.equal(sql(`SELECT string_agg(id::text, ',') FROM public.profiles WHERE role='admin'`), OWNER);
  assert.equal(sql(`SELECT count(*) FROM public.feature_grant WHERE user_id=${q(OWNER)}`), '18');
  // A database without the owner user (fresh local instance) gets the schema but skips the bootstrap.
  const fresh = `${database}_fresh`;
  call('postgres', `CREATE DATABASE ${fresh} TEMPLATE template0 ENCODING 'UTF8'`);
  try {
    call(fresh, `CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
      INSERT INTO auth.users(id,email) VALUES(${q(B)},'b@synthetic.test');`);
    call(fresh, file('../../../supabase/migrations/20260703191700_multi_tenant_tables.sql'));
    call(fresh, file('../../../supabase/migrations/20260904090000_account_profiles.sql'));
    const freshOut = spawnSync('psql', args(fresh), { input: file(migration), encoding: 'utf8', env });
    assert.equal(freshOut.status, 0, freshOut.stderr);
    assert.match(freshOut.stderr, /skipping admin and grant bootstrap/);
    assert.equal(call(fresh, `SELECT count(*) FROM public.profiles WHERE role='admin'`), '0');
    assert.equal(call(fresh, `SELECT count(*) FROM public.feature_grant`), '0');
    assert.equal(call(fresh, `SELECT public.has_feature(${q(B)}, 'knowledge_reader')`), 'f');
  } finally { call('postgres', `DROP DATABASE ${fresh} WITH (FORCE)`); }
  console.log('PASS: access model keeps feature grants and principals RPC-only, hides token hashes, limits and revokes tokens, gates admin actions by profile role with audit, bootstraps the owner, and rolls back cleanly.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
