import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only. Proves brain_machine_model (knowledge loop item 10): the cloud
// worker reports its configured model on claim, PA keeps the latest report per owner, get falls back
// to the default when nothing was reported, only allow-listed models are accepted, and the RPC is
// service-only.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_machine_model_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern = /permission denied/) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const user = randomUUID(), other = randomUUID();
const model = (action, input = {}, who = user) =>
  JSON.parse(sql(`SET ROLE service_role; SELECT public.brain_machine_model(${q(who)},${q(action)},${q(JSON.stringify(input))});`));
const migration = '../../../supabase/migrations/20261008150000_brain_machine_model.sql';
const rollback = '../../../supabase/rollbacks/20261008150000_brain_machine_model.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    CREATE SCHEMA brain_machine_private;
    CREATE TABLE brain_machine_private.authorization_request(user_id uuid, request_id uuid, job_id uuid, input jsonb, PRIMARY KEY(user_id, request_id));
    INSERT INTO auth.users VALUES (${q(user)}), (${q(other)});`);
  sql(file(migration));

  // Nothing reported yet: the default, marked as not reported.
  assert.deepEqual(model('get'), { ok: true, model: 'deepseek-flash', reported_at: null, reported: false });
  // A report is kept and returned; the latest report wins.
  assert.equal(model('report', { model: 'deepseek-v4-pro' }).ok, true);
  let got = model('get');
  assert.equal(got.model, 'deepseek-v4-pro'); assert.equal(got.reported, true); assert.ok(got.reported_at);
  assert.equal(model('report', { model: 'deepseek-flash' }).ok, true);
  assert.equal(model('get').model, 'deepseek-flash');
  // Per owner: another account sees only its own report.
  assert.equal(model('get', {}, other).reported, false);
  // Only allow-listed models and known actions; nothing else is stored.
  for (const bad of [{ model: 'gpt-x' }, { model: null }, {}, { model: 'deepseek-flash', extra: 1 }]) {
    assert.deepEqual(model('report', bad), { ok: false, code: 'BRAIN_INVALID_INPUT' });
  }
  assert.deepEqual(model('drop'), { ok: false, code: 'BRAIN_INVALID_ACTION' });
  assert.equal(model('get').model, 'deepseek-flash');
  // Unknown user is rejected (foreign key) without a row.
  assert.deepEqual(model('report', { model: 'deepseek-flash' }, randomUUID()), { ok: false, code: 'BRAIN_NOT_FOUND' });
  // Service-only: no direct table or RPC access for client roles.
  for (const role of ['anon', 'authenticated']) {
    fails(`SET ROLE ${role}; SELECT public.brain_machine_model(${q(user)},'get','{}')`);
    fails(`SET ROLE ${role}; SELECT * FROM brain_machine_private.runtime_model`);
  }
  fails(`SET ROLE service_role; SELECT * FROM brain_machine_private.runtime_model`);
  // A replayed authorization keeps the model it was stored with, even after Brain switched.
  const auth = randomUUID();
  sql(`INSERT INTO brain_machine_private.authorization_request VALUES (${q(user)}, ${q(auth)}, ${q(randomUUID())}, '{"model":"deepseek-v4-pro"}')`);
  assert.equal(model('get', { authorization_id: auth }).model, 'deepseek-v4-pro');
  assert.equal(model('get', { authorization_id: auth }, other).model, 'deepseek-flash');
  assert.equal(model('get', { authorization_id: randomUUID() }).model, 'deepseek-flash');
  for (const bad of [{ authorization_id: 'nope' }, { authorization_id: auth, extra: 1 }]) assert.deepEqual(model('get', bad), { ok: false, code: 'BRAIN_INVALID_INPUT' });
  // Rollback removes everything it added.
  sql(file(rollback));
  assert.equal(sql(`SELECT to_regprocedure('public.brain_machine_model(uuid,text,jsonb)') IS NULL AND to_regclass('brain_machine_private.runtime_model') IS NULL`), 't');
  console.log('PASS: brain_machine_model default, latest report, per-owner, allow-list, service-only, rollback');
} finally {
  if (created) call('postgres', `DROP DATABASE ${database}`);
}
