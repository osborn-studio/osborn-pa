import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

// Synthetic data only, in a random database owned by this run. Do not load an
// application .env or permit libpq service/hostaddr redirects to another server.
const host = process.env.PGHOST || '127.0.0.1';
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('Fence tests require localhost');
const port = process.env.PGPORT || '55439';
if (!/^\d+$/.test(port)) throw new Error('Invalid PostgreSQL port');
const db = `pa_fence_test_${randomUUID().replaceAll('-', '')}`;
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
const quote = value => value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;
const roles = {}, createdRoles = [], children = new Set();
const service = statement => `SET ROLE ${roles.service_role}; ${statement}`;
const fails = (statement, expected = /PAF01/) => assert.throws(() => sql(statement), error => expected.test(String(error.stderr || error.message)));
const A = randomUUID(), B = randomUUID();
const key = 'milestones';
const predicate = (user = A, stateKey = key) => `user_id=${quote(user)} AND key=${quote(stateKey)}`;
const state = (user = A, stateKey = key) => sql(`SELECT to_jsonb(s) FROM public.app_state s WHERE ${predicate(user, stateKey)}`);
const revision = (user = A, stateKey = key) => sql(`SELECT state_revision FROM public.app_state WHERE ${predicate(user, stateKey)}`);
const direct = (kind, user = A, stateKey = key, value = { legacy: kind }) => {
  const insert = `INSERT INTO public.app_state(user_id,key,value) VALUES (${quote(user)},${quote(stateKey)},${quote(JSON.stringify(value))}::jsonb)`;
  if (kind === 'insert') return insert;
  if (kind === 'upsert') return `${insert} ON CONFLICT (user_id,key) DO UPDATE SET value=EXCLUDED.value`;
  if (kind === 'delete') return `DELETE FROM public.app_state WHERE ${predicate(user, stateKey)}`;
  return `UPDATE public.app_state SET value=${quote(JSON.stringify(value))}::jsonb WHERE ${predicate(user, stateKey)}`;
};
const activate = (user = A, stateKey = key) => `SELECT public.activate_app_state_write_fence(${quote(user)}::uuid,${quote(stateKey)})`;
const command = ({ user = A, stateKey = key, operation = randomUUID(), expected = null, create = expected === null, value = { v2: true } } = {}) =>
  `SELECT public.app_state_apply_operation(${quote(user)}::uuid,${quote(stateKey)},${quote(operation)}::uuid,${quote(expected)}::uuid,${quote(create)}::boolean,${quote(JSON.stringify(value))}::jsonb)`;
const apply = options => JSON.parse(sql(service(command(options))));
const contexts = () => sql('SELECT count(*) FROM app_state_fence_private.write_context');
const receipts = () => sql("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY user_id,key,operation_id),'[]') FROM public.app_state_operation_receipts r");
const security = () => sql(`SELECT jsonb_build_object('owner',c.relowner,'acl',c.relacl,'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,
  'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY p.policyname) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename='app_state'))
  FROM pg_class c WHERE c.oid='public.app_state'::regclass`);
const roleSnapshot = () => sql("SELECT jsonb_agg(to_jsonb(r) ORDER BY rolname) FROM pg_roles r WHERE rolname IN ('anon','authenticated','service_role')");
const migrated = path => {
  let text = file(path);
  for (const [name, role] of Object.entries(roles)) text = text.replaceAll(new RegExp(`\\b${name}\\b`, 'g'), role);
  return text;
};

// Every child gets an immediately handled completion promise. A failing lock
// observation still rolls back gates and waits for ALL writer processes.
function session(application) {
  const child = spawn('psql', args(db), { env: { ...env, PGAPPNAME: application }, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  const result = { stdout: '', stderr: '', done: false, code: null };
  child.stdout.on('data', chunk => { result.stdout += chunk; });
  child.stderr.on('data', chunk => { result.stderr += chunk; });
  child.stdin.on('error', () => {});
  const closed = new Promise(resolve => {
    child.on('error', error => { result.stderr += error.message; });
    child.on('close', code => { result.done = true; result.code = code; children.delete(child); resolve(result); });
  });
  return { child, result, closed, send: text => child.stdin.write(`${text}\n`), end: text => child.stdin.end(`${text}\n`) };
}
async function until(test, message, details = () => '') {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    if (test()) return;
    await delay(20);
  }
  assert.fail(`${message}: ${details()}`);
}
async function ready(connection) {
  await until(() => connection.result.stdout.includes('fence_ready'), 'Transaction never reached its barrier', () => connection.result.stderr);
}
async function blocked(application, count = 1) {
  await until(() => Number(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=${quote(db)} AND application_name=${quote(application)} AND wait_event_type='Lock'`)) === count,
    'Expected an observed PostgreSQL lock wait');
}
async function close(connection) {
  if (!connection.result.done && !connection.child.stdin.writableEnded) connection.end('ROLLBACK;');
  return connection.closed;
}
async function overlap(statements) {
  const gate = session(`${db}_gate`), writers = [];
  const application = `${db}_race`;
  try {
    gate.send("BEGIN; LOCK TABLE public.app_state IN ACCESS EXCLUSIVE MODE; SELECT 'fence_ready';");
    await ready(gate);
    for (const statement of statements) {
      const writer = session(application); writers.push(writer); writer.end(service(statement));
    }
    await blocked(application, writers.length);
    gate.end('COMMIT;');
    assert.equal((await gate.closed).code, 0, gate.result.stderr);
    const results = await Promise.all(writers.map(writer => writer.closed));
    for (const result of results) assert.equal(result.code, 0, result.stderr);
    return results.map(result => JSON.parse(result.stdout.trim()));
  } finally {
    await close(gate);
    await Promise.all(writers.map(close));
  }
}
async function activationRace(kind, activationFirst, absentUpsert = false, directPolicy = false) {
  const user = randomUUID();
  sql(`INSERT INTO auth.users VALUES (${quote(user)})`);
  if (kind !== 'insert' && !absentUpsert) sql(service(direct('insert', user)));
  const initial = state(user);
  const activation = directPolicy
    ? `INSERT INTO public.app_state_write_policies(user_id,key) VALUES (${quote(user)},'milestones')`
    : activate(user);
  const first = session(`${db}_first`), application = `${db}_second`, second = session(application);
  try {
    first.send(`BEGIN; ${activationFirst ? activation : service(direct(kind, user))}; SELECT 'fence_ready';`);
    await ready(first);
    second.end(activationFirst ? service(direct(kind, user)) : activation);
    await blocked(application);
    assert.equal(second.result.done, false, 'Competing transaction must be blocked before first commit');
    first.end('COMMIT;');
    assert.equal((await first.closed).code, 0, first.result.stderr);
    const result = await second.closed;
    if (activationFirst) {
      assert.notEqual(result.code, 0, 'Legacy writer must fail after activation wins');
      assert.match(result.stderr, /PAF01/);
      assert.equal(state(user), initial);
    } else {
      assert.equal(result.code, 0, result.stderr);
      assert.notEqual(state(user), initial, 'Earlier writer must commit before activation');
    }
    fails(service(direct('upsert', user)));
    assert.equal(contexts(), '0');
  } finally {
    await close(first); await close(second);
  }
}

async function mixedWriterActivationRace() {
  const user = randomUUID();
  sql(`INSERT INTO auth.users VALUES (${quote(user)})`); sql(service(direct('insert', user)));
  // UPDATE acquires its row lock before the row trigger. Hold that trigger at
  // a fixture-only advisory gate, then let UPSERT acquire its shared key lock
  // and wait on UPDATE's row, then queue activation's exclusive key lock.
  sql(`CREATE FUNCTION public.fixture_pause_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF current_setting('fixture.pause_update',true)='on' THEN PERFORM pg_advisory_xact_lock(19242,771); END IF;
    RETURN NEW; END $$;
    CREATE TRIGGER app_state_000_fixture_pause BEFORE UPDATE ON public.app_state FOR EACH ROW EXECUTE FUNCTION public.fixture_pause_update();`);
  const gate = session(`${db}_mixed_gate`), update = session(`${db}_mixed_update`), upsert = session(`${db}_mixed_upsert`), activation = session(`${db}_mixed_activation`);
  try {
    gate.send("BEGIN; SELECT pg_advisory_xact_lock(19242,771); SELECT 'fence_ready';"); await ready(gate);
    update.end(service(`SET fixture.pause_update='on'; ${direct('update', user)}`)); await blocked(`${db}_mixed_update`);
    upsert.end(service(direct('upsert', user))); await blocked(`${db}_mixed_upsert`);
    activation.end(activate(user)); await blocked(`${db}_mixed_activation`);
    gate.end('COMMIT;');
    const results = await Promise.all([gate.closed, update.closed, upsert.closed, activation.closed]);
    for (const result of results) assert.equal(result.code, 0, `Mixed UPDATE/UPSERT/activation must not deadlock: ${result.stderr}`);
    fails(service(direct('upsert', user)));
  } finally {
    await close(gate);
    await Promise.all([update, upsert, activation].map(close));
    sql('DROP TRIGGER app_state_000_fixture_pause ON public.app_state; DROP FUNCTION public.fixture_pause_update()');
  }
}

let createdDatabase = false;
try {
  call('postgres', `CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8'`);
  createdDatabase = true;
  const sharedRolesBefore = roleSnapshot();
  for (const name of ['anon', 'authenticated', 'service_role']) {
    const existing = sql(`SELECT rolname FROM pg_roles WHERE rolname=${quote(name)} AND NOT rolsuper AND (rolname='service_role' OR NOT rolbypassrls)`);
    if (existing) roles[name] = existing;
    else {
      const role = `${db}_${name}`;
      sql(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      roles[name] = role; createdRoles.push(role);
    }
  }
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    INSERT INTO auth.users VALUES (${quote(A)}),(${quote(B)});`);
  sql(file('migrations/0012-app-state.sql'));
  sql(`ALTER TABLE public.app_state ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own app_state" ON public.app_state FOR ALL USING (auth.uid()=user_id) WITH CHECK (auth.uid()=user_id);
    CREATE POLICY "fixture service access" ON public.app_state TO ${roles.service_role} USING (true) WITH CHECK (true);
    GRANT USAGE ON SCHEMA public,auth TO ${Object.values(roles).join(',')};
    GRANT SELECT,INSERT,UPDATE,DELETE ON public.app_state TO ${roles.service_role},${roles.authenticated};
    GRANT TRUNCATE ON public.app_state TO ${roles.service_role};`);
  sql(file('../../../supabase/migrations/20260917040000_app_state_revision.sql'));
  sql(migrated('../../../supabase/migrations/20260917050000_app_state_operation_receipts.sql'));
  sql(service(direct('insert')));
  sql(service(direct('insert', B)));
  // RED: the real old direct writer ignores a durable-looking policy marker.
  // This invokes the SAME protection assertion later used in GREEN, and proves
  // the failure is a successful state mutation (not a missing SQL object).
  sql(`CREATE TABLE public.app_state_write_policies(user_id uuid,key text,minimum_protocol text DEFAULT 'cas-v2',policy_version integer DEFAULT 1,activated_at timestamptz DEFAULT now());
    INSERT INTO public.app_state_write_policies(user_id,key) VALUES (${quote(A)},'milestones');`);
  const redRevision = revision();
  assert.throws(() => fails(service(direct('upsert'))), assert.AssertionError);
  assert.notEqual(revision(), redRevision, 'Baseline must actually mutate the protected synthetic key');
  console.log('RED confirmed: unchanged legacy upsert ignores synthetic policy and mutates state before fence migration');
  sql('DROP TABLE public.app_state_write_policies');
  assert.equal(sql("SELECT confdeltype FROM pg_constraint WHERE conrelid='public.app_state'::regclass AND confrelid='auth.users'::regclass"), 'a', 'Canonical 0012 is NO ACTION, not CASCADE');
  fails(`DELETE FROM auth.users WHERE id=${quote(B)}`, /23503/);
  const beforeSecurity = security();
  const beforeState = state(), beforeReceipts = receipts();
  const migration = migrated('../../../supabase/migrations/20260919010000_app_state_write_fence.sql');
  sql(migration);
  assert.equal(security(), beforeSecurity); assert.equal(state(), beforeState); assert.equal(receipts(), beforeReceipts);
  assert.equal(sql('SELECT count(*) FROM public.app_state_write_policies'), '0');
  assert.equal(contexts(), '0');

  // Default-off preserves actual legacy insert/update/upsert/delete and CAS-v1.
  for (const kind of ['update', 'upsert']) sql(service(direct(kind)));
  const defaultRevision = revision();
  assert.notEqual(sql(service(`UPDATE public.app_state SET value='{"casv1":true}' WHERE ${predicate()} AND state_revision=${quote(defaultRevision)} RETURNING state_revision`)), defaultRevision);
  sql(service(direct('insert', A, 'project-priority-v2')));
  sql(service(direct('delete', A, 'project-priority-v2')));
  assert.equal(apply({ expected: revision() }).outcome, 'applied');
  sql(activate());
  const activated = state();
  // GREEN: exactly the same old upsert now receives the DB error at actual DML.
  fails(service(direct('upsert')));
  for (const kind of ['insert', 'update', 'delete']) fails(service(direct(kind)));
  fails('TRUNCATE public.app_state'); fails(service('TRUNCATE public.app_state'));
  fails(service(`UPDATE public.app_state SET value='{}' WHERE ${predicate()} AND state_revision=${quote(revision())}`));
  assert.equal(sql(service(`UPDATE public.app_state SET value='{}' WHERE ${predicate()} AND state_revision=${quote(randomUUID())} RETURNING state_revision`)), '', 'A stale CAS-v1 matches no row; its trigger never executes');
  assert.equal(state(), activated);
  // Other user, other protected key and arbitrary unrelated keys stay unchanged.
  sql(service(direct('upsert', B)));
  sql(service(direct('upsert', A, 'project-priority-v2')));
  sql(service(direct('upsert', A, 'unrelated-key')));
  fails(service(`UPDATE public.app_state SET key='moved' WHERE ${predicate()}`));
  fails(service(`UPDATE public.app_state SET user_id=${quote(B)} WHERE ${predicate()}`));
  fails(service(`UPDATE public.app_state SET key='milestones' WHERE ${predicate(A, 'unrelated-key')}`));
  fails(service(`UPDATE public.app_state SET user_id=${quote(A)} WHERE ${predicate(B)}`));
  const emptyProtected = randomUUID(); sql(`INSERT INTO auth.users VALUES (${quote(emptyProtected)})`); sql(activate(emptyProtected));
  fails(service(direct('insert', emptyProtected)));
  fails(service(direct('upsert', emptyProtected)));
  fails(service(`UPDATE public.app_state SET user_id=${quote(emptyProtected)} WHERE ${predicate(B)}`));
  for (const forged of ['app.app_state_protocol', 'app_state.write_protocol', 'app_state.protocol', 'app_state.cas_v2', 'app_state.operation_id']) {
    fails(service(`SELECT set_config(${quote(forged)},'cas-v2',false); ${direct('upsert')}`));
  }

  // Privileges, not claims/current_user or service-role RLS bypass, protect the
  // context and activation boundary. Existing app_state grants remain intact.
  const activationSignature = 'public.activate_app_state_write_fence(uuid,text)';
  for (const name of ['anon', 'authenticated', 'service_role']) {
    const role = roles[name];
    assert.equal(sql(`SELECT has_function_privilege(${quote(role)},${quote(activationSignature)},'EXECUTE')`), 'f');
    fails(`SET ROLE ${role}; ${activate(B)}`, /42501/);
    for (const statement of [
      'SELECT * FROM app_state_fence_private.write_context',
      'INSERT INTO app_state_fence_private.write_context DEFAULT VALUES',
      'DELETE FROM app_state_fence_private.write_context',
      'TRUNCATE app_state_fence_private.write_context',
      `INSERT INTO public.app_state_write_policies(user_id,key) VALUES (${quote(B)},'milestones')`,
      'UPDATE public.app_state_write_policies SET minimum_protocol=\'cas-v1\'',
      'DELETE FROM public.app_state_write_policies',
    ]) fails(`SET ROLE ${role}; ${statement}`, /42501/);
  }
  assert.equal(sql("SELECT count(*) FROM pg_policies WHERE schemaname='app_state_fence_private'"), '0');
  assert.equal(sql("SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname='app_state_fence_private' AND has_function_privilege('" + roles.service_role + "',p.oid,'EXECUTE')"), '0');
  fails("UPDATE public.app_state_write_policies SET minimum_protocol='cas-v1'", /PAF02/);
  for (const assignment of ["policy_version=2", "activated_at=now()+interval '1 day'", "key='project-priority-v2'", `user_id=${quote(B)}`]) {
    fails(`UPDATE public.app_state_write_policies SET ${assignment}`, /PAF02/);
  }
  fails('DELETE FROM public.app_state_write_policies', /PAF02/);
  fails('TRUNCATE public.app_state_write_policies', /PAF02/);
  const policyBefore = sql(`SELECT to_jsonb(p) FROM public.app_state_write_policies p WHERE ${predicate()}`);
  sql(activate()); // idempotent activation must not rewrite metadata
  assert.equal(sql(`SELECT to_jsonb(p) FROM public.app_state_write_policies p WHERE ${predicate()}`), policyBefore);
  fails(activate(A, 'unrelated-key'), /22023/);
  // A missing policy/context dependency must fail closed, not become default-off.
  fails(`BEGIN; ALTER TABLE public.app_state_write_policies RENAME TO fixture_missing_policy; ${service(direct('update'))}`, /42P01/);
  fails(`BEGIN; ALTER TABLE app_state_fence_private.write_context RENAME TO fixture_missing_context; ${service(direct('update'))}`, /42P01/);
  assert.equal(state(), activated);
  const triggerCatalog = JSON.parse(sql(`SELECT jsonb_agg(jsonb_build_object('name',t.tgname,'volatility',p.provolatile,'config',p.proconfig,'definer',p.prosecdef))
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.app_state'::regclass AND NOT t.tgisinternal
      AND p.pronamespace='app_state_fence_private'::regnamespace`));
  assert.ok(triggerCatalog?.length > 0, 'The app_state boundary must have a private fence trigger');
  for (const trigger of triggerCatalog) {
    assert.equal(trigger.volatility, 'v', 'Waiting writers need a fresh READ COMMITTED snapshot');
    assert.ok(trigger.config.includes('search_path=pg_catalog'));
    assert.equal(trigger.definer, true, 'Trigger reads private policy/context without granting caller access');
  }
  assert.equal(sql("SELECT relrowsecurity FROM pg_class WHERE oid='app_state_fence_private.write_context'::regclass"), 't');
  for (const isolation of ['REPEATABLE READ', 'SERIALIZABLE']) {
    fails(`BEGIN ISOLATION LEVEL ${isolation}; ${service(direct('upsert'))}`, /0A000/);
    fails(`BEGIN ISOLATION LEVEL ${isolation}; ${service(direct('upsert', B))}`, /0A000/);
    fails(`BEGIN ISOLATION LEVEL ${isolation}; ${activate(B)}`, /0A000/);
    fails(`BEGIN ISOLATION LEVEL ${isolation}; ${service(command({ expected: revision() }))}`, /0A000/);
  }

  // Another SECURITY DEFINER writing as the same owner cannot borrow v2 trust.
  sql(`CREATE FUNCTION public.fixture_other_definer() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ ${direct('update')} $$;
    REVOKE ALL ON FUNCTION public.fixture_other_definer() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.fixture_other_definer() TO ${roles.service_role};`);
  fails(service('SELECT public.fixture_other_definer()'));
  sql('DROP FUNCTION public.fixture_other_definer()');
  for (const kind of ['insert', 'update', 'upsert']) {
    await activationRace(kind, true); await activationRace(kind, false);
  }
  await activationRace('upsert', true, true); await activationRace('upsert', false, true);
  // Direct admin policy INSERT is also ordered, not only the activation RPC.
  await activationRace('update', true, false, true); await activationRace('update', false, false, true);
  await mixedWriterActivationRace();

  // Context is bound to the operation payload, not just owner/transaction/key.
  // A fixture trigger earlier in trigger order deliberately changes NEW.value.
  const beforeRewrite = state(), receiptsBeforeRewrite = receipts();
  sql(`CREATE FUNCTION public.fixture_rewrite_state() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.value='{"unexpected":"rewrite"}'::jsonb; RETURN NEW; END $$;
    CREATE TRIGGER app_state_000_fixture_rewrite BEFORE INSERT OR UPDATE ON public.app_state FOR EACH ROW EXECUTE FUNCTION public.fixture_rewrite_state();`);
  fails(service(command({ expected: revision(), value: { originalRequest: true } })));
  assert.equal(state(), beforeRewrite); assert.equal(receipts(), receiptsBeforeRewrite); assert.equal(contexts(), '0');
  sql('DROP TRIGGER app_state_000_fixture_rewrite ON public.app_state; DROP FUNCTION public.fixture_rewrite_state()');
  // The exact request context has already been consumed before AFTER triggers;
  // it cannot authorize a second same-key DML nested in an unrelated definer.
  sql(`CREATE TABLE public.fixture_nested_denials(marker boolean);
    CREATE FUNCTION public.fixture_nested_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF pg_trigger_depth()>1 THEN RAISE EXCEPTION 'context authorized recursive write' USING ERRCODE='P0002'; END IF;
      BEGIN UPDATE public.app_state SET value=NEW.value WHERE user_id=NEW.user_id AND key=NEW.key;
        RAISE EXCEPTION 'context authorized a second write' USING ERRCODE='P0002';
      EXCEPTION WHEN SQLSTATE 'PAF01' THEN INSERT INTO public.fixture_nested_denials VALUES(true); END;
      RETURN NEW; END $$;
    CREATE TRIGGER fixture_nested_write AFTER INSERT OR UPDATE ON public.app_state FOR EACH ROW EXECUTE FUNCTION public.fixture_nested_write();`);
  assert.equal(apply({ expected: revision(), value: { nestedProbe: true } }).outcome, 'applied');
  assert.equal(sql('SELECT count(*) FROM public.fixture_nested_denials'), '1'); assert.equal(contexts(), '0');
  sql('DROP TRIGGER fixture_nested_write ON public.app_state; DROP FUNCTION public.fixture_nested_write(); DROP TABLE public.fixture_nested_denials');

  const request = { operation: randomUUID(), expected: revision(), value: { exact: { a: 1, b: 2 } } };
  const original = apply(request);
  assert.equal(original.outcome, 'applied'); assert.equal(original.replayed, false);
  assert.equal(contexts(), '0');
  assert.deepEqual(apply({ ...request, value: { exact: { b: 2, a: 1 } } }), { ...original, replayed: true });
  const afterOriginal = state(), originalReceipts = receipts();
  for (const patch of [{ value: { changed: true } }, { expected: revision() }, { create: true, expected: null }]) {
    assert.deepEqual(apply({ ...request, ...patch }), { outcome: 'operation_conflict', replayed: false, state: null });
    assert.equal(state(), afterOriginal); assert.equal(receipts(), originalReceipts);
  }
  const peer = apply({ expected: revision(), value: { newerPeer: true } });
  assert.equal(peer.outcome, 'applied');
  const peerState = state();
  assert.deepEqual(apply(request), { ...original, replayed: true }); assert.equal(state(), peerState);
  const same = { operation: randomUUID(), expected: revision(), value: { concurrentSame: true } };
  const sameResults = await overlap([command(same), command(same)]);
  assert.deepEqual(sameResults.map(result => result.replayed).sort(), [false, true]);
  assert.ok(sameResults.every(result => result.outcome === 'applied'));
  assert.deepEqual(sameResults[0].state, sameResults[1].state);
  const changedId = randomUUID(), changedExpected = revision();
  const changed = await overlap([1, 2].map(value => command({ operation: changedId, expected: changedExpected, value })));
  assert.deepEqual(changed.map(result => result.outcome).sort(), ['applied', 'operation_conflict']);
  const competingRevision = revision();
  const competing = await overlap([1, 2].map(value => command({ expected: competingRevision, value })));
  assert.deepEqual(competing.map(result => result.outcome).sort(), ['applied', 'state_conflict']);
  const createResults = await overlap([1, 2].map(value => command({ user: emptyProtected, value })));
  assert.deepEqual(createResults.map(result => result.outcome).sort(), ['applied', 'state_conflict']);
  assert.equal(contexts(), '0');

  // Same backend and same transaction after successful RPC: a subsequent legacy
  // write must fail. The inner exception block is a real PostgreSQL savepoint.
  const sameSession = command({ expected: revision(), value: { pooled: true } });
  sql(service(`BEGIN; ${sameSession}; DO $$ BEGIN BEGIN ${direct('update')}; RAISE EXCEPTION 'legacy was accepted'; EXCEPTION WHEN SQLSTATE 'PAF01' THEN NULL; END; END $$; COMMIT;
    DO $$ BEGIN BEGIN ${direct('upsert')}; RAISE EXCEPTION 'legacy was accepted'; EXCEPTION WHEN SQLSTATE 'PAF01' THEN NULL; END; END $$;`));
  assert.equal(contexts(), '0');
  const rollbackState = state(), rollbackReceipts = receipts();
  sql(service(`BEGIN; ${command({ expected: revision(), value: { rollback: true } })}; ROLLBACK;
    DO $$ BEGIN BEGIN ${direct('update')}; RAISE EXCEPTION 'legacy was accepted'; EXCEPTION WHEN SQLSTATE 'PAF01' THEN NULL; END; END $$;`));
  assert.equal(state(), rollbackState); assert.equal(receipts(), rollbackReceipts); assert.equal(contexts(), '0');

  // Receipt failure after state DML rolls back its state, revision and context,
  // even when a caller catches the error and continues on that same backend.
  sql(`CREATE FUNCTION public.fixture_reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture receipt rejected' USING ERRCODE='P0001'; END $$;
    CREATE TRIGGER fixture_reject_receipt BEFORE INSERT ON public.app_state_operation_receipts FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt();`);
  const rejected = command({ expected: revision(), value: { rejected: true } });
  fails(service(rejected), /fixture receipt rejected/);
  sql(service(`DO $$ BEGIN BEGIN ${rejected.replace(/^SELECT /, 'PERFORM ')}; RAISE EXCEPTION 'receipt was accepted' USING ERRCODE='P0002'; EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
    BEGIN ${direct('upsert')}; RAISE EXCEPTION 'legacy was accepted'; EXCEPTION WHEN SQLSTATE 'PAF01' THEN NULL; END; END $$;`));
  assert.equal(state(), rollbackState); assert.equal(receipts(), rollbackReceipts); assert.equal(contexts(), '0');
  sql('DROP TRIGGER fixture_reject_receipt ON public.app_state_operation_receipts; DROP FUNCTION public.fixture_reject_receipt()');
  assert.equal(JSON.parse(sql(service(rejected))).outcome, 'applied');

  const beforeDmlFailure = state(), receiptsBeforeDmlFailure = receipts();
  sql(`CREATE FUNCTION public.fixture_reject_state() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture state rejected' USING ERRCODE='P0001'; END $$;
    CREATE TRIGGER fixture_reject_state AFTER INSERT OR UPDATE ON public.app_state FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_state();`);
  const rejectedDml = command({ expected: revision(), value: { rejectDuringDml: true } }).replace(/^SELECT /, 'PERFORM ');
  sql(service(`DO $$ BEGIN BEGIN ${rejectedDml}; RAISE EXCEPTION 'state was accepted' USING ERRCODE='P0002'; EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
    BEGIN ${direct('upsert')}; RAISE EXCEPTION 'legacy was accepted'; EXCEPTION WHEN SQLSTATE 'PAF01' THEN NULL; END; END $$;`));
  assert.equal(state(), beforeDmlFailure); assert.equal(receipts(), receiptsBeforeDmlFailure); assert.equal(contexts(), '0');
  sql('DROP TRIGGER fixture_reject_state ON public.app_state; DROP FUNCTION public.fixture_reject_state()');

  // Canonical NO ACTION FK deliberately remains NO ACTION. The fence does not
  // invent a broad trigger-depth account-deletion bypass or a schema cascade.
  fails(`DELETE FROM auth.users WHERE id=${quote(A)}`, /23503/);
  assert.notEqual(state(), '');
  // An account with only a policy and a conflict receipt has no app_state FK
  // blocker; both dependent rows still follow their explicit cascade contracts.
  const policyOnlyUser = randomUUID(); sql(`INSERT INTO auth.users VALUES (${quote(policyOnlyUser)})`);
  sql(activate(policyOnlyUser));
  assert.equal(apply({ user: policyOnlyUser, expected: randomUUID() }).outcome, 'state_conflict');
  sql(`DELETE FROM auth.users WHERE id=${quote(policyOnlyUser)}`);
  assert.equal(sql(`SELECT count(*) FROM public.app_state_write_policies WHERE user_id=${quote(policyOnlyUser)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.app_state_operation_receipts WHERE user_id=${quote(policyOnlyUser)}`), '0');
  const reapplyState = state(), reapplyReceipts = receipts();
  const reapplyPolicies = sql('SELECT jsonb_agg(to_jsonb(p) ORDER BY user_id,key) FROM public.app_state_write_policies p');
  sql(migration);
  assert.equal(state(), reapplyState); assert.equal(receipts(), reapplyReceipts);
  assert.equal(sql('SELECT jsonb_agg(to_jsonb(p) ORDER BY user_id,key) FROM public.app_state_write_policies p'), reapplyPolicies);
  assert.equal(contexts(), '0'); assert.equal(security(), beforeSecurity); assert.equal(roleSnapshot(), sharedRolesBefore);
  fails(service(direct('upsert')));
  assert.deepEqual(apply(request), { ...original, replayed: true });
  console.log(JSON.stringify({ passed: true, database: 'disposable-local', checks: [
    'RED baseline mutation / GREEN same unchanged legacy upsert rejected', 'default-off legacy and v1 compatibility',
    'direct insert/update/upsert/delete and old/new user/key moves', 'scope isolation and no-match v1 nonmutation',
    'activation-first and writer-first overlapping INSERT/UPDATE/UPSERT with observed waits', 'direct admin policy insertion ordered',
    'GUC forgery and other SECURITY DEFINER rejected', 'context and activation ACL denial', 'unsupported isolation rejected',
    'v2 full equality, concurrency, immutable receipts and historical replay after newer peer',
    'transaction, same backend, caught savepoint and receipt-failure cleanup', 'zero context at rest',
    'canonical auth.users NO ACTION behavior', 'idempotent migration and unchanged app_state security/shared roles',
  ] }));
} catch (error) {
  const detail = String(error.stderr || error.message);
  if (/Operation not permitted|Permission denied|could not connect|connection .*failed|Connection refused/i.test(detail)) {
    console.error('Local PostgreSQL connection failed or sandbox loopback was denied. Run in the parent environment; no remote fallback is attempted.');
  }
  throw error;
} finally {
  // All barriers have their own finally. Also terminate unforeseen outstanding
  // clients before dropping the owned fixture database (including spawn errors).
  await Promise.all([...children].map(child => new Promise(resolve => {
    child.once('close', resolve); child.kill('SIGTERM');
  })));
  try {
    if (createdDatabase) call('postgres', `DROP DATABASE ${db} WITH (FORCE)`);
  } finally {
    for (const role of createdRoles.reverse()) call('postgres', `DROP ROLE ${role}`);
  }
}
