import { execFile, execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// LOCAL_ONLY: same disposable-service boundary as test-life-completion-db.mjs.
// No connection arguments, dotenv, app credentials, service files or .psqlrc.
if (process.argv.length > 2 ||
    (process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439')) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439, no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.startsWith('PG') && !/DATABASE_URL|SUPABASE/.test(key)));
Object.assign(env, { PGCONNECT_TIMEOUT: '3', PGCLIENTENCODING: 'UTF8',
  PGPASSFILE: '/nonexistent-r42-v2-passfile',
  PGOPTIONS: '-c statement_timeout=15000 -c lock_timeout=10000 -c timezone=UTC' });
const database = `pa_life_v2_test_${randomUUID().replaceAll('-', '')}`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1',
  '-h', '127.0.0.1', '-p', '55439',
  ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input, variables = []) => execFileSync('psql', [...args(name), ...variables], {
  input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024,
  stdio: ['pipe', 'pipe', 'pipe'],
}).trim();
const sql = input => call(database, input);
const parallelSql = input => promisify(execFile)('psql', [...args(database), '-c', input], {
  env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
});
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const quote = value => value == null ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const users = [randomUUID(), randomUUID()];
const checks = [];
const check = async (name, fn) => {
  await fn(); checks.push(name); console.log(`ok ${checks.length} - ${name}`);
};
const fails = (statement, pattern) => {
  let failure;
  try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure');
  const message = String(failure.stderr || failure.message);
  assert.match(message, pattern);
  return message.match(/ERROR:\s*([^\n]+)/)?.[1];
};
const snapshot = () => sql(`SELECT jsonb_build_object(
  'goals',(SELECT jsonb_agg(to_jsonb(g) ORDER BY id) FROM goals g),
  'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM calendar_events e),
  'links',(SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM goal_event_links l),
  'ledger',(SELECT jsonb_agg(to_jsonb(c) ORDER BY user_id,event_uuid) FROM life_completion_commands c))`);
const noEffect = (statement, pattern) => {
  const before = snapshot(); const error = fails(statement, pattern);
  assert.equal(snapshot(), before, 'rejected command changed rows or ledger');
  return error;
};
const tableFor = source => source === 'goal' ? 'goals' : 'calendar_events';
const row = (source, id) => JSON.parse(sql(`SELECT to_jsonb(t) FROM ${tableFor(source)} t WHERE id=${quote(id)}`));
const token = (source, id) => sql(`SELECT updated_at::text FROM ${tableFor(source)} WHERE id=${quote(id)}`);
const receipt = (uuid, user = users[0]) => JSON.parse(sql(`SELECT to_jsonb(c) FROM life_completion_commands c
  WHERE user_id=${quote(user)} AND event_uuid=${quote(uuid)}`));
const command = (source, id, done, { user = users[0], uuid = randomUUID(), expected = null,
  predecessor = null, links = true, version = 2, role = 'service_role' } = {}) =>
  `SET ROLE ${role}; SELECT public.${version === 1 ? 'life_complete_command' : 'life_complete_command_v2'}(
    ${quote(user)},${quote(source)},${quote(id)},${done},${quote(uuid)},${quote(expected)},
    ${version === 1 ? '' : quote(predecessor) + ','}${links});`;
const run = (...values) => JSON.parse(sql(command(...values)));
const goal = (user = users[0]) => {
  const id = randomUUID();
  sql(`INSERT INTO goals(id,user_id,title,status,column_name,horizon,target_date,due_at,
      archived,archived_at,notes,priority_score)
    VALUES (${quote(id)},${quote(user)},'synthetic goal','blocked','tomorrow','this_week',
      '2026-09-20','2026-09-20 12:00Z',true,'2026-09-01 12:00Z','preserve',17)`);
  return id;
};
const event = (user = users[0]) => {
  const id = randomUUID();
  sql(`INSERT INTO calendar_events(id,user_id,title,date,start_at,end_at,notes,category)
    VALUES (${quote(id)},${quote(user)},'synthetic event','2026-09-20',
      '2026-09-20 12:00Z','2026-09-20 13:00Z','preserve','Work')`);
  return id;
};
const link = (g, e, enabled = true, user = users[0], type = 'scheduled_for') => {
  const id = randomUUID();
  sql(`INSERT INTO goal_event_links(id,user_id,goal_id,event_id,sync_completion,link_type)
    VALUES (${quote(id)},${quote(user)},${quote(g)},${quote(e)},${enabled},${quote(type)})`);
  return id;
};
const root = (source, id, options = {}) => run(source, id, true, { expected: token(source,id), ...options });
const member = (result, source, id) => {
  const found = result[source === 'goal' ? 'goals' : 'events'].find(item => item.id === id);
  assert.ok(found, `${source} source missing in frozen receipt`); return found;
};
const timestampEqual = (left, right) => assert.equal(sql(`SELECT ${quote(left)}::timestamptz = ${quote(right)}::timestamptz`),'t');
const advanced = (left, right) => assert.equal(sql(`SELECT ${quote(right)}::timestamptz > ${quote(left)}::timestamptz`),'t');
const metadata = value => Object.fromEntries(Object.entries(value).filter(([key]) =>
  !['done','done_at','status','updated_at','previous_work_status','reopened_from','completion_event_uuid'].includes(key)));
const shape = (result, source, id, done, uuid, predecessor, expected, links = true) => {
  assert.deepEqual(Object.keys(result).sort(), ['version','event_uuid','source','source_id','done','apply_links',
    'goals','events','predecessor_uuid','resolved_expected_updated_at'].sort());
  assert.equal(result.version,2); assert.equal(result.source,source); assert.equal(result.source_id,id);
  assert.equal(result.done,done); assert.equal(result.event_uuid,uuid); assert.equal(result.apply_links,links);
  assert.equal(result.predecessor_uuid,predecessor); timestampEqual(result.resolved_expected_updated_at,expected);
  member(result,source,id);
  for (const [kind,items] of [['goal',result.goals],['event',result.events]]) {
    assert.deepEqual(items.map(item => item.id), [...new Set(items.map(item => item.id))].sort());
    for (const item of items) {
      assert.deepEqual(Object.keys(item).sort(), (kind === 'goal'
        ? ['id','done','status','done_at','previous_work_status','reopened_from','updated_at','completion_event_uuid']
        : ['id','done','status','updated_at','completion_event_uuid']).sort());
      assert.equal(item.done,done); assert.equal(item.completion_event_uuid,uuid);
      const current = row(kind,item.id);
      assert.deepEqual(item, Object.fromEntries(Object.keys(item).map(key => [key,current[key]])));
    }
  }
};
const v1Signature = 'public.life_complete_command(uuid,text,uuid,boolean,uuid,timestamptz,boolean)';
const v2Signature = 'public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)';
const migration = file('../../../supabase/migrations/20260914070000_life_completion_v2.sql');
const rollback = file('../../../supabase/rollbacks/20260914070000_life_completion_v2.sql');
const v1Migration = file('../../../supabase/migrations/20260914060000_life_completion_commands.sql');
const definitions = () => sql(`SELECT jsonb_agg(jsonb_build_object('oid',p.oid,'definition',pg_get_functiondef(p.oid),
  'acl',p.proacl,'owner',p.proowner) ORDER BY p.oid) FROM pg_proc p WHERE p.oid IN
  (${quote(v1Signature)}::regprocedure,'public.life_completion_updated_at()'::regprocedure,
   'public.set_updated_at_now()'::regprocedure)`);
const ledgerSchema = () => sql(`SELECT jsonb_agg(jsonb_build_object('name',attname,'type',atttypid,
  'notnull',attnotnull,'generated',attgenerated) ORDER BY attnum) FROM pg_attribute
  WHERE attrelid='public.life_completion_commands'::regclass AND attnum>0 AND NOT attisdropped`);
const tables = () => sql(`SELECT jsonb_agg(relname ORDER BY relname) FROM pg_class
  WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')`);
const prerequisiteSchema = () => sql(`SELECT jsonb_build_object(
  'columns',(SELECT jsonb_agg(to_jsonb(a) ORDER BY attrelid,attnum) FROM pg_attribute a
    WHERE attrelid IN ('goals'::regclass,'calendar_events'::regclass,
      'goal_event_links'::regclass,'life_completion_commands'::regclass)),
  'constraints',(SELECT jsonb_agg(to_jsonb(c) ORDER BY oid) FROM pg_constraint c
    WHERE connamespace='public'::regnamespace),
  'triggers',(SELECT jsonb_agg(to_jsonb(t) ORDER BY oid) FROM pg_trigger t
    WHERE tgrelid IN ('goals'::regclass,'calendar_events'::regclass)))`);

// Reserved two-int key; pg_locks.objsubid=2 distinguishes it from bigint user keys.
const protocolKey = '1380012594,2';
const protocolLock = (pid, mode, granted) => `SELECT EXISTS(SELECT 1 FROM pg_locks
  WHERE pid=${pid} AND locktype='advisory' AND classid=1380012594 AND objid=2
    AND objsubid=2 AND mode=${quote(mode)} AND granted=${granted});`;
const waitForProtocolLock = async (observer, pid, mode, granted) => {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await observer.send(protocolLock(pid,mode,granted)) === 't') return;
  }
  assert.fail(`backend ${pid} did not reach ${mode} granted=${granted} protocol barrier`);
};

const clientTimestampWrites = upgraded => {
  for (const source of ['goal','event']) {
    const id = source === 'goal' ? goal() : event(); const table = tableFor(source);
    const before = row(source,id);
    // Both supplied timestamps are ignored. In v1, metadata writes equal now();
    // in v2 they also advance strictly within this single transaction.
    const results = sql(`BEGIN;
      UPDATE ${table} SET updated_at='1900-01-01 00:00:00+00' WHERE id=${quote(id)}
        RETURNING jsonb_build_object('row',to_jsonb(${table}),'server_owned',
          ${upgraded ? 'updated_at>=now() AND updated_at<=clock_timestamp()' : 'updated_at=now()'});
      UPDATE ${table} SET updated_at='9999-01-01 00:00:00+00' WHERE id=${quote(id)}
        RETURNING jsonb_build_object('row',to_jsonb(${table}),'server_owned',
          ${upgraded ? 'updated_at>=now() AND updated_at<=clock_timestamp()' : 'updated_at=now()'});
      COMMIT;`).split('\n').map(value => JSON.parse(value));
    assert.equal(results.length,2);
    for (const result of results) {
      assert.equal(result.server_owned,true,`${source}: client timestamp escaped server ownership`);
      assert.deepEqual(result.row,{ ...before,updated_at:result.row.updated_at });
    }
    if (upgraded) {
      advanced(before.updated_at,results[0].row.updated_at);
      advanced(results[0].row.updated_at,results[1].row.updated_at);
    } else timestampEqual(results[0].row.updated_at,results[1].row.updated_at);
  }
};

// A live psql session supplies explicit barriers; no sleeps or wall-clock races.
// Each send resolves only after psql has executed its preceding SQL statements.
const sessions = new Set();
const session = () => {
  const child = spawn('psql', args(database), { env, stdio: ['pipe','pipe','pipe'] });
  sessions.add(child);
  let output = ''; let errors = ''; let pending; let exited = false;
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { errors += data; });
  child.stdout.on('data', data => {
    output += data;
    if (pending && output.includes(pending.marker + '\n')) {
      const value = output.slice(0,output.indexOf(pending.marker + '\n')).trim();
      output = output.slice(output.indexOf(pending.marker + '\n') + pending.marker.length + 1);
      clearTimeout(pending.timer); const resolve = pending.resolve; pending = undefined; resolve(value);
    }
  });
  const failed = error => {
    exited = true;
    if (pending) { clearTimeout(pending.timer); pending.reject(error); pending = undefined; }
  };
  child.on('error',failed);
  child.stdin.on('error',failed);
  child.on('close', code => { sessions.delete(child); failed(new Error(`psql session closed (${code}): ${errors}`)); });
  return {
    send(input) {
      if (pending || exited) return Promise.reject(new Error('session must be alive with one query at a time'));
      return new Promise((resolve,reject) => {
        const marker = `barrier_${randomUUID().replaceAll('-','')}`;
        const timer = setTimeout(() => { child.kill(); failed(new Error(`psql barrier timeout: ${errors}`)); },20000);
        pending = { marker,resolve,reject,timer };
        child.stdin.write(input + '\n\\echo ' + marker + '\n');
      });
    },
    close() { if (!exited) child.stdin.end('ROLLBACK;\n\\q\n'); },
  };
};

let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8';`);
  created = true;
  await check('LOCAL_ONLY scaffold uses synthetic auth and real 0009/0011/0025/v1 SQL', () => {
    assert.equal(sql('SHOW server_encoding'),'UTF8');
    sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
      INSERT INTO auth.users VALUES (${quote(users[0])}),(${quote(users[1])});
      CREATE TABLE saved_urls(id uuid PRIMARY KEY);`);
    sql(file('migrations/0009-local-first-canonical.sql'));
    // Use 0011's native psql variable, not a rewrite of migration source.
    call(database, file('migrations/0011-multi-tenant.sql'), ['-v',`owner_id=${quote(users[0])}`]);
    sql(file('migrations/0025-life-os-ownership.sql'));
    sql(v1Migration);
  });
  const oldG = goal(); const oldE = event(); link(oldG,oldE);
  const oldOptions = { version:1, uuid:randomUUID(), expected:token('goal',oldG) };
  const oldResult = run('goal',oldG,true,oldOptions);
  const oldReopen = run('event',oldE,false,{ version:1 });
  // Run every corruption BEFORE the first v2 upgrade. The pre-fix migration
  // must fail this first missing-trigger assertion, not accidentally pass later.
  for (const table of ['goals','calendar_events']) {
    const trigger = 'zz_life_completion_updated_at';
    const corruptions = [
      ['missing',`DROP TRIGGER ${trigger} ON ${table};`],
      ['disabled',`ALTER TABLE ${table} DISABLE TRIGGER ${trigger};`],
      ['replica-only',`ALTER TABLE ${table} ENABLE REPLICA TRIGGER ${trigger};`],
      ['misbound',`DROP TRIGGER ${trigger} ON ${table}; CREATE TRIGGER ${trigger}
        BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION set_updated_at_now();`],
      ['after-row',`DROP TRIGGER ${trigger} ON ${table}; CREATE TRIGGER ${trigger}
        AFTER UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION life_completion_updated_at();`],
      ['before-statement',`DROP TRIGGER ${trigger} ON ${table}; CREATE TRIGGER ${trigger}
        BEFORE UPDATE ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION life_completion_updated_at();`],
      ['insert-or-update',`DROP TRIGGER ${trigger} ON ${table}; CREATE TRIGGER ${trigger}
        BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION life_completion_updated_at();`],
      ['internal',`UPDATE pg_catalog.pg_trigger SET tgisinternal=true
        WHERE tgrelid=${quote(table)}::regclass AND tgname=${quote(trigger)};`],
      ['column-limited',`DROP TRIGGER ${trigger} ON ${table}; CREATE TRIGGER ${trigger}
        BEFORE UPDATE OF done ON ${table} FOR EACH ROW EXECUTE FUNCTION life_completion_updated_at();`],
      ['conditional',`DROP TRIGGER ${trigger} ON ${table}; CREATE TRIGGER ${trigger}
        BEFORE UPDATE ON ${table} FOR EACH ROW WHEN (NEW.done IS DISTINCT FROM OLD.done)
        EXECUTE FUNCTION life_completion_updated_at();`],
      ['unexpected-arguments',`DROP TRIGGER ${trigger} ON ${table}; CREATE TRIGGER ${trigger}
        BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION life_completion_updated_at('unexpected');`],
    ];
    for (const [name,corruption] of corruptions) {
      await check(`prerequisite rejects ${table} ${name} completion trigger atomically`, () => {
        const beforeDefinitions = definitions(); const beforeSchema = prerequisiteSchema();
        noEffect(`BEGIN; UPDATE goals SET notes='must roll back' WHERE id=${quote(oldG)};
          ${corruption} ${migration}`,/R42_V2_PREREQUISITE/);
        assert.equal(definitions(),beforeDefinitions); assert.equal(prerequisiteSchema(),beforeSchema);
        assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NULL
          AND to_regprocedure('public.life_complete_command_core(integer,uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)') IS NULL`),'t');
      });
    }
  }
  const corruptPrerequisites = [
    ...['goals','calendar_events','goal_event_links','life_completion_commands'].map(table =>
      [`missing ${table}`,`ALTER TABLE ${table} RENAME TO r42_missing_table;`]),
    ...[v1Signature,'public.life_completion_updated_at()',
      'public.set_updated_at_now()'].flatMap(signature => [
      [`missing ${signature}`,`ALTER FUNCTION ${signature} RENAME TO r42_missing_function;`],
      [`wrong return type ${signature}`,`DROP FUNCTION ${signature} CASCADE;
        CREATE FUNCTION ${signature} RETURNS text LANGUAGE sql AS $$ SELECT 'wrong'::text $$;`],
    ]),
    ...[['goals','previous_work_status'],['goals','reopened_from'],
      ['goals','completion_event_uuid'],['calendar_events','completion_event_uuid'],
      ['goals','updated_at'],['calendar_events','updated_at']].flatMap(([table,column]) => [
      [`missing ${table}.${column}`,`ALTER TABLE ${table} RENAME COLUMN ${column} TO r42_missing_column;`],
      [`mistyped ${table}.${column}`,`ALTER TABLE ${table} ALTER COLUMN ${column} DROP DEFAULT;
        ALTER TABLE ${table} ALTER COLUMN ${column} TYPE ${column === 'previous_work_status' || column === 'reopened_from' ? 'varchar' : 'text'} USING ${column}::text;`],
    ]),
    ...['user_id','event_uuid','request','request_hash','result'].flatMap(column => [
      [`missing ledger.${column}`,`ALTER TABLE life_completion_commands RENAME COLUMN ${column} TO r42_missing_column;`],
      // DROP/ADD avoids FK conversion errors masking the prerequisite assertion;
      // the whole fixture and its dependent constraints must return on rollback.
      [`mistyped ledger.${column}`,`ALTER TABLE life_completion_commands DROP COLUMN ${column} CASCADE;
        ALTER TABLE life_completion_commands ADD COLUMN ${column} ${column === 'request_hash' ? 'varchar' : 'text'};`],
    ]),
    ['missing ledger PK','ALTER TABLE life_completion_commands DROP CONSTRAINT life_completion_commands_pkey;'],
    ['wrong ledger PK',`ALTER TABLE life_completion_commands DROP CONSTRAINT life_completion_commands_pkey;
      ALTER TABLE life_completion_commands ADD PRIMARY KEY (event_uuid);`],
    ['reversed ledger PK',`ALTER TABLE life_completion_commands DROP CONSTRAINT life_completion_commands_pkey;
      ALTER TABLE life_completion_commands ADD PRIMARY KEY (event_uuid,user_id);`],
    ['deferrable ledger PK',`ALTER TABLE life_completion_commands DROP CONSTRAINT life_completion_commands_pkey;
      ALTER TABLE life_completion_commands ADD PRIMARY KEY (user_id,event_uuid) DEFERRABLE;`],
    ['absent v1',`DROP FUNCTION ${v1Signature}; DROP FUNCTION life_completion_updated_at() CASCADE;
      DROP TABLE life_completion_commands; ALTER TABLE goals DROP COLUMN previous_work_status,
        DROP COLUMN reopened_from,DROP COLUMN completion_event_uuid;
      ALTER TABLE calendar_events DROP COLUMN completion_event_uuid;`],
  ];
  for (const [name,corruption] of corruptPrerequisites) {
    await check(`prerequisite rejects ${name} atomically`, () => {
      const beforeDefinitions = definitions(); const beforeSchema = prerequisiteSchema();
      noEffect(`BEGIN; UPDATE goals SET notes='must roll back' WHERE id=${quote(oldG)};
        ${corruption} ${migration}`,/R42_V2_PREREQUISITE/);
      assert.equal(definitions(),beforeDefinitions); assert.equal(prerequisiteSchema(),beforeSchema);
      assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NULL`),'t');
    });
  }
  await check('original v1 goals/events ignore past and future client updated_at and use server now()', () => clientTimestampWrites(false));
  await check('nested higher-isolation migration is rejected before mutations', () => {
    for (const isolation of ['repeatable read','serializable']) {
      const beforeDefinitions = definitions();
      noEffect(`BEGIN ISOLATION LEVEL ${isolation}; SELECT 1; ${migration}`,
        /SET TRANSACTION ISOLATION LEVEL must be called before any query/);
      assert.equal(definitions(),beforeDefinitions);
    }
  });
  const originalDefinitions = definitions(); const originalLedgerSchema = ledgerSchema(); const originalTables = tables();
  const preUpgrade = snapshot(); const oldReceipt = receipt(oldOptions.uuid);
  await check('preexisting v1 request hash and receipts are exact before and after upgrade/replay', () => {
    assert.equal(oldResult.version,1);
    assert.equal(sql(`SELECT request=jsonb_build_object('version',1,'user',${quote(users[0])}::uuid,
      'source','goal','source_id',${quote(oldG)}::uuid,'done',true,'apply_links',true,
      'expected_updated_at',extract(epoch from ${quote(oldOptions.expected)}::timestamptz))
      AND request_hash=encode(sha256(convert_to(request::text,'UTF8')),'hex')
      FROM life_completion_commands WHERE event_uuid=${quote(oldOptions.uuid)}`),'t');
    sql(migration); assert.equal(snapshot(),preUpgrade);
    assert.deepEqual(run('goal',oldG,true,oldOptions),oldResult);
    assert.deepEqual(receipt(oldOptions.uuid),oldReceipt); assert.equal(snapshot(),preUpgrade);
    assert.deepEqual(receipt(oldReopen.event_uuid).result,oldReopen);
    assert.equal(ledgerSchema(),originalLedgerSchema); assert.equal(tables(),originalTables);
    sql(migration); assert.equal(snapshot(),preUpgrade);
  });
  await check('empty-v2-use rollback retains v1 receipts and restores original v1 functions', () => {
    for (const isolation of ['read committed','repeatable read','serializable']) {
      sql(`SET default_transaction_isolation='${isolation}'; ${rollback}`);
      assert.equal(snapshot(),preUpgrade);
      assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NULL`),'t');
      assert.equal(definitions(),originalDefinitions);
      assert.deepEqual(run('goal',oldG,true,oldOptions),oldResult);
      assert.equal(snapshot(),preUpgrade);
      sql(`SET default_transaction_isolation='${isolation}'; ${migration}`);
      assert.equal(snapshot(),preUpgrade);
    }
  });
  await check('nested higher-isolation rollback is rejected before mutations', () => {
    for (const isolation of ['repeatable read','serializable']) {
      const beforeDefinitions = definitions();
      noEffect(`BEGIN ISOLATION LEVEL ${isolation}; SELECT 1; ${rollback}`,
        /SET TRANSACTION ISOLATION LEVEL must be called before any query/);
      assert.equal(definitions(),beforeDefinitions);
    }
  });
  await check('ALWAYS-enabled v1 completion triggers also satisfy the upgrade prerequisite', () => {
    const before = snapshot();
    sql(`BEGIN; ALTER TABLE goals ENABLE ALWAYS TRIGGER zz_life_completion_updated_at;
      ALTER TABLE calendar_events ENABLE ALWAYS TRIGGER zz_life_completion_updated_at; ${migration}`);
    assert.equal(snapshot(),before);
    sql(`ALTER TABLE goals ENABLE TRIGGER zz_life_completion_updated_at;
      ALTER TABLE calendar_events ENABLE TRIGGER zz_life_completion_updated_at;`);
  });
  await check('compiled v2 call queued behind rollback fails 55000 with zero writes; v1 remains usable', async () => {
    for (const source of ['goal','event']) {
      const g = goal(); const e = event(); link(g,e); const id = source === 'goal' ? g : e;
      const uuid = randomUUID(); const expected = token(source,id); const before = snapshot();
      const holder = session(); const caller = session(); let outcome;
      try {
        const pid = Number(await caller.send('SELECT pg_backend_pid();')); assert.ok(pid>0);
        if (source === 'event') await caller.send('BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT count(*) FROM pg_catalog.pg_proc;');
        await holder.send(`BEGIN; SELECT pg_advisory_xact_lock(${protocolKey});`);
        outcome = caller.send(`\\set VERBOSITY verbose\n${command(source,id,true,{uuid,expected})}`)
          .then(value => ({value}),error => ({error}));
        await waitForProtocolLock(holder,pid,'ShareLock',false);
        assert.equal(await holder.send(`SELECT NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=${pid}
          AND ((locktype='advisory' AND objsubid=1) OR (locktype='relation' AND relation IN
            ('goals'::regclass,'calendar_events'::regclass,'goal_event_links'::regclass,'life_completion_commands'::regclass))));`),'t');
        // Execute the actual rollback in the lock-holding transaction. Its COMMIT
        // releases the barrier only after DROP FUNCTION and v1 restoration finish.
        await holder.send(rollback);
        const result = await outcome;
        assert.ok(result.error,'compiled v2 call must reject after structural rollback');
        assert.match(String(result.error),/55000: TEMPORARILY_UNAVAILABLE/);
        assert.equal(snapshot(),before);
        assert.equal(definitions(),originalDefinitions);
        assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NULL`),'t');
        const v1 = run(source,id,true,{version:1,uuid,expected});
        assert.equal(v1.version,1); assert.equal(receipt(uuid).request.version,1);
        sql(migration);
      } finally {
        await holder.send('ROLLBACK;').catch(() => {}); holder.close(); caller.close();
        if (outcome) await outcome;
      }
    }
  });
  await check('rollback refuses retained request or result v2 markers independently', () => {
    const beforeDefinitions = definitions();
    for (const column of ['request','result']) {
      noEffect(`BEGIN; UPDATE life_completion_commands SET ${column}=jsonb_set(${column},'{version}','2')
        WHERE user_id=${quote(users[0])} AND event_uuid=${quote(oldOptions.uuid)};
        ${rollback}`,/refus.*(?:v2|version.?2)/i);
      assert.equal(definitions(),beforeDefinitions);
      assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NOT NULL`),'t');
    }
  });
  await check('rollback refuses orphan completion provenance even without retained v2 receipts', () => {
    const beforeDefinitions = definitions();
    assert.equal(sql("SELECT count(*) FROM life_completion_commands WHERE request->>'version'='2' OR result->>'version'='2'"),'0');
    for (const source of ['goal','event']) {
      const g = goal(); const e = event(); link(g,e);
      const id = source === 'goal' ? g : e;
      // A v1 parent source deletion cascades its receipt, leaving its linked
      // target's UUID without provenance. Conservatively refuse, even for v1.
      noEffect(`BEGIN; ${command(source,id,true,{ version:1 })} RESET ROLE;
        DELETE FROM ${tableFor(source)} WHERE id=${quote(id)};
        ${rollback}`,/refus.*provenance/i);
      // A receipt belonging to another user cannot resolve that provenance.
      const foreignId = source === 'goal' ? goal(users[1]) : event(users[1]);
      noEffect(`BEGIN; UPDATE ${tableFor(source)} SET completion_event_uuid=${quote(oldReopen.event_uuid)}
        WHERE id=${quote(foreignId)}; ${rollback}`,/refus.*provenance/i);
      assert.equal(definitions(),beforeDefinitions);
      assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NOT NULL`),'t');
    }
  });
  await check('v2 scaffold exposes exactly eight required arguments and trusted service-only signature', () => {
    assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname='life_complete_command_v2'`),'1');
    assert.equal(sql(`SELECT pronargs=8 AND pronargdefaults=0 AND prorettype='jsonb'::regtype
      AND prosecdef AND proowner=current_user::regrole
      AND 'search_path=""'=ANY(proconfig) AND 'TimeZone=UTC'=ANY(proconfig)
      AND proargnames=ARRAY['p_user','p_source','p_source_id','p_done','p_event_uuid',
        'p_expected_updated_at','p_predecessor_uuid','p_apply_links']::text[]
      FROM pg_proc WHERE oid=${quote(v2Signature)}::regprocedure`),'t');
    for (const role of ['anon','authenticated']) assert.equal(sql(`SELECT has_function_privilege(
      ${quote(role)},${quote(v2Signature)},'EXECUTE')`),'f');
    assert.equal(sql(`SELECT has_function_privilege('service_role',${quote(v2Signature)},'EXECUTE')`),'t');
    assert.equal(sql(`SELECT NOT EXISTS(SELECT 1 FROM pg_proc p,
      LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid=${quote(v2Signature)}::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE')`),'t');
  });

  await check('active v2 transaction blocks rollback globally, then retained-v2 guard refuses', async () => {
    const g = goal(); const e = event(); link(g,e); const uuid = randomUUID();
    const active = session(); const undo = session(); const observer = session(); let outcome;
    const beforeDefinitions = definitions();
    try {
      const activePid = Number(await active.send('SELECT pg_backend_pid();'));
      const undoPid = Number(await undo.send('SELECT pg_backend_pid();'));
      assert.ok(activePid>0 && undoPid>0);
      const result = JSON.parse(await active.send(`BEGIN;
        ${command('goal',g,true,{uuid,expected:token('goal',g)})}`));
      assert.equal(result.event_uuid,uuid);
      await waitForProtocolLock(observer,activePid,'ShareLock',true);
      await undo.send("SET default_transaction_isolation='repeatable read';");
      outcome = undo.send(rollback).then(value => ({value}),error => ({error}));
      await waitForProtocolLock(observer,undoPid,'ExclusiveLock',false);
      assert.equal(await observer.send(`SELECT NOT EXISTS(SELECT 1 FROM pg_locks
        WHERE pid=${undoPid} AND locktype='relation' AND mode='AccessExclusiveLock');`),'t');
      const committedSnapshot = await active.send(`RESET ROLE; SELECT jsonb_build_object(
        'goals',(SELECT jsonb_agg(to_jsonb(g) ORDER BY id) FROM goals g),
        'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM calendar_events e),
        'links',(SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM goal_event_links l),
        'ledger',(SELECT jsonb_agg(to_jsonb(c) ORDER BY user_id,event_uuid) FROM life_completion_commands c));`);
      await active.send('COMMIT;');
      const rejected = await outcome;
      assert.ok(rejected.error,'rollback must refuse the just-committed v2 receipt');
      assert.match(String(rejected.error),/refusing v2 rollback: retained version 2 receipts/);
      assert.equal(snapshot(),committedSnapshot,'refused rollback changed committed rows or receipts');
      assert.equal(definitions(),beforeDefinitions);
      assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NOT NULL`),'t');
      assert.deepEqual(receipt(uuid).result,result);
      assert.equal(row('goal',g).completion_event_uuid,uuid);
      assert.equal(row('event',e).completion_event_uuid,uuid);
      const beforeReplay = snapshot();
      assert.deepEqual(run('goal',g,true,{uuid,expected:result.resolved_expected_updated_at}),result);
      assert.equal(snapshot(),beforeReplay);
    } finally {
      await active.send('ROLLBACK;').catch(() => {}); active.close(); undo.close(); observer.close();
      if (outcome) await outcome;
    }
  });
  await check('upgraded v2 goals/events ignore past and future client updated_at and advance monotonically', () => clientTimestampWrites(true));

  // The TEST-FIRST parent run reached R42_V2_NOT_IMPLEMENTED at this root.
  // The implementation must now pass every behavioral case; no skip switches.
  await check('v2 timestamp root and goal complete -> reopen -> complete causal chain', () => {
    const g = goal(); const before = row('goal',g); const expected = token('goal',g); const uuid = randomUUID();
    const first = run('goal',g,true,{ uuid,expected });
    shape(first,'goal',g,true,uuid,null,expected);
    const second = run('goal',g,false,{ predecessor:uuid });
    shape(second,'goal',g,false,second.event_uuid,uuid,member(first,'goal',g).updated_at);
    assert.equal(row('goal',g).status,'blocked'); assert.equal(row('goal',g).done_at,null);
    const third = run('goal',g,true,{ predecessor:second.event_uuid });
    shape(third,'goal',g,true,third.event_uuid,second.event_uuid,member(second,'goal',g).updated_at);
    advanced(member(first,'goal',g).updated_at,member(second,'goal',g).updated_at);
    advanced(member(second,'goal',g).updated_at,member(third,'goal',g).updated_at);
    assert.equal(row('goal',g).previous_work_status,'blocked');
    assert.deepEqual(metadata(row('goal',g)),metadata(before));
  });
  await check('v1/v2 UUID reuse conflicts in both directions, including stale preconditions', () => {
    noEffect(command('goal',oldG,true,{ ...oldOptions,version:2 }),/IDEMPOTENCY_CONFLICT/);
    const g = goal(); const expected = token('goal',g); const result = root('goal',g);
    noEffect(command('goal',g,true,{ version:1,uuid:result.event_uuid,expected }),/IDEMPOTENCY_CONFLICT/);
    // An owned v1 receipt can anchor v2; v1 stays optional-precondition compatible.
    const successor = run('goal',oldG,true,{ predecessor:oldReopen.event_uuid });
    shape(successor,'goal',oldG,true,successor.event_uuid,oldReopen.event_uuid,
      member(oldReopen,'goal',oldG).updated_at);
    const v1New = run('goal',g,false,{ version:1 });
    assert.equal(v1New.version,1); assert.equal(receipt(v1New.event_uuid).request.version,1);
  });
  await check('both cross-source directions use the correct frozen array and direct one-hop links', () => {
    for (const source of ['goal','event']) {
      const g = goal(); const e = event(); const offG = goal(); const offE = event();
      const beyondG = goal(); const beyondE = event();
      link(g,e); link(g,e,true,users[0],'evidence'); link(g,offE,false); link(offG,e,false);
      link(beyondG,e); link(g,beyondE);
      const id = source === 'goal' ? g : e; const otherSource = source === 'goal' ? 'event' : 'goal';
      const otherId = source === 'goal' ? e : g;
      const all = [['goal',g],['event',e],['goal',offG],['event',offE],['goal',beyondG],['event',beyondE]];
      const originals = all.map(([kind,key]) => metadata(row(kind,key)));
      const linksBefore = sql('SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM goal_event_links l');
      const first = root(source,id);
      assert.deepEqual(first.goals.map(x => x.id), (source === 'goal' ? [g] : [g,beyondG]).sort());
      assert.deepEqual(first.events.map(x => x.id), (source === 'event' ? [e] : [e,beyondE]).sort());
      assert.equal(row(source === 'goal' ? 'goal' : 'event',source === 'goal' ? beyondG : beyondE).done,false);
      const next = run(otherSource,otherId,false,{ predecessor:first.event_uuid });
      shape(next,otherSource,otherId,false,next.event_uuid,first.event_uuid,member(first,otherSource,otherId).updated_at);
      assert.equal(row('goal',offG).done,false); assert.equal(row('event',offE).done,false);
      all.forEach(([kind,key],i) => assert.deepEqual(metadata(row(kind,key)),originals[i]));
      assert.equal(sql('SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM goal_event_links l'),linksBefore);
      const independent = run(source,id,true,{ predecessor:next.event_uuid,links:false });
      assert.equal(independent.goals.length,source === 'goal' ? 1 : 0);
      assert.equal(independent.events.length,source === 'event' ? 1 : 0);
      assert.equal(row(otherSource,otherId).done,false);
    }
  });
  await check('out-of-order predecessor has no effects; same immutable command succeeds after parent commits', () => {
    const g = goal(); const parent = randomUUID(); const child = randomUUID(); const grandchild = randomUUID();
    const parentCmd = command('goal',g,true,{ uuid:parent,expected:token('goal',g) });
    const childCmd = command('goal',g,false,{ uuid:child,predecessor:parent });
    const grandchildCmd = command('goal',g,true,{ uuid:grandchild,predecessor:child });
    noEffect(grandchildCmd,/PREDECESSOR_UNKNOWN/); noEffect(childCmd,/PREDECESSOR_UNKNOWN/);
    JSON.parse(sql(parentCmd)); JSON.parse(sql(childCmd)); JSON.parse(sql(grandchildCmd));
    assert.equal(row('goal',g).completion_event_uuid,grandchild);
  });
  await check('metadata update with retained completion UUID invalidates predecessor and preserves written fields', () => {
    for (const source of ['goal','event']) {
      const id = source === 'goal' ? goal() : event(); const first = root(source,id); const before = row(source,id);
      sql(`UPDATE ${tableFor(source)} SET title='edited title',notes='edited notes' WHERE id=${quote(id)}`);
      const after = row(source,id);
      assert.equal(after.completion_event_uuid,first.event_uuid);
      advanced(before.updated_at,after.updated_at);
      assert.deepEqual(after,{ ...before,title:'edited title',notes:'edited notes',updated_at:after.updated_at });
      noEffect(command(source,id,false,{ predecessor:first.event_uuid }),/VERSION_CONFLICT/);
      noEffect(command(source,id,false,{ expected:before.updated_at }),/VERSION_CONFLICT/);
    }
  });
  await check('another completion invalidates predecessor even when done state is unchanged', () => {
    for (const version of [1,2]) {
      const g = goal(); const first = root('goal',g);
      const later = run('goal',g,true,{ version,expected:token('goal',g) });
      assert.notEqual(later.event_uuid,first.event_uuid);
      noEffect(command('goal',g,false,{ predecessor:first.event_uuid }),/VERSION_CONFLICT/);
    }
    // Isolate the UUID half of the AND check without changing the frozen timestamp.
    // Fixture-only transaction: disable the two real timestamp triggers, restore
    // them before invoking the RPC, and roll the entire forged fixture back.
    const g = goal(); const first = root('goal',g); const expected = token('goal',g);
    const before = snapshot();
    fails(`BEGIN; ALTER TABLE goals DISABLE TRIGGER set_updated_at;
      ALTER TABLE goals DISABLE TRIGGER zz_life_completion_updated_at;
      UPDATE goals SET completion_event_uuid=${quote(randomUUID())} WHERE id=${quote(g)};
      ALTER TABLE goals ENABLE TRIGGER set_updated_at;
      ALTER TABLE goals ENABLE TRIGGER zz_life_completion_updated_at;
      DO $$ BEGIN IF (SELECT updated_at FROM goals WHERE id=${quote(g)})<>${quote(expected)}::timestamptz
        THEN RAISE EXCEPTION 'FIXTURE_TIMESTAMP_CHANGED'; END IF; END $$;
      ${command('goal',g,false,{ predecessor:first.event_uuid })} COMMIT;`,/VERSION_CONFLICT/);
    assert.equal(snapshot(),before);
  });
  await check('foreign and absent predecessors return identical generic errors', () => {
    const g = goal(); const foreign = goal(users[1]); const first = root('goal',foreign,{ user:users[1] });
    const missingError = noEffect(command('goal',g,true,{ predecessor:randomUUID() }),/PREDECESSOR_UNKNOWN/);
    const foreignError = noEffect(command('goal',g,true,{ predecessor:first.event_uuid }),/PREDECESSOR_UNKNOWN/);
    assert.equal(foreignError,missingError); assert.equal(foreignError,'PREDECESSOR_UNKNOWN');
  });
  await check('own predecessor omitting disabled/non-direct/independent source reports mismatch', () => {
    for (const source of ['goal','event']) {
      const g = goal(); const e = event(); const offG = goal(); const offE = event();
      const beyondG = goal(); const beyondE = event();
      link(g,e); link(g,offE,false); link(offG,e,false); link(beyondG,e); link(g,beyondE);
      const first = root(source,source === 'goal' ? g : e);
      for (const [kind,id] of source === 'goal' ? [['event',offE],['goal',beyondG]] : [['goal',offG],['event',beyondE]]) {
        noEffect(command(kind,id,false,{ predecessor:first.event_uuid }),/PREDECESSOR_MISMATCH/);
      }
      const independent = root(source,source === 'goal' ? g : e,{ links:false });
      noEffect(command(source === 'goal' ? 'event' : 'goal',source === 'goal' ? e : g,false,
        { predecessor:independent.event_uuid }),/PREDECESSOR_MISMATCH/);
    }
    // Equal UUIDs across tables must not satisfy membership in the wrong array.
    const g = goal();
    sql(`INSERT INTO calendar_events(id,user_id,title) VALUES (${quote(g)},${quote(users[0])},'same UUID event')`);
    const first = root('goal',g,{ links:false });
    noEffect(command('event',g,false,{ predecessor:first.event_uuid }),/PREDECESSOR_MISMATCH/);
  });
  await check('self, both, neither and invalid typed command preconditions reject without effects', () => {
    const g = goal(); const uuid = randomUUID(); const expected = token('goal',g);
    for (const options of [{},{ expected,predecessor:randomUUID() },{ uuid,predecessor:uuid },
      { expected:'infinity' },{ expected:'-infinity' },{ expected,user:null },
      { expected,uuid:null },{ expected,links:'null' }]) {
      noEffect(command('goal',g,true,options),/INVALID_COMMAND/);
    }
    noEffect(command('task',g,true,{ expected }),/INVALID_COMMAND/);
    noEffect(command('goal',null,true,{ expected }),/INVALID_COMMAND/);
    noEffect(command('goal',g,'null',{ expected }),/INVALID_COMMAND/);
    noEffect(command('goal',g,true,{ expected:'not-a-timestamp' }),/invalid input syntax/);
  });
  await check('immutable v2 fingerprints and frozen retries precede timestamp/predecessor resolution', () => {
    const g = goal(); const e = event(); link(g,e);
    const expected = token('goal',g); const rootUuid = randomUUID();
    const first = run('goal',g,true,{ expected,uuid:rootUuid });
    const options = { uuid:randomUUID(),predecessor:rootUuid };
    const second = run('event',e,false,options);
    run('goal',g,true,{ predecessor:second.event_uuid });
    run('event',e,false,{ expected:token('event',e) });
    const before = snapshot();
    assert.deepEqual(run('goal',g,true,{ expected,uuid:rootUuid }),first);
    assert.deepEqual(run('event',e,false,options),second);
    assert.equal(snapshot(),before);
    const request = receipt(options.uuid).request;
    assert.deepEqual(request,{ version:2,user:users[0],source:'event',source_id:e,done:false,
      apply_links:true,expected_updated_at:null,predecessor_uuid:rootUuid });
    assert.equal(receipt(rootUuid).request.predecessor_uuid,null);
    assert.equal(sql(`SELECT request->'expected_updated_at'=to_jsonb(extract(epoch from ${quote(expected)}::timestamptz))
      FROM life_completion_commands WHERE event_uuid=${quote(rootUuid)}`),'t');
    for (const uuid of [rootUuid,options.uuid]) assert.equal(sql(`SELECT request_hash=
      encode(sha256(convert_to(request::text,'UTF8')),'hex') FROM life_completion_commands WHERE event_uuid=${quote(uuid)}`),'t');
    for (const patch of [{ predecessor:randomUUID() },{ predecessor:null,expected:second.resolved_expected_updated_at },
      { links:false },{ done:true },{ source:'goal',id:g }]) {
      noEffect(command(patch.source || 'event',patch.id || e,patch.done ?? false,{ ...options,...patch }),/IDEMPOTENCY_CONFLICT/);
    }
    const equivalent = sql(`SELECT ${quote(expected)}::timestamptz AT TIME ZONE 'UTC'`) + '+00:00';
    assert.deepEqual(run('goal',g,true,{ expected:equivalent,uuid:rootUuid }),first);
    noEffect(command('goal',g,true,{ uuid:rootUuid,expected:sql(`SELECT ${quote(expected)}::timestamptz + interval '1 microsecond'`) }),/IDEMPOTENCY_CONFLICT/);
  });
  await check('deleted predecessor source: surviving successor replays, new successor reports unknown', () => {
    for (const source of ['goal','event']) {
      const g = goal(); const e = event(); link(g,e);
      const id = source === 'goal' ? g : e; const nextSource = source === 'goal' ? 'event' : 'goal';
      const nextId = source === 'goal' ? e : g;
      const parent = root(source,id);
      const options = { uuid:randomUUID(),predecessor:parent.event_uuid,links:false };
      const successor = run(nextSource,nextId,false,options);
      sql(`DELETE FROM ${tableFor(source)} WHERE id=${quote(id)}`);
      assert.equal(sql(`SELECT count(*) FROM life_completion_commands WHERE event_uuid=${quote(parent.event_uuid)}`),'0');
      assert.equal(sql(`SELECT count(*) FROM life_completion_commands WHERE event_uuid=${quote(successor.event_uuid)}`),'1');
      const before = snapshot();
      assert.deepEqual(run(nextSource,nextId,false,options),successor); assert.equal(snapshot(),before);
      noEffect(command(nextSource,nextId,false,{ predecessor:parent.event_uuid,links:false }),/PREDECESSOR_UNKNOWN/);
      noEffect(command(source,id,true,{ predecessor:successor.event_uuid }),/NOT_FOUND/);
    }
  });
  await check('v2 replay retains the inherited v1 source and historical target ownership rules', () => {
    for (const source of ['goal','event']) {
      for (const change of ['transfer','delete']) {
        const g = goal(); const e = event(); link(g,e);
        const id = source === 'goal' ? g : e; const targetSource = source === 'goal' ? 'event' : 'goal';
        const targetId = source === 'goal' ? e : g;
        const options = { uuid:randomUUID(),expected:token(source,id) };
        const result = run(source,id,true,options);
        noEffect(command(source,id,true,{ ...options,user:users[1] }),/NOT_FOUND/);
        noEffect(`UPDATE ${tableFor(source)} SET user_id=${quote(users[1])} WHERE id=${quote(id)}`,/foreign key/);
        // Replay uses old receipt targets even after the link has gone.
        sql(`DELETE FROM goal_event_links WHERE goal_id=${quote(g)}`);
        sql(change === 'transfer'
          ? `UPDATE ${tableFor(targetSource)} SET user_id=${quote(users[1])} WHERE id=${quote(targetId)}`
          : `DELETE FROM ${tableFor(targetSource)} WHERE id=${quote(targetId)}`);
        noEffect(command(source,id,true,options),/LINK_OWNERSHIP_CONFLICT/);
        assert.deepEqual(receipt(result.event_uuid).result,result);
        sql(`DELETE FROM ${tableFor(source)} WHERE id=${quote(id)}`);
        noEffect(command(source,id,true,options),/NOT_FOUND/);
      }
    }
  });
  await check('direct link ownership rules include disabled incident links; independent completion bypasses them', () => {
    const g = goal(); const e = event(users[1]);
    // Reproduce historical corrupt links allowed by NOT VALID, without changing
    // SQL source. Everything, including constraint removal, is rolled back.
    for (const enabled of [true,false]) {
      const before = snapshot();
      fails(`BEGIN; ALTER TABLE goal_event_links DROP CONSTRAINT life_completion_link_event_owner_fk;
        INSERT INTO goal_event_links(user_id,goal_id,event_id,sync_completion)
          VALUES (${quote(users[0])},${quote(g)},${quote(e)},${enabled});
        ${command('goal',g,true,{ expected:token('goal',g) })} COMMIT;`,/LINK_OWNERSHIP_CONFLICT/);
      assert.equal(snapshot(),before);
    }
    const before = snapshot();
    const independent = JSON.parse(sql(`BEGIN; ALTER TABLE goal_event_links DROP CONSTRAINT life_completion_link_event_owner_fk;
      INSERT INTO goal_event_links(user_id,goal_id,event_id,sync_completion)
        VALUES (${quote(users[0])},${quote(g)},${quote(e)},false);
      ${command('goal',g,true,{ expected:token('goal',g),links:false })} ROLLBACK;`));
    assert.equal(independent.events.length,0); assert.equal(snapshot(),before);
  });
  await check('metadata tokens advance for two writes in one transaction; all other fields survive', () => {
    for (const source of ['goal','event']) {
      for (const completed of [false,true]) {
        const id = source === 'goal' ? goal() : event(); if (completed) root(source,id);
        const before = row(source,id);
        const values = sql(`BEGIN;
          UPDATE ${tableFor(source)} SET notes='metadata first' WHERE id=${quote(id)} RETURNING to_jsonb(${tableFor(source)});
          UPDATE ${tableFor(source)} SET title='metadata second' WHERE id=${quote(id)} RETURNING to_jsonb(${tableFor(source)});
          COMMIT;`).split('\n').map(value => JSON.parse(value));
        assert.equal(values.length,2);
        advanced(before.updated_at,values[0].updated_at); advanced(values[0].updated_at,values[1].updated_at);
        assert.deepEqual(values[0],{ ...before,notes:'metadata first',updated_at:values[0].updated_at });
        assert.deepEqual(values[1],{ ...values[0],title:'metadata second',updated_at:values[1].updated_at });
        assert.deepEqual(row(source,id),values[1]);
      }
    }
  });
  await check('older-started metadata transaction cannot roll updated_at back after a completion', async () => {
    for (const source of ['goal','event']) {
      const id = source === 'goal' ? goal() : event(); const older = session();
      try {
        await older.send('BEGIN; SELECT now()::text;');
        const parent = root(source,id); const before = row(source,id);
        const updated = JSON.parse(await older.send(`UPDATE ${tableFor(source)} SET notes='older transaction edit'
          WHERE id=${quote(id)} RETURNING to_jsonb(${tableFor(source)}); COMMIT;`));
        advanced(before.updated_at,updated.updated_at);
        assert.deepEqual(updated,{ ...before,notes:'older transaction edit',updated_at:updated.updated_at });
        noEffect(command(source,id,false,{ predecessor:parent.event_uuid }),/VERSION_CONFLICT/);
      } finally { older.close(); }
    }
  });
  await check('same-user commands take v1 advisory lock and wait for committed predecessor', async () => {
    const g = goal(); const parentId = randomUUID(); const holder = session();
    const successorId = randomUUID(); let pending;
    try {
      await holder.send(`BEGIN; ${command('goal',g,true,{ version:1,uuid:parentId,expected:token('goal',g) })}`);
      // Start the child while the parent receipt is uncommitted. Poll PostgreSQL
      // lock state, not timing, to prove it waits on the shared per-user key.
      const tag = `r42_wait_${randomUUID().replaceAll('-','')}`;
      pending = parallelSql(`SET application_name=${quote(tag)};
        ${command('goal',g,false,{ uuid:successorId,predecessor:parentId })}`);
      // Attach a handler immediately so an early SQL error cannot be unhandled.
      const outcome = pending.then(value => ({value}),error => ({error}));
      const deadline = Date.now() + 10000;
      let waiting = false;
      while (Date.now() < deadline) {
        const observation = await parallelSql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity a JOIN pg_locks l
          ON l.pid=a.pid WHERE a.application_name=${quote(tag)} AND l.locktype='advisory' AND NOT l.granted)`);
        if (observation.stdout.trim() === 't') { waiting = true; break; }
      }
      assert.ok(waiting,'successor must wait on the shared v1 per-user advisory lock');
      await holder.send('COMMIT;');
      const result = await outcome;
      if (result.error) throw result.error;
      assert.equal(JSON.parse(result.value.stdout).event_uuid,successorId);
      assert.equal(row('goal',g).done,false);
    } finally {
      await holder.send('ROLLBACK;').catch(() => {}); holder.close();
      if (pending) await pending.catch(() => {});
    }
  });
  await check('two users run adjoining causal chains concurrently with identical command UUIDs', async () => {
    const ids = users.map(user => { const g = goal(user); const e = event(user); link(g,e,true,user); return {g,e}; });
    const commandIds = [randomUUID(),randomUUID(),randomUUID()];
    const results = await Promise.allSettled(users.map(async (user,i) => {
      const {g,e} = ids[i]; const replies = [];
      replies.push(JSON.parse((await parallelSql(command('goal',g,true,
        { user,uuid:commandIds[0],expected:token('goal',g) }))).stdout));
      replies.push(JSON.parse((await parallelSql(command('event',e,false,
        { user,uuid:commandIds[1],predecessor:commandIds[0] }))).stdout));
      replies.push(JSON.parse((await parallelSql(command('goal',g,true,
        { user,uuid:commandIds[2],predecessor:commandIds[1] }))).stdout));
      return replies;
    }));
    for (const result of results) assert.equal(result.status,'fulfilled',String(result.reason?.stderr || result.reason));
    for (const uuid of commandIds) assert.equal(sql(`SELECT count(*) FROM life_completion_commands WHERE event_uuid=${quote(uuid)}`),'2');
    for (const [i,{g,e}] of ids.entries()) {
      assert.equal(row('goal',g).completion_event_uuid,commandIds[2]);
      assert.equal(row('event',e).completion_event_uuid,commandIds[2]);
      assert.equal(receipt(commandIds[1],users[i]).request.predecessor_uuid,commandIds[0]);
    }
  });
  await check('10 concurrent duplicate successors return one frozen receipt and one atomic write', async () => {
    const g = goal(); const e = event(); link(g,e); const parent = root('goal',g);
    const uuid = randomUUID(); const cmd = command('event',e,false,{ uuid,predecessor:parent.event_uuid });
    const beforeCount = Number(sql('SELECT count(*) FROM life_completion_commands'));
    const results = await Promise.allSettled(Array.from({length:10},() => parallelSql(cmd)));
    for (const result of results) assert.equal(result.status,'fulfilled',String(result.reason?.stderr || result.reason));
    const values = results.map(result => JSON.parse(result.value.stdout));
    values.forEach(value => assert.deepEqual(value,values[0]));
    assert.equal(Number(sql('SELECT count(*) FROM life_completion_commands')),beforeCount+1);
    assert.equal(sql(`SELECT count(*) FROM life_completion_commands WHERE event_uuid=${quote(uuid)}`),'1');
    assert.equal(row('goal',g).status,'blocked'); assert.equal(row('event',e).done,false);
    assert.equal(row('goal',g).completion_event_uuid,uuid); assert.equal(row('event',e).completion_event_uuid,uuid);
    const before = snapshot(); assert.deepEqual(JSON.parse(sql(cmd)),values[0]); assert.equal(snapshot(),before);
  });
  await check('same-source and adjoining-source competing successors serialize to one winner', async () => {
    for (const adjoining of [false,true]) {
      const g = goal(); const e = event(); link(g,e); const parent = root('goal',g);
      const beforeCount = Number(sql('SELECT count(*) FROM life_completion_commands'));
      const commands = Array.from({length:10},(_,i) => {
        const source = adjoining && i % 2 ? 'event' : 'goal';
        return command(source,source === 'goal' ? g : e,false,{ predecessor:parent.event_uuid });
      });
      const results = await Promise.allSettled(commands.map(parallelSql));
      assert.equal(results.filter(result => result.status === 'fulfilled').length,1);
      assert.equal(results.filter(result => result.status === 'rejected' &&
        result.reason.stderr.includes('VERSION_CONFLICT')).length,9);
      const winner = JSON.parse(results.find(result => result.status === 'fulfilled').value.stdout);
      assert.equal(Number(sql('SELECT count(*) FROM life_completion_commands')),beforeCount+1);
      assert.equal(row('goal',g).completion_event_uuid,winner.event_uuid);
      assert.equal(row('event',e).completion_event_uuid,winner.event_uuid);
      const next = run('goal',g,true,{ predecessor:winner.event_uuid });
      assert.equal(row('event',e).completion_event_uuid,next.event_uuid);
    }
  });
  await check('source, linked target and ledger faults roll back transaction; same command retries', () => {
    for (const source of ['goal','event']) {
      const g = goal(); const e = event(); link(g,e);
      const id = source === 'goal' ? g : e; const parent = root(source,id);
      const cmd = command(source,id,false,{ predecessor:parent.event_uuid });
      for (const table of [tableFor(source),tableFor(source === 'goal' ? 'event' : 'goal'),'life_completion_commands']) {
        sql(`CREATE FUNCTION public.r42_test_fault() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'R42_SYNTHETIC_FAULT'; END $$;
          CREATE TRIGGER r42_test_fault BEFORE INSERT OR UPDATE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION public.r42_test_fault()`);
        try { noEffect(cmd,/R42_SYNTHETIC_FAULT/); }
        finally { sql(`DROP TRIGGER r42_test_fault ON ${table}; DROP FUNCTION public.r42_test_fault()`); }
      }
      const before = snapshot(); sql(`BEGIN; ${cmd} ROLLBACK;`); assert.equal(snapshot(),before);
      JSON.parse(sql(cmd)); assert.equal(row('goal',g).done,false); assert.equal(row('event',e).done,false);
    }
  });
  await check('final internal core is discoverable by exact name/signature and denies all API direct calls', () => {
    // Require the selected protocol-first core, including invoker security and
    // config. Never grant permissions to make an API direct call pass.
    const cores = JSON.parse(sql(`SELECT coalesce(jsonb_agg(jsonb_build_object('oid',p.oid,
      'signature',p.oid::regprocedure::text,'types',(SELECT jsonb_agg(format_type(t,NULL) ORDER BY n)
        FROM unnest(p.proargtypes) WITH ORDINALITY AS a(t,n)),
      'trusted',p.proowner=current_user::regrole,'definer',p.prosecdef,'config',p.proconfig,
      'defaults',p.pronargdefaults,'returns_jsonb',p.prorettype='jsonb'::regtype)),'[]')
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname='life_complete_command_core'`));
    assert.equal(cores.length,1); const core = cores[0];
    const v2Types = ['uuid','text','uuid','boolean','uuid','timestamp with time zone','uuid','boolean'];
    const protocolFirst = JSON.stringify(core.types) === JSON.stringify(['integer',...v2Types]);
    assert.ok(protocolFirst,core.signature);
    assert.equal(core.trusted,true); assert.equal(core.defaults,0); assert.equal(core.returns_jsonb,true);
    assert.equal(core.definer,false);
    assert.ok(core.config.includes('search_path=""')); assert.ok(core.config.includes('TimeZone=UTC'));
    console.log(`core signature verified: ${core.signature}`);
    const g = goal();
    const values = [quote(users[0]),"'goal'",quote(g),'true',quote(randomUUID()),quote(token('goal',g)),'null','true'];
    values.unshift('2');
    // Trusted direct calls still validate in the core; wrappers cannot be the
    // sole validation boundary. Each vector is the full nine-argument signature.
    for (const patch of [{0:'null'},{0:'3'},{0:'1',7:quote(randomUUID())},
      {1:'null'},{2:"'task'"},{3:'null'},{4:'null'},{5:'null'},{8:'null'},
      {6:"'infinity'"},{6:'null'},{7:quote(randomUUID())},{6:'null',7:values[5]}]) {
      const invalid = [...values];
      for (const [index,value] of Object.entries(patch)) invalid[index] = value;
      noEffect(`SELECT public.life_complete_command_core(${invalid.join(',')})`,/INVALID_COMMAND/);
    }
    for (const role of ['anon','authenticated','service_role']) {
      assert.equal(sql(`SELECT has_function_privilege(${quote(role)},${core.oid},'EXECUTE')`),'f');
      noEffect(`SET ROLE ${role}; SELECT public.life_complete_command_core(${values.join(',')})`,/permission denied/);
      for (const operation of ['SELECT * FROM','DELETE FROM']) noEffect(`SET ROLE ${role}; ${operation} life_completion_commands`,/permission denied/);
    }
    assert.equal(sql(`SELECT NOT EXISTS(SELECT 1 FROM pg_proc p,
      LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid=${core.oid} AND a.grantee=0 AND a.privilege_type='EXECUTE')`),'t');
    for (const role of ['anon','authenticated']) noEffect(command('goal',g,true,{ expected:token('goal',g),role }),/permission denied/);
    assert.equal(sql(`SELECT relowner=current_user::regrole AND relrowsecurity FROM pg_class
      WHERE oid='public.life_completion_commands'::regclass`),'t');
    for (const user of users) {
      const ownCount = sql(`SELECT count(*) FROM life_completion_commands WHERE user_id=${quote(user)}`);
      assert.equal(sql(`BEGIN; GRANT SELECT ON life_completion_commands TO authenticated;
        SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub=${quote(user)};
        SELECT count(*) FROM life_completion_commands; ROLLBACK;`),ownCount);
    }
  });
  await check('migration reapply changes no rows/receipts/schema; used-v2 rollback refuses without erasing evidence', () => {
    const before = snapshot(); sql(migration); assert.equal(snapshot(),before);
    assert.equal(ledgerSchema(),originalLedgerSchema); assert.equal(tables(),originalTables);
    assert.ok(Number(sql("SELECT count(*) FROM life_completion_commands WHERE request->>'version'='2'"))>0);
    noEffect(rollback,/refus.*(?:v2|version.?2|nonempty)/i);
    assert.equal(sql(`SELECT to_regprocedure(${quote(v2Signature)}) IS NOT NULL`),'t');
    assert.deepEqual(receipt(oldOptions.uuid),oldReceipt);
    assert.deepEqual(run('goal',oldG,true,oldOptions),oldResult);
    assert.equal(snapshot(),before);
  });
  console.log(JSON.stringify({passed:true,server:sql('SELECT version()'),database:'disposable-local',checks}));
} finally {
  for (const child of sessions) child.kill();
  if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE);`);
  else console.error('LOCAL_POSTGRES_UNAVAILABLE: no DB assertions ran; parent must execute on 127.0.0.1:55439 using PGUSER or the OS username. A denied connection is NOT behavioral red evidence.');
}
