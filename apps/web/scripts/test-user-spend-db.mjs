import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-knowledge-reading-outcome-db). No
// application environment, credentials, provider or production database.
// Proves per-user spend accounting (second-user design §3.5, I8): upper-bound reservations per
// provider attempt, settlement with overrun, release, idempotent replay of one attempt, UTC day
// windows, the owner's bootstrapped limits, serialization of concurrent first reservations on the
// user_spend_limit row, service-only RPCs, admin-only limit changes, and a clean rollback.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_user_spend_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
// A separate psql process per call so two transactions really overlap (stdin keeps them in one session).
const sessionSql = input => new Promise((resolve, reject) => {
  const child = spawn('psql', args(database), { env });
  let out = '', err = '';
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(err || out)));
  child.stdin.end(input);
});
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern = /permission denied/) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const user = randomUUID(), other = randomUUID(), admin = randomUUID();
const migration = '../../../supabase/migrations/20261010110000_user_spend.sql';
const rollback = '../../../supabase/rollbacks/20261010110000_user_spend.sql';
const CNY = 1_000_000;
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(OWNER)}),(${q(user)}),(${q(other)}),(${q(admin)});
    CREATE TABLE public.profiles(id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')), updated_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO public.profiles(id, role) VALUES(${q(OWNER)},'admin'),(${q(user)},'user'),(${q(other)},'user'),(${q(admin)},'admin');
    CREATE TABLE public.audit_log(id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      event text NOT NULL, payload jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());`);
  // Preconditions are checked before anything is created.
  fails(`BEGIN; DROP TABLE public.audit_log; ${file(migration).replace(/^BEGIN;/m, '')}`, /USER_SPEND_SCHEMA_REQUIRED/);
  sql(file(migration)); sql(file(migration));

  const rpc = (name, params, role = 'service_role') =>
    `SET ROLE ${role}; SELECT public.${name}(${params.map(p => p === null ? 'NULL' : typeof p === 'number' ? String(p) : q(p)).join(',')});`;
  const reserve = (who, meter, bound, request = randomUUID(), attempt = 1) =>
    JSON.parse(sql(rpc('spend_reserve', [who, meter, bound, request, attempt])));
  const settle = (id, actual) => JSON.parse(sql(rpc('spend_settle', [id, actual])));
  const release = id => JSON.parse(sql(rpc('spend_release', [id])));
  const status = (who, meter) => JSON.parse(sql(rpc('spend_status', [who, meter])));
  const ledger = (where = 'true') => JSON.parse(sql(`SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.created_at), '[]') FROM public.user_spend_ledger l WHERE ${where}`));
  const today = sql(`SELECT (now() AT TIME ZONE 'UTC')::date`);

  // Owner bootstrap: exactly the three seeded rows, idempotent across the double apply.
  const seeded = JSON.parse(sql(`SELECT jsonb_object_agg(meter, jsonb_build_object('window', "window", 'limit', limit_micro_cny)) FROM public.user_spend_limit WHERE user_id=${q(OWNER)}`));
  assert.deepEqual(seeded, {
    llm_text: { window: 'day', limit: 50 * CNY },
    embedding: { window: 'day', limit: 10 * CNY },
    brain_analysis: { window: 'total', limit: 300 * CNY },
  });
  assert.equal(sql(`SELECT count(*) FROM public.user_spend_limit`), '3');
  // An admin change to the owner's limit survives a re-apply (ON CONFLICT DO NOTHING).
  sql(`UPDATE public.user_spend_limit SET limit_micro_cny = 7 * ${CNY} WHERE user_id=${q(OWNER)} AND meter='embedding'`);
  sql(file(migration));
  assert.equal(sql(`SELECT limit_micro_cny FROM public.user_spend_limit WHERE user_id=${q(OWNER)} AND meter='embedding'`), String(7 * CNY));

  // Service-only: anon/authenticated cannot execute, nobody reads the tables directly.
  for (const role of ['anon', 'authenticated']) {
    fails(rpc('spend_reserve', [user, 'llm_text', 1, randomUUID(), 1], role));
    fails(rpc('spend_settle', [randomUUID(), 1], role));
    fails(rpc('spend_release', [randomUUID()], role));
    fails(rpc('spend_status', [user, 'llm_text'], role));
    fails(`SET ROLE ${role}; SELECT count(*) FROM public.user_spend_limit`);
    fails(`SET ROLE ${role}; SELECT count(*) FROM public.user_spend_ledger`);
  }
  fails(`SET ROLE service_role; SELECT count(*) FROM public.user_spend_limit`);
  fails(`SET ROLE service_role; SELECT count(*) FROM public.user_spend_ledger`);
  fails(`SET ROLE service_role; INSERT INTO public.user_spend_limit VALUES(${q(user)},'llm_text','day',1,now())`);

  // No limit row means refusal, not infinity (for reserve and status alike).
  assert.deepEqual(reserve(user, 'llm_text', 1), { ok: false, code: 'SPEND_LIMIT_MISSING' });
  assert.deepEqual(status(user, 'llm_text'), { ok: false, code: 'SPEND_LIMIT_MISSING' });
  assert.equal(sql(`SELECT count(*) FROM public.user_spend_ledger`), '0');

  // Invalid input is raised, never silently accepted.
  fails(rpc('spend_reserve', [user, 'gpu', 1, randomUUID(), 1]), /INVALID_INPUT/);
  fails(rpc('spend_reserve', [user, 'llm_text', -1, randomUUID(), 1]), /INVALID_INPUT/);
  fails(rpc('spend_reserve', [user, 'llm_text', 1, randomUUID(), 0]), /INVALID_INPUT/);
  fails(rpc('spend_reserve', [null, 'llm_text', 1, randomUUID(), 1]), /INVALID_INPUT/);
  fails(rpc('spend_reserve', [user, 'llm_text', 1, null, 1]), /INVALID_INPUT/);
  fails(rpc('spend_settle', [randomUUID(), -1]), /INVALID_INPUT/);
  fails(rpc('spend_settle', [null, 1]), /INVALID_INPUT/);
  fails(rpc('spend_status', [user, 'gpu']), /INVALID_INPUT/);

  // Admin limit changes: signed-in admin, service acting for an admin; everyone else refused.
  const adminSql = (who, meter, window, limit, actor = null, role = 'service_role', jwt = null) =>
    `${jwt ? `SET request.jwt.claim.sub = ${q(jwt)};` : ''} ${rpc('admin_set_spend_limit', [who, meter, window, limit, actor], role)}`;
  fails(adminSql(user, 'llm_text', 'day', 2 * CNY, null, 'authenticated', user), /ACCESS_ADMIN_REQUIRED/);
  fails(adminSql(user, 'llm_text', 'day', 2 * CNY, null, 'service_role'), /ACCESS_AUTH_REQUIRED/);
  fails(adminSql(user, 'llm_text', 'day', 2 * CNY, user, 'service_role'), /ACCESS_ADMIN_REQUIRED/);
  fails(adminSql(user, 'llm_text', 'day', 2 * CNY, admin, 'authenticated', user), /ACCESS_FORBIDDEN/);
  fails(adminSql(user, 'llm_text', 'day', 2 * CNY, null, 'anon'), /permission denied/);
  fails(adminSql(user, 'llm_text', 'day', 0, admin), /INVALID_INPUT/);
  fails(adminSql(user, 'llm_text', 'week', 2 * CNY, admin), /INVALID_INPUT/);
  fails(adminSql(user, 'gpu', 'day', 2 * CNY, admin), /INVALID_INPUT/);
  assert.deepEqual(JSON.parse(sql(adminSql(randomUUID(), 'llm_text', 'day', 2 * CNY, admin))), { ok: false, code: 'SPEND_USER_NOT_FOUND' });
  let r = JSON.parse(sql(adminSql(user, 'llm_text', 'day', 2 * CNY, null, 'authenticated', admin)));
  assert.deepEqual(r, { ok: true, user_id: user, meter: 'llm_text', window: 'day', limit_micro_cny: 2 * CNY, previous_limit_micro_cny: null });
  r = JSON.parse(sql(adminSql(user, 'llm_text', 'day', 10 * CNY, admin)));
  assert.deepEqual(r, { ok: true, user_id: user, meter: 'llm_text', window: 'day', limit_micro_cny: 10 * CNY, previous_limit_micro_cny: 2 * CNY });
  sql(adminSql(user, 'embedding', 'day', 1 * CNY, admin));
  sql(adminSql(user, 'brain_analysis', 'total', 50 * CNY, admin));
  sql(adminSql(other, 'llm_text', 'day', 3 * CNY, admin));
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE event='spend.limit_set' AND user_id=${q(admin)}`), '5');
  assert.deepEqual(JSON.parse(sql(`SELECT payload FROM public.audit_log WHERE event='spend.limit_set' ORDER BY id LIMIT 1`)),
    { user_id: user, meter: 'llm_text', window: 'day', limit_micro_cny: 2 * CNY, previous_limit_micro_cny: null });

  // Fresh status.
  assert.deepEqual(status(user, 'llm_text'), { ok: true, meter: 'llm_text', window: 'day', window_start: today, limit: 10 * CNY, used: 0, reserved: 0, remaining: 10 * CNY });

  // Reserve → settle at the same amount: remaining falls by the bound, then stays at actual.
  const req1 = randomUUID();
  r = reserve(user, 'llm_text', 4 * CNY, req1, 1);
  assert.equal(r.ok, true); assert.equal(r.remaining, 6 * CNY); assert.equal(r.replayed, false);
  const res1 = r.reservation_id;
  assert.deepEqual(status(user, 'llm_text'), { ok: true, meter: 'llm_text', window: 'day', window_start: today, limit: 10 * CNY, used: 0, reserved: 4 * CNY, remaining: 6 * CNY });
  // Same attempt replays: same reservation id, no second ledger row, no double accounting.
  r = reserve(user, 'llm_text', 4 * CNY, req1, 1);
  assert.deepEqual(r, { ok: true, reservation_id: res1, remaining: 6 * CNY, state: 'reserved', replayed: true });
  r = reserve(user, 'llm_text', 9 * CNY, req1, 1); // a different bound for the same attempt still replays
  assert.equal(r.reservation_id, res1); assert.equal(r.remaining, 6 * CNY);
  assert.equal(ledger().length, 1);
  // The same attempt key for another user or meter is a conflict, not a replay.
  assert.deepEqual(reserve(other, 'llm_text', 1, req1, 1), { ok: false, code: 'SPEND_REQUEST_CONFLICT' });
  assert.deepEqual(reserve(user, 'embedding', 1, req1, 1), { ok: false, code: 'SPEND_REQUEST_CONFLICT' });
  // Attempt 2 of the same request is a separate reservation (each provider attempt reserves).
  r = reserve(user, 'llm_text', 3 * CNY, req1, 2);
  assert.equal(r.ok, true); assert.equal(r.remaining, 3 * CNY);
  const res2 = r.reservation_id; assert.notEqual(res2, res1);
  // Over the limit: SPEND_LIMIT with the remaining amount, nothing inserted.
  assert.deepEqual(reserve(user, 'llm_text', 3 * CNY + 1), { ok: false, code: 'SPEND_LIMIT', remaining: 3 * CNY });
  assert.equal(ledger().length, 2);
  // Exactly the remainder fits; zero-cost reservations are allowed.
  const res3 = reserve(user, 'llm_text', 3 * CNY).reservation_id;
  assert.equal(reserve(user, 'llm_text', 0).ok, true);
  assert.deepEqual(reserve(user, 'llm_text', 1), { ok: false, code: 'SPEND_LIMIT', remaining: 0 });

  // Settle attempt 1 below the bound: the difference is given back.
  r = settle(res1, 3 * CNY);
  assert.deepEqual(r, { ok: true, reservation_id: res1, state: 'settled', reserved_micro_cny: 4 * CNY, settled_micro_cny: 3 * CNY, replayed: false });
  assert.deepEqual(status(user, 'llm_text'), { ok: true, meter: 'llm_text', window: 'day', window_start: today, limit: 10 * CNY, used: 3 * CNY, reserved: 6 * CNY, remaining: 1 * CNY });
  // Idempotent on the same actual; a different actual is a conflict and changes nothing.
  assert.deepEqual(settle(res1, 3 * CNY), { ok: true, reservation_id: res1, state: 'settled', reserved_micro_cny: 4 * CNY, settled_micro_cny: 3 * CNY, replayed: true });
  assert.deepEqual(settle(res1, 2 * CNY), { ok: false, code: 'SPEND_SETTLE_CONFLICT', state: 'settled', settled_micro_cny: 3 * CNY });
  assert.equal(sql(`SELECT settled_micro_cny FROM public.user_spend_ledger WHERE reservation_id=${q(res1)}`), String(3 * CNY));
  // Release after settle is refused; release attempt 2 then settle it is refused too.
  assert.deepEqual(release(res1), { ok: false, code: 'SPEND_RELEASE_CONFLICT', state: 'settled' });
  assert.deepEqual(release(res2), { ok: true, reservation_id: res2, state: 'released', replayed: false });
  assert.deepEqual(release(res2), { ok: true, reservation_id: res2, state: 'released', replayed: true });
  assert.deepEqual(settle(res2, 1), { ok: false, code: 'SPEND_SETTLE_CONFLICT', state: 'released', settled_micro_cny: null });
  assert.deepEqual(status(user, 'llm_text'), { ok: true, meter: 'llm_text', window: 'day', window_start: today, limit: 10 * CNY, used: 3 * CNY, reserved: 3 * CNY, remaining: 4 * CNY });
  // Replaying a released attempt returns the released reservation (no new money is reserved).
  assert.deepEqual(reserve(user, 'llm_text', 3 * CNY, req1, 2), { ok: true, reservation_id: res2, remaining: 4 * CNY, state: 'released', replayed: true });
  // Overrun: actual above the bound is booked at actual, counted against the limit, flagged.
  r = settle(res3, 3 * CNY + 500_000);
  assert.deepEqual(r, { ok: true, reservation_id: res3, state: 'overrun', reserved_micro_cny: 3 * CNY, settled_micro_cny: 3 * CNY + 500_000, replayed: false });
  assert.deepEqual(status(user, 'llm_text'), { ok: true, meter: 'llm_text', window: 'day', window_start: today, limit: 10 * CNY, used: 6 * CNY + 500_000, reserved: 0, remaining: 3 * CNY + 500_000 });
  assert.deepEqual(settle(res3, 3 * CNY + 500_000).replayed, true);
  assert.deepEqual(settle(res3, 3 * CNY), { ok: false, code: 'SPEND_SETTLE_CONFLICT', state: 'overrun', settled_micro_cny: 3 * CNY + 500_000 });
  // Unknown reservations.
  assert.deepEqual(settle(randomUUID(), 1), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(release(randomUUID()), { ok: false, code: 'NOT_FOUND' });
  // Ledger rows carry the attempt key and the window they were reserved in.
  const rows = ledger(`l.user_id=${q(user)} AND l.meter='llm_text'`);
  assert.equal(rows.length, 4);
  assert.ok(rows.every(x => x.window_start === today && x.user_id === user));
  assert.deepEqual(rows.filter(x => x.request_id === req1).map(x => [x.attempt_no, x.state]), [[1, 'settled'], [2, 'released']]);
  assert.ok(rows.filter(x => x.state !== 'reserved').every(x => x.settled_at !== null));

  // Day window: yesterday's rows (settled or still reserved) do not count today.
  sql(`INSERT INTO public.user_spend_ledger(reservation_id,user_id,meter,request_id,attempt_no,reserved_micro_cny,settled_micro_cny,state,window_start,created_at,settled_at)
       VALUES (${q(randomUUID())},${q(user)},'llm_text',${q(randomUUID())},1,${3 * CNY},${3 * CNY},'settled',${q(today)}::date - 1, now() - interval '1 day', now() - interval '1 day'),
              (${q(randomUUID())},${q(user)},'llm_text',${q(randomUUID())},1,${2 * CNY},NULL,'reserved',${q(today)}::date - 1, now() - interval '1 day', NULL)`);
  assert.deepEqual(status(user, 'llm_text').remaining, 3 * CNY + 500_000);
  assert.equal(reserve(user, 'llm_text', 3 * CNY + 500_000).ok, true);
  assert.deepEqual(reserve(user, 'llm_text', 1), { ok: false, code: 'SPEND_LIMIT', remaining: 0 });
  // Other users and other meters are independent.
  assert.deepEqual(status(other, 'llm_text').remaining, 3 * CNY);
  assert.deepEqual(status(user, 'embedding').remaining, 1 * CNY);
  assert.deepEqual(status(OWNER, 'llm_text').remaining, 50 * CNY);

  // Total window: a fixed sentinel date; settled amounts accumulate forever.
  r = reserve(user, 'brain_analysis', 20 * CNY); settle(r.reservation_id, 20 * CNY);
  assert.deepEqual(status(user, 'brain_analysis'), { ok: true, meter: 'brain_analysis', window: 'total', window_start: '1970-01-01', limit: 50 * CNY, used: 20 * CNY, reserved: 0, remaining: 30 * CNY });
  assert.deepEqual(reserve(user, 'brain_analysis', 30 * CNY + 1), { ok: false, code: 'SPEND_LIMIT', remaining: 30 * CNY });
  assert.equal(sql(`SELECT window_start FROM public.user_spend_ledger WHERE reservation_id=${q(r.reservation_id)}`), '1970-01-01');
  // Lowering a limit below current use is allowed: status shows remaining 0, reserve refuses.
  sql(adminSql(user, 'brain_analysis', 'total', 10 * CNY, admin));
  assert.deepEqual(status(user, 'brain_analysis').remaining, 0);
  assert.deepEqual(reserve(user, 'brain_analysis', 0), { ok: false, code: 'SPEND_LIMIT', remaining: 0 });

  // Concurrency: two first reservations, each under the limit, together over it. The lock is on
  // the user_spend_limit row, so the second waits for the first to commit and then sees it.
  sql(adminSql(other, 'embedding', 'day', 5 * CNY, admin));
  const race = bound => sessionSql(`BEGIN; SET LOCAL ROLE service_role;
    SELECT public.spend_reserve(${q(other)},'embedding',${bound},${q(randomUUID())},1);
    SELECT pg_sleep(0.6); COMMIT;`).then(out => JSON.parse(out.split('\n')[0]));
  const [a, b] = await Promise.all([race(3 * CNY), race(3 * CNY)]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal([a, b].find(x => !x.ok).code, 'SPEND_LIMIT');
  assert.equal(ledger(`l.user_id=${q(other)} AND l.meter='embedding'`).length, 1);
  assert.deepEqual(status(other, 'embedding').reserved, 3 * CNY);

  // Deleting the user cascades both tables.
  sql(`DELETE FROM auth.users WHERE id=${q(other)}`);
  assert.equal(sql(`SELECT count(*) FROM public.user_spend_ledger WHERE user_id=${q(other)}`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.user_spend_limit WHERE user_id=${q(other)}`), '0');

  // Rollback removes everything and nothing else.
  sql(file(rollback)); sql(file(rollback));
  fails(rpc('spend_status', [user, 'llm_text']), /does not exist/);
  fails(rpc('admin_set_spend_limit', [user, 'llm_text', 'day', 1, admin]), /does not exist/);
  assert.equal(sql(`SELECT count(*) FROM pg_proc WHERE proname LIKE 'spend_%' OR proname = 'admin_set_spend_limit'`), '0');
  assert.equal(sql(`SELECT count(*) FROM pg_tables WHERE tablename LIKE 'user_spend_%'`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE event='spend.limit_set'`), '7');
  console.log('PASS: user_spend reserves upper bounds per attempt, settles with overrun, releases, replays one attempt idempotently, windows by UTC day, serializes concurrent reservations, bootstraps the owner, and is service-only and admin-gated.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
