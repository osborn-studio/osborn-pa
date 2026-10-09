import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-access-model-db). No application
// environment, credentials, provider or production database.
// Proves the principal observation store (P0-b1): RLS on with no policies and no direct access for any
// role, writes only through principal_observe (service_role), input validation with stable codes, the
// query string never persisted, the service-only summary, idempotent migration and a complete rollback.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_principal_observation_test_${randomUUID().replaceAll('-', '')}`;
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
const observe = (role, route, method, provenance, bearer, cookie) =>
  as(null, role, `SELECT public.principal_observe(${route === null ? 'NULL' : q(route)}, ${method === null ? 'NULL' : q(method)}, ${provenance === null ? 'NULL' : q(provenance)}, ${bearer === null ? 'NULL' : bearer}, ${cookie === null ? 'NULL' : cookie})`);
const summary = () => JSON.parse(sql(as(null, 'service_role', `SELECT coalesce(jsonb_agg(to_jsonb(s) - 'first_at' - 'last_at'), '[]') FROM public.admin_principal_observation_summary() s`)));
const migration = '../../../supabase/migrations/20261011100000_principal_observation.sql';
const rollback = '../../../supabase/rollbacks/20261011100000_principal_observation.sql';
const B = randomUUID();
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    -- Supabase grants clients default privileges on new tables; the migration must take them back itself.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;`);

  // The migration is idempotent: applying it twice leaves exactly the same state.
  sql(file(migration)); sql(file(migration));
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('principal_observe','admin_principal_observation_summary')`), '2');

  // Both functions are SECURITY DEFINER with an empty search_path; the summary is STABLE.
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('principal_observe','admin_principal_observation_summary')
    AND prosecdef AND 'search_path=""' = ANY(proconfig)`), '2');
  assert.equal(sql(`SELECT provolatile FROM pg_proc WHERE proname='admin_principal_observation_summary'`), 's');
  assert.equal(sql(`SELECT provolatile FROM pg_proc WHERE proname='principal_observe'`), 'v');

  // Table: RLS on, no policies, no direct access for any role (including service_role) — RPC only.
  assert.equal(sql(`SELECT relrowsecurity FROM pg_class WHERE oid='public.principal_observation'::regclass`), 't');
  assert.equal(sql(`SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='principal_observation'`), '0');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    fails(as(B, role, `SELECT count(*) FROM public.principal_observation`));
    fails(as(B, role, `INSERT INTO public.principal_observation(route, method, provenance, had_bearer, had_cookie) VALUES ('/x', 'GET', 'owner_fallback', false, false)`));
    fails(as(B, role, `SELECT nextval('public.principal_observation_id_seq')`));
  }
  assert.equal(sql(`SELECT count(*) FROM public.principal_observation`), '0');

  // principal_observe: service_role only; clients cannot even call it.
  for (const role of ['anon', 'authenticated']) {
    fails(observe(role, '/api/knowledge-list', 'GET', 'owner_fallback', false, true));
    fails(as(B, role, `SELECT * FROM public.admin_principal_observation_summary()`));
  }
  assert.equal(sql(observe('service_role', '/api/knowledge-list', 'GET', 'owner_fallback', false, true)), 't');
  assert.equal(sql(observe('service_role', '/api/knowledge-list', 'GET', 'owner_fallback', false, true)), 't');
  assert.equal(sql(observe('service_role', '/api/knowledge-list', 'POST', 'legacy_inbox', true, false)), 't');
  assert.equal(sql(observe('service_role', '/api/notify', 'GET', 'legacy_cron', false, false)), 't');
  for (const provenance of ['legacy_integration', 'legacy_ima']) assert.equal(sql(observe('service_role', '/api/knowledge-save', 'POST', provenance, true, false)), 't');

  // The query string and fragment are never persisted, even when a caller passes them.
  assert.equal(sql(observe('service_role', '/api/notify?secret=cron-secret#frag', 'GET', 'legacy_cron', false, false)), 't');
  assert.equal(sql(`SELECT count(*) FROM public.principal_observation WHERE route LIKE '%?%' OR route LIKE '%#%' OR route LIKE '%secret%'`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.principal_observation WHERE route='/api/notify' AND provenance='legacy_cron'`), '2');

  // Validation: stable INVALID_INPUT for every malformed argument; nothing is written.
  const before = sql(`SELECT count(*) FROM public.principal_observation`);
  for (const [route, method, provenance, bearer, cookie] of [
    [null, 'GET', 'owner_fallback', false, false], ['', 'GET', 'owner_fallback', false, false], ['api/no-slash', 'GET', 'owner_fallback', false, false],
    ['/with space', 'GET', 'owner_fallback', false, false], ['/' + 'a'.repeat(256), 'GET', 'owner_fallback', false, false],
    ['/api/x', null, 'owner_fallback', false, false], ['/api/x', 'get', 'owner_fallback', false, false], ['/api/x', 'GE', 'owner_fallback', false, false],
    ['/api/x', 'GET', null, false, false], ['/api/x', 'GET', 'native', false, false], ['/api/x', 'GET', 'session', false, false],
    ['/api/x', 'GET', 'owner_fallback', null, false], ['/api/x', 'GET', 'owner_fallback', false, null],
  ]) fails(observe('service_role', route, method, provenance, bearer, cookie), /INVALID_INPUT/);
  assert.equal(sql(`SELECT count(*) FROM public.principal_observation`), before);
  assert.equal(sql(observe('service_role', '/' + 'a'.repeat(255), 'OPTIONS', 'owner_fallback', false, false)), 't');

  // Summary: counts per (route, provenance), ordered by provenance then route, service_role only.
  assert.deepEqual(summary(), [
    { route: '/api/notify', provenance: 'legacy_cron', observations: 2, with_bearer: 0, with_cookie: 0 },
    { route: '/api/knowledge-save', provenance: 'legacy_ima', observations: 1, with_bearer: 1, with_cookie: 0 },
    { route: '/api/knowledge-list', provenance: 'legacy_inbox', observations: 1, with_bearer: 1, with_cookie: 0 },
    { route: '/api/knowledge-save', provenance: 'legacy_integration', observations: 1, with_bearer: 1, with_cookie: 0 },
    { route: '/' + 'a'.repeat(255), provenance: 'owner_fallback', observations: 1, with_bearer: 0, with_cookie: 0 },
    { route: '/api/knowledge-list', provenance: 'owner_fallback', observations: 2, with_bearer: 0, with_cookie: 2 },
  ]);
  assert.equal(sql(as(null, 'service_role', `SELECT count(*) FROM public.admin_principal_observation_summary() WHERE first_at IS NULL OR last_at < first_at`)), '0');

  // Re-applying the migration keeps the rows and the state.
  sql(file(migration));
  assert.equal(sql(`SELECT count(*) FROM public.principal_observation`), '8');

  // Rollback removes everything and is itself idempotent.
  sql(file(rollback)); sql(file(rollback));
  assert.equal(sql(`SELECT to_regclass('public.principal_observation') IS NULL`), 't');
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('principal_observe','admin_principal_observation_summary')`), '0');
  // And the migration applies cleanly again afterwards.
  sql(file(migration));
  assert.equal(sql(`SELECT count(*) FROM public.principal_observation`), '0');
  console.log('principal observation database tests passed');
} finally {
  if (created) { try { call('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`); } catch {} }
}
