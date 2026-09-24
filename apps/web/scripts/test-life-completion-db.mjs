import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Test harness only: run every original assertion against the upgraded core.
if (process.env.PA_TEST_COMPLETION_V2 && process.env.PA_TEST_COMPLETION_V2 !== '1') {
  throw new Error('LOCAL_ONLY: PA_TEST_COMPLETION_V2 must be unset, empty, or exactly 1');
}
const testV2 = process.env.PA_TEST_COMPLETION_V2 === '1';

// Shared DB-test convention: random template0 database on the disposable service.
// No dotenv, DATABASE_URL, application credentials, service files or .psqlrc.
if (process.argv.length > 2 ||
    (process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439')) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439, no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.startsWith('PG') && !/DATABASE_URL|SUPABASE/.test(key)));
Object.assign(env, { PGCONNECT_TIMEOUT: '3', PGCLIENTENCODING: 'UTF8', PGPASSFILE: '/nonexistent-r4201-passfile',
  PGOPTIONS: '-c statement_timeout=15000 -c lock_timeout=10000' });
const database = `pa_life_test_${randomUUID().replaceAll('-', '')}`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1',
  '-h', '127.0.0.1', '-p', '55439',
  ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), {
  input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
}).trim();
const sql = input => call(database, input);
const parallelSql = input => promisify(execFile)('psql', [...args(database), '-c', input], { env, encoding: 'utf8' });
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const quote = value => value == null ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const users = [randomUUID(), randomUUID()];
const checks = [];
const check = (name, fn) => { fn(); checks.push(name); console.log(`ok ${checks.length} - ${name}`); };
const fails = (statement, pattern) => {
  let failure;
  try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure');
  assert.match(String(failure.stderr || failure.message), pattern);
};
const command = (source, id, done, { user = users[0], event = randomUUID(), expected = null, links = true } = {}) =>
  `SET ROLE service_role; SELECT public.life_complete_command(${quote(user)},${quote(source)},${quote(id)},${done},${quote(event)},${quote(expected)},${links});`;
const run = (...values) => JSON.parse(sql(command(...values)));
const row = (table, id) => JSON.parse(sql(`SELECT to_jsonb(t) FROM ${table} t WHERE id=${quote(id)}`));
const snapshot = () => sql(`SELECT jsonb_build_object(
  'goals',(SELECT jsonb_agg(to_jsonb(g) ORDER BY id) FROM goals g),
  'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM calendar_events e),
  'links',(SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM goal_event_links l),
  'ledger',(SELECT jsonb_agg(to_jsonb(c) ORDER BY user_id,event_uuid) FROM life_completion_commands c))`);
const goal = (status = 'blocked', done = false, user = users[0]) => {
  const id = randomUUID();
  sql(`INSERT INTO goals(id,user_id,title,status,done,column_name,horizon,target_date,due_at,archived,archived_at,notes)
    VALUES (${quote(id)},${quote(user)},'synthetic goal',${quote(status)},${done},'tomorrow','this_week',
      '2026-09-20','2026-09-20 12:00Z',true,'2026-09-01 12:00Z','preserve')`);
  return id;
};
const event = (user = users[0]) => {
  const id = randomUUID();
  sql(`INSERT INTO calendar_events(id,user_id,title,date,start_at,end_at,notes)
    VALUES (${quote(id)},${quote(user)},'synthetic event','2026-09-20','2026-09-20 12:00Z','2026-09-20 13:00Z','preserve')`);
  return id;
};
const link = (g, e, enabled = true, user = users[0], type = 'scheduled_for') => {
  const id = randomUUID();
  sql(`INSERT INTO goal_event_links(id,user_id,goal_id,event_id,sync_completion,link_type)
    VALUES (${quote(id)},${quote(user)},${quote(g)},${quote(e)},${enabled},${quote(type)})`);
  return id;
};
const migration = file('../../../supabase/migrations/20260914060000_life_completion_commands.sql') +
  (testV2 ? '\n' + file('../../../supabase/migrations/20260914070000_life_completion_v2.sql') : '');
const v1Rollback = file('../../../supabase/rollbacks/20260914060000_life_completion_commands.sql');
const v2Rollback = testV2 ? file('../../../supabase/rollbacks/20260914070000_life_completion_v2.sql') : '';
const rollback = (testV2 ? v2Rollback + '\n' : '') + v1Rollback;
let created = false;
try {
  // Match the shared harnesses: PGUSER selects the local test administrator;
  // otherwise libpq uses the OS username (initdb's default bootstrap role).
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8';`);
  created = true;
  assert.equal(sql('SHOW server_encoding'), 'UTF8');
  sql(`CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES (${quote(users[0])}),(${quote(users[1])});
    CREATE TABLE saved_urls(id uuid PRIMARY KEY);`);
  // Execute the actual UUID DDL and ownership migrations, without rewriting IDs/types.
  sql(file('migrations/0009-local-first-canonical.sql'));
  sql(file('migrations/0011-multi-tenant.sql').replaceAll(':owner_id', quote(users[0])));
  sql(file('migrations/0025-life-os-ownership.sql'));
  const corruptGoal = goal(); const foreignEvent = event(users[1]);
  const badTargetLink = link(corruptGoal, foreignEvent);
  const disabledCorruptGoal = goal();
  const disabledBadLink = link(disabledCorruptGoal,foreignEvent,false);
  const wrongOwnerGoal = goal(); const sameOwnerEvent = event();
  const badOwnerLink = link(wrongOwnerGoal, sameOwnerEvent, true, users[1]);
  const initialGoals = sql('SELECT jsonb_agg(to_jsonb(g) ORDER BY id) FROM goals g');
  sql(migration);
  check('additive migration does not normalize legacy rows or reset link flags', () => {
    assert.equal(sql(`SELECT jsonb_agg(to_jsonb(g)-'previous_work_status'-'reopened_from'-'completion_event_uuid' ORDER BY id) FROM goals g`), initialGoals);
    const before = snapshot(); sql(migration); assert.equal(snapshot(), before);
  });
  check('empty structural rollback and reinstall', () => { sql(rollback); sql(migration); });
  check('corrupt target / link ownership rejected without partial writes or foreign details', () => {
    for (const [source, id, user] of [['goal',corruptGoal,users[0]],['goal',wrongOwnerGoal,users[0]],
      ['event',foreignEvent,users[1]],['event',sameOwnerEvent,users[0]],['goal',disabledCorruptGoal,users[0]]]) {
      const before = snapshot();
      fails(command(source, id, true, {user}), /LINK_OWNERSHIP_CONFLICT/);
      assert.equal(snapshot(), before);
    }
    // Independently completing the owned source does not inspect corrupt links.
    run('goal', corruptGoal, true, { links: false });
    assert.equal(row('calendar_events', foreignEvent).done, false);
    sql(`DELETE FROM goal_event_links WHERE id IN (${quote(badTargetLink)},${quote(badOwnerLink)},${quote(disabledBadLink)})`);
    fails(`INSERT INTO goal_event_links(user_id,goal_id,event_id) VALUES
      (${quote(users[0])},${quote(corruptGoal)},${quote(foreignEvent)})`, /foreign key/);
    fails(`INSERT INTO goal_event_links(user_id,goal_id,event_id) VALUES
      (${quote(users[1])},${quote(wrongOwnerGoal)},${quote(sameOwnerEvent)})`, /foreign key/);
  });
  check('goal fan-out, duplicate links, true/false flags and one-hop boundary', () => {
    const g = goal(); const other = goal('deferred');
    const e1 = event(); const e2 = event(); const disabled = event(); const secondHop = event();
    link(g,e1); link(g,e1,true,users[0],'evidence'); link(g,e2); link(g,disabled,false);
    link(other,e1); link(other,secondHop);
    const originals = [row('goals',g),row('calendar_events',e1)];
    const linksBefore = sql('SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM goal_event_links l');
    const result = run('goal',g,true);
    assert.equal(result.goals.length,1); assert.equal(result.events.length,2);
    assert.equal(row('goals',g).status,'done'); assert.equal(row('goals',g).previous_work_status,'blocked');
    for (const id of [e1,e2]) assert.equal(row('calendar_events',id).done,true);
    assert.equal(row('calendar_events',disabled).done,false);
    assert.equal(row('goals',other).done,false); assert.equal(row('calendar_events',secondHop).done,false);
    run('goal',g,true); run('goal',g,false);
    assert.equal(row('goals',g).status,'blocked'); assert.equal(row('goals',g).done_at,null);
    for (const id of [e1,e2]) assert.equal(row('calendar_events',id).status,'scheduled');
    for (const [index, table, id] of [[0,'goals',g],[1,'calendar_events',e1]]) {
      const strip = value => Object.fromEntries(Object.entries(value).filter(([key]) =>
        !['done','done_at','status','updated_at','previous_work_status','reopened_from','completion_event_uuid'].includes(key)));
      assert.deepEqual(strip(row(table,id)),strip(originals[index]));
    }
    assert.equal(sql('SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM goal_event_links l'),linksBefore);
  });
  check('event fan-out restores each work state, false links and one-hop boundary', () => {
    const e = event(); const secondHop = event(); const g1 = goal('in_progress'); const g2 = goal('cancelled'); const off = goal();
    link(g1,e); link(g2,e); link(off,e,false); link(g1,secondHop);
    const result = run('event',e,true); assert.equal(result.goals.length,2); assert.equal(result.events.length,1);
    assert.equal(row('goals',off).done,false); assert.equal(row('calendar_events',secondHop).done,false);
    run('event',e,true); run('event',e,false);
    assert.equal(row('goals',g1).status,'in_progress'); assert.equal(row('goals',g2).status,'cancelled');
    run('event',e,true,{links:false}); assert.equal(row('goals',g1).done,false);
    run('event',e,false,{links:false}); assert.equal(row('calendar_events',e).done,false);
  });
  check('defensive NULL-link semantics, bidirectional duplicate enabled/disabled links', () => {
    // Real baseline is NOT NULL. Temporarily emulate a historical nullable schema.
    sql('ALTER TABLE goal_event_links ALTER COLUMN sync_completion DROP NOT NULL');
    for (const source of ['goal','event']) {
      const g = goal(); const e = event();
      const nullLink = link(g,e); link(g,e,false,users[0],'evidence');
      sql(`UPDATE goal_event_links SET sync_completion=NULL WHERE id=${quote(nullLink)}`);
      const result = run(source,source==='goal'?g:e,true);
      assert.equal(result.goals.length,1); assert.equal(result.events.length,1);
      assert.equal(row('goals',g).done,true); assert.equal(row('calendar_events',e).done,true);
      sql(`UPDATE goal_event_links SET sync_completion=true WHERE id=${quote(nullLink)}`);
    }
    sql('ALTER TABLE goal_event_links ALTER COLUMN sync_completion SET NOT NULL');
  });
  check('completed blocked recovery and legacy unknown done fallback', () => {
    for (const repeat of [false,true]) {
      const g = goal('blocked',true);
      if (repeat) { run('goal',g,true); run('goal',g,true); }
      run('goal',g,false); assert.equal(row('goals',g).status,'blocked');
      assert.notEqual(row('goals',g).reopened_from,'legacy_done_unknown');
    }
    for (const done of [false,true]) {
      const g = goal('done',done); run('goal',g,true); run('goal',g,false);
      assert.equal(row('goals',g).status,'todo'); assert.equal(row('goals',g).reopened_from,'legacy_done_unknown');
    }
    const g = goal('done',true); run('goal',g,false);
    assert.equal(row('goals',g).reopened_from,'legacy_done_unknown');
  });
  check('lost-response replay returns original snapshot without any writes, even after reopen', () => {
    const g = goal(); const e = event(); link(g,e);
    const options = {event:randomUUID(),expected:sql(`SELECT updated_at::text FROM goals WHERE id=${quote(g)}`)};
    const result = run('goal',g,true,options); run('goal',g,false);
    const before = snapshot(); assert.deepEqual(run('goal',g,true,options),result); assert.equal(snapshot(),before);
    for (const patch of [{links:false},{done:false},{expected:null},{id:goal()},{source:'event',id:e}]) {
      fails(command(patch.source || 'goal',patch.id || g,patch.done ?? true,{...options,...patch}), /IDEMPOTENCY_CONFLICT/);
    }
    // Same timestamp instant with a different zone representation is the same request.
    const equivalent = sql(`SELECT ${quote(options.expected)}::timestamptz AT TIME ZONE 'UTC'`) + '+00:00';
    assert.deepEqual(run('goal',g,true,{...options,expected:equivalent}),result);
    fails(command('goal',g,true,{...options,user:users[1]}), /NOT_FOUND/);
    const own = goal('todo',false,users[1]); run('goal',own,true,{user:users[1],event:options.event});
    // Ownership is rechecked BEFORE returning a stored receipt.
    sql(`DELETE FROM goal_event_links WHERE goal_id=${quote(g)};
      UPDATE calendar_events SET user_id=${quote(users[1])} WHERE id=${quote(e)}`);
    fails(command('goal',g,true,options), /LINK_OWNERSHIP_CONFLICT/);
    sql(`DELETE FROM goals WHERE id=${quote(g)}`);
    fails(command('goal',g,true,options), /NOT_FOUND/);
  });
  check('optional precondition, stale rejection, precise timestamps and argument validation', () => {
    const g = goal(); const before = sql(`SELECT updated_at::text FROM goals WHERE id=${quote(g)}`);
    run('goal',g,true,{expected:before});
    assert.equal(sql(`SELECT updated_at > ${quote(before)}::timestamptz FROM goals WHERE id=${quote(g)}`),'t');
    const state = snapshot(); fails(command('goal',g,false,{expected:before}),/VERSION_CONFLICT/); assert.equal(snapshot(),state);
    run('goal',g,false); // old callers may omit the precondition
    for (const statement of [command('task',g,true),command('goal',g,'null'),
      command('goal',g,true,{links:'null'}),command('goal',g,true,{user:null}),command('goal',g,true,{event:null})]) {
      fails(statement,/INVALID_COMMAND/);
    }
    fails(command('goal','not-a-uuid',true),/invalid input syntax for type uuid/);
  });
  check('multiple commands in one transaction advance updated_at', () => {
    const g = goal(); const first = randomUUID(); const second = randomUUID();
    const outputs = sql(`BEGIN; ${command('goal',g,true,{event:first})} ${command('goal',g,false,{event:second})} COMMIT;`)
      .split('\n').map(value => JSON.parse(value));
    assert.equal(outputs.length,2);
    assert.equal(sql(`SELECT (result->'goals'->0->>'updated_at')::timestamptz <
      (SELECT (result->'goals'->0->>'updated_at')::timestamptz FROM life_completion_commands WHERE event_uuid=${quote(second)})
      FROM life_completion_commands WHERE event_uuid=${quote(first)}`),'t');
    assert.equal(row('goals',g).status,'blocked');
  });
  check('service-only execution, ledger RLS and ownership constraints', () => {
    const g = goal(); const cmd = command('goal',g,true);
    for (const role of ['anon','authenticated']) fails(cmd.replace('SET ROLE service_role',`SET ROLE ${role}`),/permission denied/);
    const fakeId = randomUUID();
    fails(`SET ROLE service_role; CREATE TEMP TABLE goals(id uuid,user_id uuid); INSERT INTO goals VALUES
      (${quote(fakeId)},${quote(users[0])}); SET search_path=pg_temp; ${command('goal',fakeId,true)}`,/NOT_FOUND/);
    for (const role of ['service_role','authenticated','anon']) {
      fails(`SET ROLE ${role}; DELETE FROM life_completion_commands`,/permission denied/);
    }
    const other = goal('todo',false,users[1]); run('goal',other,true,{user:users[1]});
    for (const user of users) {
      const count = sql(`SELECT count(*) FROM life_completion_commands WHERE user_id=${quote(user)}`);
      assert.equal(sql(`BEGIN; GRANT SELECT ON life_completion_commands TO authenticated; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub=${quote(user)}; SELECT count(*) FROM life_completion_commands; ROLLBACK;`),count);
    }
    for (const role of ['anon','authenticated','service_role']) fails(`SET ROLE ${role}; SELECT * FROM life_completion_commands`,/permission denied/);
    fails(`INSERT INTO life_completion_commands(user_id,event_uuid,source,source_id,request,request_hash,result)
      VALUES (${quote(users[1])},gen_random_uuid(),'goal',${quote(g)},'{}',repeat('a',64),'{}')`,/foreign key/);
    assert.equal(sql(`SELECT prosecdef AND proowner=current_user::regrole AND 'search_path=""'=ANY(proconfig)
      FROM pg_proc WHERE oid='public.life_complete_command(uuid,text,uuid,boolean,uuid,timestamptz,boolean)'::regprocedure`),'t');
    assert.equal(sql(`SELECT relowner=current_user::regrole AND relrowsecurity
      FROM pg_class WHERE oid='public.life_completion_commands'::regclass`),'t');
  });
  check('target fault and ledger fault roll back all rows; failed UUID can be retried', () => {
    const g = goal(); const e = event(); link(g,e);
    const cmd = command('goal',g,true);
    for (const table of ['calendar_events','life_completion_commands']) {
      sql(`CREATE FUNCTION public.life_test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_FAULT'; END $$;
        CREATE TRIGGER life_test_fault BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION public.life_test_fault()`);
      const before = snapshot(); fails(cmd,/SYNTHETIC_FAULT/); assert.equal(snapshot(),before);
      sql(`DROP TRIGGER life_test_fault ON ${table}; DROP FUNCTION public.life_test_fault()`);
    }
    const before = snapshot(); sql(`BEGIN; ${cmd} ROLLBACK;`); assert.equal(snapshot(),before);
    JSON.parse(sql(cmd)); assert.equal(row('goals',g).done,true); assert.equal(row('calendar_events',e).done,true);
  });
  const concurrentGoal = goal(); const concurrentEvent = event(); link(concurrentGoal,concurrentEvent);
  const completions = await Promise.allSettled(Array.from({length:10},(_,i) => parallelSql(
    command(i % 2 ? 'event' : 'goal', i % 2 ? concurrentEvent : concurrentGoal,true))));
  assert.equal(completions.filter(r => r.status === 'fulfilled').length,10,JSON.stringify(completions));
  assert.equal(row('goals',concurrentGoal).previous_work_status,'blocked');
  run('event',concurrentEvent,false); assert.equal(row('goals',concurrentGoal).status,'blocked');
  checks.push('10 concurrent opposite-source completions preserve blocked through reopen');
  const replayCmd = command('goal',concurrentGoal,true);
  const replay = await Promise.all(Array.from({length:10},() => parallelSql(replayCmd)));
  assert.equal(new Set(replay.map(r => r.stdout)).size,1);
  checks.push('10 concurrent same-UUID retries return one receipt');
  const expected = sql(`SELECT updated_at::text FROM goals WHERE id=${quote(concurrentGoal)}`);
  const conflicts = await Promise.allSettled(Array.from({length:10},() => parallelSql(command('goal',concurrentGoal,false,{expected}))));
  assert.equal(conflicts.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(conflicts.filter(r => r.status === 'rejected' && r.reason.stderr.includes('VERSION_CONFLICT')).length,9);
  checks.push('10 concurrent precondition writers: exactly one success and nine conflicts');
  const mismatchEvent = randomUUID();
  const mismatches = await Promise.allSettled(Array.from({length:10},(_,i) => parallelSql(
    command('goal',concurrentGoal,i % 2 === 0,{event:mismatchEvent}))));
  assert.equal(mismatches.filter(r => r.status === 'fulfilled').length,5);
  assert.equal(mismatches.filter(r => r.status === 'rejected' && r.reason.stderr.includes('IDEMPOTENCY_CONFLICT')).length,5);
  assert.equal(sql(`SELECT count(*) FROM life_completion_commands WHERE event_uuid=${quote(mismatchEvent)}`),'1');
  assert.equal(row('goals',concurrentGoal).done,row('calendar_events',concurrentEvent).done);
  checks.push('10 concurrent changed-payload UUID calls: one semantic request wins');
  const mixed = await Promise.allSettled(Array.from({length:10},(_,i) => parallelSql(
    command(i % 2 ? 'event' : 'goal',i % 2 ? concurrentEvent : concurrentGoal,i % 3 === 0))));
  assert.equal(mixed.filter(r => r.status === 'fulfilled').length,10,JSON.stringify(mixed));
  assert.equal(row('goals',concurrentGoal).done,row('calendar_events',concurrentEvent).done);
  run('goal',concurrentGoal,false); assert.equal(row('goals',concurrentGoal).status,'blocked');
  checks.push('10 concurrent complete/reopen calls remain atomic across both source directions');
  check('nonempty rollback guarded, migration replay preserves receipts and provenance', () => {
    const before = snapshot(); fails(v1Rollback,/nonempty/); assert.equal(snapshot(),before);
    if (testV2) {
      // The historical-target ownership/deletion test leaves an event with a
      // completion UUID whose same-user receipt no longer exists. The additive
      // rollback must refuse that unresolved provenance before any v1 rollback.
      // Test each guard directly: the original /nonempty/ assertion still runs.
      assert.equal(sql(`SELECT EXISTS(SELECT 1 FROM calendar_events e
        WHERE e.completion_event_uuid IS NOT NULL AND NOT EXISTS(
          SELECT 1 FROM life_completion_commands c
          WHERE c.user_id=e.user_id AND c.event_uuid=e.completion_event_uuid))`),'t');
      fails(v2Rollback,/refusing v2 rollback: unresolved completion provenance/);
      assert.equal(snapshot(),before);
    }
    sql(migration); assert.equal(snapshot(),before);
  });
  console.log(JSON.stringify({passed:true,server:sql('SELECT version()'),database:'disposable-local',checks}));
} finally {
  if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE);`);
  else console.error('LOCAL_POSTGRES_UNAVAILABLE: no DB assertions ran; runner must execute this harness on 127.0.0.1:55439 with its local test role (PGUSER or OS username).');
}
