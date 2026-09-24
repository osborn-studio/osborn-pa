import { execFile, execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

// No application environment or existing data: only a random database owned by
// this run. Explicit child env prevents PGHOSTADDR/PGSERVICE from redirecting it.
const host = process.env.PGHOST || '127.0.0.1';
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('App-state DB tests require localhost');
const port = process.env.PGPORT || '55439';
if (!/^\d+$/.test(port)) throw new Error('Invalid local PostgreSQL port');
const db = `pa_cas_test_${randomUUID().replaceAll('-', '')}`;
const env = {
  PATH: process.env.PATH,
  PGUSER: process.env.PGUSER || userInfo().username,
  PGCONNECT_TIMEOUT: '5',
  PGPASSFILE: `/private/tmp/${db}.no-password`,
  PGOPTIONS: '-c statement_timeout=15000 -c lock_timeout=10000',
};
const args = database => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-h', host, '-p', port, '-d', database];
const call = (database, input) => execFileSync('psql', args(database), { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(db, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const fails = (statement, expected) => {
  assert.throws(() => sql(statement), error => expected.test(String(error.stderr || error.message)));
};
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FORGED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const predicate = (user = A, key = 'milestones') => `user_id='${user}' AND key='${key}'`;
const revision = (user = A, key = 'milestones') => sql(`SELECT state_revision FROM public.app_state WHERE ${predicate(user, key)}`);
const businessData = () => sql(`SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'key',key,'value',value,'updated_at',updated_at) ORDER BY user_id,key) FROM public.app_state`);
const security = () => sql(`SELECT jsonb_build_object(
  'owner',c.relowner,'acl',c.relacl,'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,
  'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY p.policyname) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='app_state'))
  FROM pg_class c WHERE c.oid='public.app_state'::regclass`);

// Hold an exclusive table lock until *both* independent writer connections are
// waiting on it. This proves overlapping real SQL, rather than sequential mocks.
async function concurrent(statements) {
  const gate = spawn('psql', args(db), { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '', opened = false;
  const closed = new Promise((resolve, reject) => {
    gate.on('error', reject);
    gate.on('close', code => code === 0 ? resolve() : reject(new Error(errors || `Lock gate exited ${code}`)));
  });
  // Attach handlers immediately, even if setup or the barrier fails.
  const settledGate = Promise.allSettled([closed]);
  gate.stdout.on('data', chunk => { output += chunk; if (output.includes('cas_gate_ready')) opened = true; });
  gate.stderr.on('data', chunk => { errors += chunk; });
  gate.stdin.on('error', () => {});
  gate.stdin.write("BEGIN; LOCK TABLE public.app_state IN ACCESS EXCLUSIVE MODE; SELECT 'cas_gate_ready';\n");
  let writers;
  try {
    const deadline = Date.now() + 5000;
    while (!opened && Date.now() < deadline) await delay(20);
    assert.ok(opened, `Could not open concurrency gate: ${errors}`);
    const application = `${db}_writers`;
    writers = Promise.allSettled(statements.map(statement => promisify(execFile)('psql', [...args(db), '-c', statement], {
      env: { ...env, PGAPPNAME: application }, encoding: 'utf8',
    })));
    let waiting = 0;
    const waitingDeadline = Date.now() + 5000;
    while (waiting < statements.length && Date.now() < waitingDeadline) {
      waiting = Number(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname='${db}' AND application_name='${application}' AND wait_event_type='Lock'`));
      if (waiting < statements.length) await delay(20);
    }
    assert.equal(waiting, statements.length, 'All writers must overlap at the lock barrier');
    gate.stdin.end('COMMIT;\n');
    await closed;
    return await writers;
  } finally {
    if (!gate.stdin.writableEnded) gate.stdin.end('ROLLBACK;\n');
    await settledGate;
    if (writers) await writers;
  }
}

let createdDatabase = false, createdRole = null;
try {
  call('postgres', `CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8';`);
  createdDatabase = true;
  // Reuse an existing ordinary authenticated role if available. Otherwise use
  // our own random NOLOGIN role; never create/alter a shared application role.
  let authRole = sql("SELECT rolname FROM pg_roles WHERE rolname='authenticated' AND NOT rolsuper AND NOT rolbypassrls");
  if (!authRole) {
    authRole = `${db}_auth`;
    sql(`CREATE ROLE ${authRole} NOLOGIN NOSUPERUSER NOBYPASSRLS;`);
    createdRole = authRole;
  }
  const roleBefore = sql(`SELECT row_to_json(r) FROM pg_roles r WHERE rolname='${authRole}'`);
  sql(`CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    INSERT INTO auth.users VALUES ('${A}'), ('${B}');`);
  sql(file('migrations/0012-app-state.sql'));
  sql(`ALTER TABLE public.app_state ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own app_state" ON public.app_state FOR ALL USING (auth.uid()=user_id) WITH CHECK (auth.uid()=user_id);
    GRANT USAGE ON SCHEMA public, auth TO ${authRole};
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.app_state TO ${authRole};
    INSERT INTO public.app_state(user_id,key,value,updated_at) VALUES
      ('${A}','milestones','{"old":"A"}','2026-01-01T00:00:00Z'),
      ('${B}','milestones','{"old":"B"}','2026-02-01T00:00:00Z');`);
  const beforeData = businessData(), beforeSecurity = security();
  const migration = file('../../../supabase/migrations/20260917040000_app_state_revision.sql');
  sql(migration);
  assert.equal(businessData(), beforeData, 'Old business data must be unchanged');
  assert.equal(security(), beforeSecurity, 'Migration must preserve ownership, RLS, policies and grants');
  const oldRevision = revision();
  assert.match(oldRevision, uuid);
  assert.match(revision(B), uuid);
  assert.notEqual(revision(B), oldRevision, 'Old rows get distinct revisions');
  assert.equal(sql(`SELECT is_nullable||':'||data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='app_state' AND column_name='state_revision'`), 'NO:uuid');
  assert.match(sql(`SELECT column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='app_state' AND column_name='state_revision'`), /gen_random_uuid\(\)/);
  assert.equal(sql(`SELECT prosecdef FROM pg_proc WHERE oid='public.app_state_refresh_revision()'::regprocedure`), 'f');
  assert.equal(sql(`SELECT proconfig::text FROM pg_proc WHERE oid='public.app_state_refresh_revision()'::regprocedure`), '{search_path=pg_catalog}');
  const migratedRows = sql('SELECT jsonb_agg(to_jsonb(s) ORDER BY user_id,key) FROM public.app_state s');
  sql(migration);
  assert.equal(sql('SELECT jsonb_agg(to_jsonb(s) ORDER BY user_id,key) FROM public.app_state s'), migratedRows, 'Replay preserves all revisions and data');
  assert.equal(security(), beforeSecurity);

  sql(`UPDATE public.app_state SET state_revision='${FORGED}' WHERE ${predicate()}`);
  const updated = revision();
  assert.notEqual(updated, FORGED); assert.notEqual(updated, oldRevision);
  sql(`INSERT INTO public.app_state(user_id,key,value,state_revision) VALUES ('${A}','project-priority-v2','[]','${FORGED}')`);
  assert.notEqual(revision(A, 'project-priority-v2'), FORGED);
  sql(`UPDATE public.app_state SET state_revision=NULL WHERE ${predicate()}`);
  assert.match(revision(), uuid);
  const beforeLegacy = revision();
  sql(`INSERT INTO public.app_state(user_id,key,value) VALUES ('${A}','milestones','{"legacy":true}')
    ON CONFLICT (user_id,key) DO UPDATE SET value=EXCLUDED.value`);
  assert.notEqual(revision(), beforeLegacy, 'Legacy upsert invalidates CAS');
  assert.equal(sql(`UPDATE public.app_state SET value='[]' WHERE ${predicate()} AND state_revision='${beforeLegacy}' RETURNING state_revision`), '');

  // Both writes deliberately use the very same millisecond timestamp inside one
  // transaction. Revision uniqueness must not depend on time resolution.
  const rapid = sql(`BEGIN;
    UPDATE public.app_state SET updated_at='2026-09-17T00:00:00.123Z' WHERE ${predicate()} RETURNING state_revision;
    UPDATE public.app_state SET updated_at='2026-09-17T00:00:00.123Z' WHERE ${predicate()} RETURNING state_revision;
    COMMIT;`).split('\n');
  assert.equal(rapid.length, 2); assert.notEqual(rapid[0], rapid[1]);
  rapid.forEach(value => assert.match(value, uuid));
  const beforeNull = revision();
  fails(`UPDATE public.app_state SET value=NULL WHERE ${predicate()}`, /not-null constraint/);
  assert.equal(revision(), beforeNull);

  // Same key for two users: even a valid B token cannot mutate A's row.
  const bRevision = revision(B), bValue = sql(`SELECT value FROM public.app_state WHERE ${predicate(B)}`);
  assert.equal(sql(`UPDATE public.app_state SET value='[]' WHERE ${predicate()} AND state_revision='${bRevision}' RETURNING state_revision`), '');
  const asUser = (user, statement) => `SET ROLE ${authRole}; SET request.jwt.claim.sub='${user}'; ${statement}`;
  assert.equal(sql(asUser(A, 'SELECT count(*) FROM public.app_state')), '2');
  assert.equal(sql(asUser(B, 'SELECT count(*) FROM public.app_state')), '1');
  assert.equal(sql(asUser(A, `SELECT count(*) FROM public.app_state WHERE ${predicate(B)}`)), '0');
  assert.equal(sql(asUser(A, `UPDATE public.app_state SET value='[]' WHERE ${predicate(B)} RETURNING state_revision`)), '');
  assert.equal(sql(asUser(A, `DELETE FROM public.app_state WHERE ${predicate(B)} RETURNING state_revision`)), '');
  fails(asUser(A, `INSERT INTO public.app_state(user_id,key,value) VALUES ('${B}','project-priority-v2','[]')`), /row-level security/);
  fails(asUser(A, `UPDATE public.app_state SET user_id='${B}' WHERE ${predicate(A, 'project-priority-v2')}`), /row-level security/);
  assert.match(sql(asUser(A, `UPDATE public.app_state SET value='{"own":true}' WHERE ${predicate()} RETURNING state_revision`)), uuid);
  assert.equal(revision(B), bRevision); assert.equal(sql(`SELECT value FROM public.app_state WHERE ${predicate(B)}`), bValue);

  const sharedRevision = revision();
  const updates = await concurrent([1, 2].map(value => `UPDATE public.app_state SET value='${value}' WHERE ${predicate()} AND state_revision='${sharedRevision}' RETURNING state_revision`));
  assert.ok(updates.every(result => result.status === 'fulfilled'), 'Both UPDATE statements execute successfully');
  const updateRows = updates.map(result => result.value.stdout.trim()).filter(Boolean);
  assert.equal(updateRows.length, 1, 'Exactly one competing UPDATE wins');
  assert.match(updateRows[0], uuid); assert.notEqual(updateRows[0], sharedRevision);
  assert.equal(revision(), updateRows[0]);

  sql(`DELETE FROM public.app_state WHERE ${predicate(A, 'project-priority-v2')}`);
  const inserts = await concurrent([1, 2].map(value => `INSERT INTO public.app_state(user_id,key,value) VALUES ('${A}','project-priority-v2','${value}') RETURNING state_revision`));
  assert.equal(inserts.filter(result => result.status === 'fulfilled').length, 1, 'Exactly one competing INSERT wins');
  const losers = inserts.filter(result => result.status === 'rejected');
  assert.equal(losers.length, 1);
  assert.match(losers[0].reason.stderr, /23505/);
  assert.match(losers[0].reason.stderr, /duplicate key value violates unique constraint/);
  assert.equal(sql(`SELECT count(*) FROM public.app_state WHERE ${predicate(A, 'project-priority-v2')}`), '1');

  const beforeDelete = revision();
  sql(`DELETE FROM public.app_state WHERE ${predicate()};
    INSERT INTO public.app_state(user_id,key,value,state_revision) VALUES ('${A}','milestones','[]','${beforeDelete}')`);
  assert.notEqual(revision(), beforeDelete, 'Delete/recreate rejects even a forged old revision');
  assert.equal(sql(`UPDATE public.app_state SET value='{"stale":true}' WHERE ${predicate()} AND state_revision='${beforeDelete}' RETURNING state_revision`), '');
  assert.equal(sql(`SELECT value FROM public.app_state WHERE ${predicate()}`), '[]');
  assert.equal(security(), beforeSecurity);
  assert.equal(sql(`SELECT row_to_json(r) FROM pg_roles r WHERE rolname='${authRole}'`), roleBefore);
  console.log(JSON.stringify({ passed: true, database: 'disposable-local', checks: [
    'old rows preserved', 'RLS/grants/owner unchanged', 'migration replay preserves revisions',
    'invoker trigger with fixed search_path', 'forged revisions ignored', 'legacy upsert rotates',
    'same-millisecond writes', 'null constraint', 'two-user predicates and real RLS',
    'overlapping UPDATE one winner', 'overlapping INSERT one winner', 'delete/recreate ABA defense',
  ] }));
} catch (error) {
  const detail = String(error.stderr || error.message);
  if (/Operation not permitted|Permission denied|could not connect|connection .*failed|Connection refused/i.test(detail)) {
    console.error('Local PostgreSQL connection failed or sandbox loopback was denied. Run this suite in the parent environment; no remote fallback is attempted.');
  }
  throw error;
} finally {
  try {
    if (createdDatabase) call('postgres', `DROP DATABASE ${db} WITH (FORCE);`);
  } finally {
    if (createdRole) call('postgres', `DROP ROLE ${createdRole};`);
  }
}
