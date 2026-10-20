// P0-h harness: after 20261020100000 no table assigns a row to the owner by default, an omitted user_id
// fails at the database, the observation objects are gone, the migration refuses while audit rows exist,
// and the rollback refuses once a second auth user exists. Disposable local PostgreSQL only.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') || (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_owner_defaults_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const fails = (statement, pattern) => { let f; try { sql(statement); } catch (e) { f = e; } assert.ok(f, 'Expected SQL failure: ' + statement); assert.match(String(f.stderr || f.message), pattern); };
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const TABLES = ['saved_urls', 'goals', 'calendar_events', 'app_state'];
const observe = '../../../supabase/migrations/20261010120000_owner_default_observe.sql';
const drop = '../../../supabase/migrations/20261020100000_drop_owner_defaults.sql';
const rollback = '../../../supabase/rollbacks/20261020100000_drop_owner_defaults.sql';
const defaults = () => sql(`SELECT table_name||'='||coalesce(column_default,'<none>')||'/'||is_nullable FROM information_schema.columns WHERE table_schema='public' AND column_name='user_id' AND table_name IN (${TABLES.map(t => `'${t}'`).join(',')}) ORDER BY table_name`).split('\n');
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  // Minimal stand-ins for the four tables (the real chain is exercised by the trust-boundary gate).
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES('${OWNER}');
    ${TABLES.map(t => `CREATE TABLE public.${t}(id bigserial PRIMARY KEY, user_id uuid NOT NULL DEFAULT '${OWNER}'::uuid, note text); GRANT ALL ON public.${t} TO service_role; GRANT ALL ON SEQUENCE public.${t}_id_seq TO service_role;`).join('\n')}`);
  sql(file(observe));
  assert.ok(defaults().every(d => /=(public\.)?owner_default_\w+\(\)\/NO$/.test(d)), 'observe step installed function defaults: ' + defaults());
  // An omitted user_id during observation records an audit row; the drop migration must then refuse.
  sql(`SET ROLE service_role; INSERT INTO public.goals(note) VALUES ('legacy writer');`);
  assert.equal(sql(`SELECT count(*) FROM public.owner_default_audit`), '1');
  fails(file(drop), /P0-h refused: owner_default_audit has 1 row/);
  assert.ok(defaults().every(d => /owner_default_/.test(d)), 'refused migration changed nothing');
  // Clean window → the migration applies, and is idempotent.
  sql(`DELETE FROM public.owner_default_audit`);
  sql(file(drop)); sql(file(drop));
  assert.deepEqual(defaults(), TABLES.slice().sort().map(t => `${t}=<none>/NO`));
  for (const fn of ['owner_default_saved_urls()', 'owner_default_goals()', 'owner_default_calendar_events()', 'owner_default_app_state()', 'owner_default_record(text)', 'admin_owner_default_audit_summary()']) {
    assert.equal(sql(`SELECT to_regprocedure('public.${fn}') IS NULL`), 't', fn + ' dropped');
  }
  assert.equal(sql(`SELECT to_regclass('public.owner_default_audit') IS NULL`), 't');
  // I2: an omitted user_id now fails at the database; an explicit one still works.
  for (const t of TABLES) fails(`SET ROLE service_role; INSERT INTO public.${t}(note) VALUES ('x');`, /null value in column "user_id"/);
  sql(`SET ROLE service_role; INSERT INTO public.saved_urls(user_id, note) VALUES ('${OWNER}', 'explicit');`);
  // Rollback restores the constant default only while the owner is alone.
  sql(file(rollback));
  assert.ok(defaults().every(d => new RegExp(`='${OWNER}'::uuid/NO$`).test(d)), 'rollback restored constant defaults: ' + defaults());
  sql(file(drop));
  const second = randomUUID();
  sql(`INSERT INTO auth.users VALUES ('${second}')`);
  fails(file(rollback), /rollback refused: 2 auth users \(owner present: 1\)/);
  assert.deepEqual(defaults(), TABLES.slice().sort().map(t => `${t}=<none>/NO`));
  // After an erasure the sole remaining account may not be the owner: still refused.
  sql(`DELETE FROM public.saved_urls; DELETE FROM auth.users WHERE id = '${OWNER}'`);
  fails(file(rollback), /rollback refused: 1 auth users \(owner present: 0\)/);
  assert.deepEqual(defaults(), TABLES.slice().sort().map(t => `${t}=<none>/NO`));
  console.log('test-owner-defaults-db: ok');
} finally {
  if (created) { try { call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); } catch { /* best effort */ } }
}
