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
const db = `pa_receipts_test_${randomUUID().replaceAll('-', '')}`;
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
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const predicate = (user = A, key = 'milestones') => `user_id='${user}' AND key='${key}'`;
const revision = (user = A, key = 'milestones') => sql(`SELECT state_revision FROM public.app_state WHERE ${predicate(user, key)}`);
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

const quote = value => value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;
const signature = 'public.app_state_apply_operation(uuid,text,uuid,uuid,boolean,jsonb)';
const roles = {}, createdRoles = [];
const receipts = () => sql('SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY user_id,key,operation_id),\'[]\') FROM public.app_state_operation_receipts r');
const states = () => sql('SELECT jsonb_agg(to_jsonb(s) ORDER BY user_id,key) FROM public.app_state s');
const command = ({ user = A, key = 'milestones', operation = randomUUID(), expected = null, create = expected === null, value = { edit: true } } = {}) =>
  `SELECT public.app_state_apply_operation(${quote(user)}::uuid,${quote(key)},${quote(operation)}::uuid,${quote(expected)}::uuid,${quote(create)}::boolean,${quote(JSON.stringify(value))}::jsonb)`;
const service = statement => `SET ROLE ${roles.service_role}; ${statement}`;
const apply = options => JSON.parse(sql(service(command(options))));
const overlapping = async statements => {
  const results = await concurrent(statements.map(service));
  for (const result of results) assert.equal(result.status, 'fulfilled', result.reason?.stderr);
  return results.map(result => JSON.parse(result.value.stdout.trim()));
};
const applied = result => {
  assert.equal(result.outcome, 'applied');
  assert.match(result.state.state_revision, uuid);
};
let createdDatabase = false;
try {
  call('postgres', `CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8';`);
  createdDatabase = true;
  // Use existing nonsuper roles unchanged; if absent, substitute only that role
  // identifier in the real migration with an owned random NOLOGIN fixture role.
  // Never create/alter shared roles on a developer's PostgreSQL cluster.
  const sharedRolesBefore = sql("SELECT jsonb_agg(to_jsonb(r) ORDER BY rolname) FROM pg_roles r WHERE rolname IN ('anon','authenticated','service_role')");
  for (const name of ['anon', 'authenticated', 'service_role']) {
    const existing = sql(`SELECT rolname FROM pg_roles WHERE rolname='${name}' AND NOT rolsuper AND (rolname='service_role' OR NOT rolbypassrls)`);
    if (existing) roles[name] = existing;
    else {
      const role = `${db}_${name}`;
      sql(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      createdRoles.push(role); roles[name] = role;
    }
  }
  sql(`CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    INSERT INTO auth.users VALUES ('${A}'),('${B}');`);
  sql(file('migrations/0012-app-state.sql'));
  sql(`ALTER TABLE public.app_state ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "own app_state" ON public.app_state FOR ALL USING (auth.uid()=user_id) WITH CHECK (auth.uid()=user_id);
    GRANT USAGE ON SCHEMA public,auth TO ${Object.values(roles).join(',')};
    GRANT SELECT,INSERT,UPDATE,DELETE ON public.app_state TO ${roles.authenticated};
    INSERT INTO public.app_state(user_id,key,value) VALUES ('${A}','milestones','{"old":"A"}'),('${B}','milestones','{"old":"B"}');`);
  sql(file('../../../supabase/migrations/20260917040000_app_state_revision.sql'));
  const beforeSecurity = security(), beforeState = states();
  let migration = file('../../../supabase/migrations/20260917050000_app_state_operation_receipts.sql');
  for (const [name, role] of Object.entries(roles)) migration = migration.replaceAll(new RegExp(`\\b${name}\\b`, 'g'), role);
  sql(migration);
  // Opt in to running this unchanged receipt regression against the fence RPC.
  // Policies remain absent: default-off compatibility is part of the contract.
  let fenceMigration;
  if (process.env.PA_TEST_APP_STATE_WRITE_FENCE === '1') {
    fenceMigration = file('../../../supabase/migrations/20260919010000_app_state_write_fence.sql');
    for (const [name, role] of Object.entries(roles)) fenceMigration = fenceMigration.replaceAll(new RegExp(`\\b${name}\\b`, 'g'), role);
    sql(fenceMigration);
  }
  assert.equal(security(), beforeSecurity);
  assert.equal(states(), beforeState);
  assert.equal(sql(`SELECT prosecdef FROM pg_proc WHERE oid='${signature}'::regprocedure`), 't');
  assert.equal(sql(`SELECT proconfig::text FROM pg_proc WHERE oid='${signature}'::regprocedure`), '{search_path=pg_catalog}');
  assert.equal(sql("SELECT relrowsecurity FROM pg_class WHERE oid='public.app_state_operation_receipts'::regclass"), 't');
  assert.equal(sql("SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='app_state_operation_receipts'"), '0');

  // Exact requests replay, including JSONB object key order; payload/condition
  // changes must not rotate state or replace the receipt.
  const firstRequest = { operation: randomUUID(), expected: revision(), value: { x: 1, nested: { a: 1, b: 2 } } };
  const first = apply(firstRequest); applied(first); assert.equal(first.replayed, false);
  assert.notEqual(first.state.state_revision, firstRequest.expected);
  const replay = apply({ ...firstRequest, value: { nested: { b: 2, a: 1 }, x: 1 } });
  assert.deepEqual(replay, { ...first, replayed: true });
  const firstReceipt = receipts(), firstState = states();
  for (const patch of [{ value: { x: 2 } }, { expected: first.state.state_revision }, { expected: null, create: true }]) {
    assert.deepEqual(apply({ ...firstRequest, ...patch }), { outcome: 'operation_conflict', replayed: false, state: null });
    assert.equal(states(), firstState); assert.equal(receipts(), firstReceipt);
  }

  // Fixture-only audit proves identical replay performs exactly one state write.
  sql(`CREATE TABLE public.fixture_state_writes(revision uuid NOT NULL);
    CREATE FUNCTION public.fixture_count_state_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO public.fixture_state_writes VALUES (NEW.state_revision); RETURN NEW; END $$;
    CREATE TRIGGER fixture_count_state_write AFTER INSERT OR UPDATE ON public.app_state
    FOR EACH ROW EXECUTE FUNCTION public.fixture_count_state_write();`);
  const same = { operation: randomUUID(), expected: revision(), value: { concurrent: true } };
  const sameResults = await overlapping([command(same), command(same)]);
  sameResults.forEach(applied);
  assert.deepEqual(sameResults.map(r => r.replayed).sort(), [false, true]);
  assert.deepEqual(sameResults[0].state, sameResults[1].state);
  assert.equal(revision(), sameResults[0].state.state_revision);
  assert.equal(sql(`SELECT count(*) FROM public.app_state_operation_receipts WHERE operation_id='${same.operation}'`), '1');
  assert.equal(sql('SELECT count(*) FROM public.fixture_state_writes'), '1');
  sql('DROP TRIGGER fixture_count_state_write ON public.app_state; DROP FUNCTION public.fixture_count_state_write(); DROP TABLE public.fixture_state_writes');

  const changedId = randomUUID(), changedExpected = revision();
  const changedRequests = [1, 2].map(value => ({ operation: changedId, expected: changedExpected, value }));
  const changedResults = await overlapping(changedRequests.map(command));
  assert.equal(changedResults.filter(r => r.outcome === 'applied').length, 1);
  assert.equal(changedResults.filter(r => r.outcome === 'operation_conflict').length, 1);
  const changedWinner = changedResults.find(r => r.outcome === 'applied');
  assert.equal(revision(), changedWinner.state.state_revision);
  assert.equal(sql(`SELECT count(*) FROM public.app_state_operation_receipts WHERE operation_id='${changedId}'`), '1');

  const expected = revision();
  const competitors = [1, 2].map(value => ({ operation: randomUUID(), expected, value }));
  const competed = await overlapping(competitors.map(command));
  assert.equal(competed.filter(r => r.outcome === 'applied').length, 1);
  assert.equal(competed.filter(r => r.outcome === 'state_conflict').length, 1);
  const winner = competed.find(r => r.outcome === 'applied');
  assert.equal(revision(), winner.state.state_revision);
  for (let i = 0; i < competitors.length; i++) assert.deepEqual(apply(competitors[i]), { ...competed[i], replayed: true });

  const creators = [1, 2].map(value => ({ key: 'project-priority-v2', operation: randomUUID(), value }));
  const created = await overlapping(creators.map(command));
  assert.equal(created.filter(r => r.outcome === 'applied').length, 1);
  const loserIndex = created.findIndex(r => r.outcome === 'state_conflict');
  assert.notEqual(loserIndex, -1);
  assert.equal(sql(`SELECT count(*) FROM public.app_state WHERE ${predicate(A, 'project-priority-v2')}`), '1');
  // Once a create conflict is recorded, removing the row does not make it write.
  sql(`DELETE FROM public.app_state WHERE ${predicate(A, 'project-priority-v2')}`);
  assert.deepEqual(apply(creators[loserIndex]), { outcome: 'state_conflict', replayed: true, state: null });
  assert.equal(revision(A, 'project-priority-v2'), '');
  assert.deepEqual(apply({ ...creators[loserIndex], value: 'changed after conflict' }), { outcome: 'operation_conflict', replayed: false, state: null });
  assert.equal(revision(A, 'project-priority-v2'), '');

  // Missing UPDATE also stays a conflict even after the key is created.
  const missing = { key: 'project-priority-v2', operation: randomUUID(), expected: randomUUID() };
  assert.equal(apply(missing).outcome, 'state_conflict');
  applied(apply({ key: 'project-priority-v2' }));
  const afterCreate = states();
  assert.deepEqual(apply(missing), { outcome: 'state_conflict', replayed: true, state: null });
  assert.equal(states(), afterCreate);

  // Lost response: after a different committed write, return the old receipt
  // while leaving BOTH current value and current revision untouched.
  const lostRequest = { operation: randomUUID(), expected: revision(), value: { old: 'lost response' } };
  const lost = apply(lostRequest); applied(lost);
  const newer = apply({ expected: lost.state.state_revision, value: { newer: true } }); applied(newer);
  const newerState = states();
  assert.deepEqual(apply(lostRequest), { ...lost, replayed: true });
  assert.equal(states(), newerState); assert.equal(revision(), newer.state.state_revision);

  // Same operation UUID is independent across both users and both keys.
  const scopedOperation = randomUUID();
  const scoped = [];
  for (const user of [A, B]) for (const key of ['milestones', 'project-priority-v2']) {
    const current = revision(user, key);
    const request = { user, key, operation: scopedOperation, expected: current || null, value: { user, key } };
    const result = apply(request); applied(result); scoped.push([request, result]);
    assert.equal(result.state.user_id, user); assert.equal(result.state.key, key);
  }
  assert.equal(new Set(scoped.map(([, result]) => result.state.state_revision)).size, 4);
  for (const [request, result] of scoped) assert.deepEqual(apply(request), { ...result, replayed: true });
  const beforeCrossUser = states();
  assert.equal(apply({ user: A, expected: revision(B) }).outcome, 'state_conflict');
  assert.equal(states(), beforeCrossUser);

  // Validate every SQL boundary even when invoked without the HTTP server.
  const beforeInvalid = states(), receiptsBeforeInvalid = receipts();
  for (const patch of [{ user: null }, { key: null }, { key: 'other' }, { operation: null }, { create: null }, { create: false, expected: null }, { create: true, expected: randomUUID() }, { value: null }]) {
    fails(service(command(patch)), /22023/);
  }
  fails(service(`SELECT public.app_state_apply_operation('${A}','milestones','${randomUUID()}',NULL,true,NULL)`), /22023/);
  assert.equal(states(), beforeInvalid); assert.equal(receipts(), receiptsBeforeInvalid);
  // Invalid FK is an error, not a receipt claiming a conflict.
  fails(service(command({ user: randomUUID() })), /23503/);
  assert.equal(receipts(), receiptsBeforeInvalid);

  for (const name of ['anon', 'authenticated', 'service_role']) {
    const role = roles[name];
    for (const statement of [
      'SELECT * FROM public.app_state_operation_receipts',
      `INSERT INTO public.app_state_operation_receipts(user_id,key,operation_id,request,outcome) VALUES ('${A}','milestones','${randomUUID()}','{}','state_conflict')`,
      "UPDATE public.app_state_operation_receipts SET outcome='state_conflict'",
      'DELETE FROM public.app_state_operation_receipts',
      'TRUNCATE public.app_state_operation_receipts',
    ]) fails(`SET ROLE ${role}; ${statement}`, /42501/);
    assert.equal(sql(`SELECT has_function_privilege('${role}','${signature}','EXECUTE')`), name === 'service_role' ? 't' : 'f');
    if (name !== 'service_role') fails(`SET ROLE ${role}; ${command()}`, /42501/);
  }
  assert.equal(sql(`SELECT count(*) FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid='${signature}'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE'`), '0');
  fails("UPDATE public.app_state_operation_receipts SET request='{}'", /55000/);

  // Deliberately reject receipt insertion in this owned fixture. The RPC's
  // earlier UPDATE/INSERT and trigger revision must roll back as one unit.
  sql(`CREATE FUNCTION public.fixture_reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture receipt rejected'; END $$;
    CREATE TRIGGER fixture_reject_receipt BEFORE INSERT ON public.app_state_operation_receipts FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt();`);
  const beforeRollback = states(), receiptsBeforeRollback = receipts();
  const rejected = { operation: randomUUID(), expected: revision(), value: { must: 'rollback' } };
  fails(service(command(rejected)), /fixture receipt rejected/);
  assert.equal(states(), beforeRollback); assert.equal(receipts(), receiptsBeforeRollback);
  // Exercise insert rollback as well on an owned third user.
  const C = randomUUID(); sql(`INSERT INTO auth.users VALUES ('${C}')`);
  const rejectedCreate = { user: C, operation: randomUUID() };
  fails(service(command(rejectedCreate)), /fixture receipt rejected/);
  assert.equal(revision(C), ''); assert.equal(receipts(), receiptsBeforeRollback);
  sql('DROP TRIGGER fixture_reject_receipt ON public.app_state_operation_receipts; DROP FUNCTION public.fixture_reject_receipt()');
  applied(apply(rejected)); // failed transaction left no hidden receipt
  applied(apply(rejectedCreate));

  const beforeReplay = receipts(), stateBeforeReplay = states();
  const receiptSecurity = () => sql("SELECT jsonb_build_object('acl',relacl,'rls',relrowsecurity,'owner',relowner) FROM pg_class WHERE oid='public.app_state_operation_receipts'::regclass");
  const receiptSecurityBefore = receiptSecurity();
  sql(migration);
  // The older migration replaces the RPC. Reapply the additive fence so the
  // final replay assertion still executes the current function definition.
  if (fenceMigration) sql(fenceMigration);
  assert.equal(receipts(), beforeReplay); assert.equal(states(), stateBeforeReplay);
  assert.equal(receiptSecurity(), receiptSecurityBefore); assert.equal(security(), beforeSecurity);
  assert.deepEqual(apply(lostRequest), { ...lost, replayed: true });
  // Deliberate account removal can cascade receipts after existing app_state
  // rows are removed (its pre-existing FK has no cascade).
  sql(`DELETE FROM public.app_state WHERE user_id='${C}'; DELETE FROM auth.users WHERE id='${C}'`);
  assert.equal(sql(`SELECT count(*) FROM public.app_state_operation_receipts WHERE user_id='${C}'`), '0');
  assert.equal(sql("SELECT jsonb_agg(to_jsonb(r) ORDER BY rolname) FROM pg_roles r WHERE rolname IN ('anon','authenticated','service_role')"), sharedRolesBefore);
  assert.equal(security(), beforeSecurity);
  console.log(JSON.stringify({ passed: true, database: 'disposable-local', checks: [
    'JSONB replay and immutable request', 'overlapping same-operation single revision',
    'overlapping different-operation CAS', 'overlapping create race', 'permanent conflict receipts',
    'historical response-loss replay preserves newer state', 'two users and both keys',
    'SQL argument and null validation', 'service-only RPC and no direct receipt access',
    'receipt rejection rolls back update and insert', 'migration replay preserves data and security',
    'existing app_state policies/grants/roles unchanged', 'account deletion cascade',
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
    for (const role of createdRoles.reverse()) call('postgres', `DROP ROLE ${role};`);
  }
}
