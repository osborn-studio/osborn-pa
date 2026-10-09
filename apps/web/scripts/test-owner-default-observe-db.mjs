import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-knowledge-reading-outcome-db). No application
// environment, credentials, provider or production database. All rows are synthetic.
// Proves migration 20261010120000_owner_default_observe (second-user design §3.1 step 1, P0-a3):
// the four tables whose user_id still defaults to the owner keep working exactly as before, but every
// insert that OMITS user_id is now counted per table in owner_default_audit, while an insert that
// passes user_id explicitly leaves no trace. Policies are untouched; the migration is idempotent and
// the rollback restores the constant defaults.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_owner_default_observe_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern = /permission denied/) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const TABLES = ['saved_urls', 'goals', 'calendar_events', 'app_state'];
const other = randomUUID();
const migration = '../../../supabase/migrations/20261010120000_owner_default_observe.sql';
const rollback = '../../../supabase/rollbacks/20261010120000_owner_default_observe.sql';

const columnDefault = table => sql(`SELECT coalesce(column_default,'<null>') FROM information_schema.columns
  WHERE table_schema='public' AND table_name=${q(table)} AND column_name='user_id'`);
const notNull = table => sql(`SELECT is_nullable FROM information_schema.columns
  WHERE table_schema='public' AND table_name=${q(table)} AND column_name='user_id'`);
const policies = () => sql(`SELECT json_agg(json_build_object('t',c.relname,'n',p.polname,'cmd',p.polcmd,'roles',p.polroles::text,
    'qual',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid)) ORDER BY c.relname,p.polname)
  FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname IN ('saved_urls','goals','calendar_events','app_state')`);
const rls = () => sql(`SELECT string_agg(relname||':'||relrowsecurity::text, ',' ORDER BY relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND relname IN ('saved_urls','goals','calendar_events','app_state')`);
const auditRows = () => sql(`SELECT count(*) FROM public.owner_default_audit`);
const summary = (role = 'service_role') => JSON.parse(sql(`SET ROLE ${role}; SELECT coalesce(json_agg(s ORDER BY s.table_name),'[]') FROM public.admin_owner_default_audit_summary() s;`));
const summaryCounts = () => Object.fromEntries(summary().map(r => [r.table_name, Number(r.inserts)]));

// One synthetic insert per table; `withUser` decides whether user_id is passed explicitly.
const insert = (table, withUser, role = null) => {
  const prefix = role ? `SET ROLE ${role}; ` : '';
  const uid = withUser ? `${q(withUser)}::uuid` : null;
  const cols = (names, values) => uid
    ? `(user_id,${names}) VALUES(${uid},${values})`
    : `(${names}) VALUES(${values})`;
  const statement = {
    saved_urls: `INSERT INTO public.saved_urls${cols('url,title', `${q('https://synthetic.test/' + randomUUID())},'Title'`)} RETURNING user_id`,
    goals: `INSERT INTO public.goals${cols('title', `'Goal'`)} RETURNING user_id`,
    calendar_events: `INSERT INTO public.calendar_events${cols('title', `'Event'`)} RETURNING user_id`,
    app_state: `INSERT INTO public.app_state${cols('key,value', `${q('k-' + randomUUID())},'{}'::jsonb`)} RETURNING user_id`,
  }[table];
  return sql(`${prefix}${statement}`);
};

let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(OWNER)}),(${q(other)});
    CREATE TABLE public.workspace(id uuid PRIMARY KEY);
    CREATE FUNCTION public.my_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;
    CREATE FUNCTION public.my_writable_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;`);
  // saved_urls comes from the production catalog snapshot; the other three mirror the production
  // catalog (production-catalog.txt): user_id NOT NULL with the owner constant default and own-row policies.
  sql(file('fixtures/knowledge-legacy-catalog-20260920.sql'));
  sql(`ALTER TABLE public.saved_urls ALTER COLUMN user_id SET DEFAULT ${q(OWNER)}::uuid;
    CREATE TABLE public.goals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
      user_id uuid NOT NULL DEFAULT ${q(OWNER)}::uuid REFERENCES auth.users(id), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.calendar_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
      user_id uuid NOT NULL DEFAULT ${q(OWNER)}::uuid REFERENCES auth.users(id));
    CREATE TABLE public.app_state(user_id uuid NOT NULL DEFAULT ${q(OWNER)}::uuid REFERENCES auth.users(id), key text NOT NULL,
      value jsonb NOT NULL DEFAULT '[]'::jsonb, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,key));
    ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY; ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY; ALTER TABLE public.app_state ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own goals" ON public.goals FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    CREATE POLICY "own events" ON public.calendar_events FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    CREATE POLICY "own app_state" ON public.app_state FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.saved_urls, public.goals, public.calendar_events, public.app_state TO authenticated, service_role;`);
  const constant = `'${OWNER}'::uuid`;
  for (const table of TABLES) { assert.equal(columnDefault(table), constant); assert.equal(notNull(table), 'NO'); }
  const policiesBefore = policies(), rlsBefore = rls();

  // Apply twice: idempotent.
  sql(file(migration)); sql(file(migration));
  for (const table of TABLES) {
    assert.equal(columnDefault(table), `owner_default_${table}()`, `${table} default is the recording function`);
    assert.equal(notNull(table), 'NO', `${table}.user_id stays NOT NULL`);
  }
  assert.equal(policies(), policiesBefore, 'policies unchanged by the migration');
  assert.equal(rls(), rlsBefore, 'row security unchanged by the migration');
  assert.equal(auditRows(), '0');
  assert.deepEqual(summary(), []);

  // The audit table is reachable by nobody but the owner roles; the summary RPC is service-only.
  for (const role of ['anon', 'authenticated', 'service_role']) {
    fails(`SET ROLE ${role}; SELECT count(*) FROM public.owner_default_audit`);
    fails(`SET ROLE ${role}; INSERT INTO public.owner_default_audit(table_name) VALUES('saved_urls')`);
  }
  for (const role of ['anon', 'authenticated']) fails(`SET ROLE ${role}; SELECT * FROM public.admin_owner_default_audit_summary()`);

  // Explicit user_id: the default is never evaluated, so nothing is audited.
  for (const table of TABLES) {
    assert.equal(insert(table, other), other);
    assert.equal(insert(table, OWNER), OWNER, 'passing the owner explicitly is still explicit');
  }
  assert.equal(auditRows(), '0', 'explicit user_id writes nothing to the audit');

  // Omitted user_id: the owner uuid comes back AND exactly one audit row names the table.
  for (const table of TABLES) {
    assert.equal(insert(table, null), OWNER, `${table} default still yields the owner`);
    assert.equal(sql(`SELECT count(*) FROM public.owner_default_audit WHERE table_name=${q(table)}`), '1');
  }
  assert.equal(auditRows(), '4');
  assert.equal(sql(`SELECT count(*) FROM public.owner_default_audit WHERE at > now() - interval '1 minute'`), '4');
  assert.equal(insert('saved_urls', null), OWNER);
  assert.deepEqual(summaryCounts(), { saved_urls: 2, goals: 1, calendar_events: 1, app_state: 1 });
  const first = summary().find(r => r.table_name === 'saved_urls');
  assert.ok(first.first_at <= first.last_at, 'summary carries the observation window');

  // The default runs with the inserting role's rights. service_role writes (every PA server writer)
  // and authenticated writes under RLS (browser clients) must keep working when user_id is omitted,
  // exactly as the constant default did; the owner's session is the only one the default can satisfy.
  assert.equal(insert('goals', null, 'service_role'), OWNER);
  assert.equal(sql(`SET ROLE authenticated; SET request.jwt.claim.sub=${q(OWNER)}; INSERT INTO public.calendar_events(title) VALUES('Owner session') RETURNING user_id`), OWNER);
  fails(`SET ROLE authenticated; SET request.jwt.claim.sub=${q(other)}; INSERT INTO public.calendar_events(title) VALUES('Other session')`, /row-level security/);
  fails(`SET ROLE anon; SELECT public.owner_default_goals()`);
  assert.deepEqual(summaryCounts(), { saved_urls: 2, goals: 2, calendar_events: 2, app_state: 1 });

  // A failing audit insert never breaks the write that triggered it.
  sql(`ALTER TABLE public.owner_default_audit ADD CONSTRAINT synthetic_block CHECK (table_name <> 'app_state') NOT VALID`);
  assert.equal(insert('app_state', null), OWNER, 'write survives an audit failure');
  assert.equal(sql(`SELECT count(*) FROM public.owner_default_audit WHERE table_name='app_state'`), '1', 'the blocked audit row was simply dropped');
  sql(`ALTER TABLE public.owner_default_audit DROP CONSTRAINT synthetic_block`);

  // Rollback restores the constant defaults and removes the instrumentation; policies stay.
  sql(file(rollback));
  for (const table of TABLES) { assert.equal(columnDefault(table), constant, `${table} constant default restored`); assert.equal(notNull(table), 'NO'); }
  assert.equal(policies(), policiesBefore, 'policies unchanged by the rollback');
  assert.equal(sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'owner_default_%' OR p.proname='admin_owner_default_audit_summary'`), '0');
  assert.equal(sql(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='owner_default_audit'`), '0');
  for (const table of TABLES) assert.equal(insert(table, null), OWNER, `${table} constant default still works after rollback`);
  // Rollback twice is harmless, and the migration re-applies on top of it.
  sql(file(rollback)); sql(file(migration));
  for (const table of TABLES) assert.equal(columnDefault(table), `owner_default_${table}()`);
  assert.equal(auditRows(), '0', 'a fresh audit after re-apply');
  console.log('owner-default-observe DB contract: all assertions passed');
} finally {
  if (created) call('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
}
