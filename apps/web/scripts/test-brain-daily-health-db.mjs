// Real-PostgreSQL contract for public.brain_daily_health (daily reading-loop stall alert).
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain (the
// trust-boundary harness); synthetic users only, no application credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createDatabase, q } from './trust-boundary/lib/pg.mjs';

const repoRoot = new URL('../../../', import.meta.url).pathname;
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = file('../../../supabase/migrations/20261017120000_brain_daily_health.sql');
const rollback = file('../../../supabase/rollbacks/20261017120000_brain_daily_health.sql');
const db = await createDatabase(repoRoot);
const fails = (statement, pattern = /permission denied/) => {
  const r = db.attempt(statement);
  assert.equal(r.ok, false, `expected failure: ${statement.slice(0, 80)}`); assert.match(r.error, pattern);
};
const call = (who, role = 'service_role') => `SET ROLE ${role}; SELECT public.brain_daily_health(${q(who)}::uuid);`;
const health = who => JSON.parse(db.sql(call(who)));
const user = randomUUID(), other = randomUUID();
const run = (who, { day, updatedAgo, status = 'ready', epoch = 1 }) => db.sql(
  `INSERT INTO brain_reading_private.daily_run(user_id,epoch,runtime_generation,day,plan_id,attempt,status,started_at,updated_at)
   VALUES (${q(who)},${epoch},1,${q(day)},${q(randomUUID())},${q(randomUUID())},${q(status)},now()-${q(updatedAgo)}::interval,now()-${q(updatedAgo)}::interval)`);
try {
  db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(user)},'daily-a@synthetic.test'),(${q(other)},'daily-b@synthetic.test')`);

  // Privileges: service only; the inner implementation is unreachable by every API role.
  for (const role of ['anon', 'authenticated']) fails(call(user, role));
  fails(`SET ROLE service_role; SELECT public.brain_daily_health(NULL)`, /INVALID_INPUT/);
  assert.equal(db.sql(`SELECT account_erase_private.wrapped_pair_ok(to_regprocedure('public.brain_daily_health(uuid)'))`), 't', 'deletion-hold wrapper pair is valid');
  assert.equal(db.sql(`SELECT has_function_privilege('service_role', to_regprocedure('account_erase_inner.brain_daily_health(uuid)'), 'EXECUTE')`), 'f', 'inner has no API grant');
  assert.equal(db.sql(`SELECT obj_description(to_regprocedure('public.brain_daily_health(uuid)'),'pg_proc') LIKE 'P6-a deletion hold wrapper%'`), 't');

  // No runs yet: nulls and zero, never an error (a freshly granted user has no baseline).
  let h = health(user);
  assert.deepEqual([h.last_run_day, h.last_run_at, h.last_status, h.runs_7d, h.policy_enabled, h.clearing], [null, null, null, 0, false, false]);
  // Pause and clearing mirror what /api/brain-reading-daily skips on; both are read without the ledger.
  // P3-e: the policy row is per user (a user without one reads as paused); each user follows only its own.
  assert.equal(health(user).policy_enabled, false, 'no policy row: not enabled');
  db.sql(`SELECT brain_reading_private.tenant_init(${q(user)}::uuid), brain_reading_private.tenant_init(${q(other)}::uuid)`);
  db.sql(`UPDATE brain_reading_private.policy SET enabled=true WHERE user_id=${q(user)}`);
  assert.equal(health(user).policy_enabled, true);
  assert.equal(health(other).policy_enabled, false, "another user's policy row is not this user's");
  db.sql(`INSERT INTO brain_reading_private.account(user_id,epoch,write_revision,runtime_generation,clearing,state) VALUES (${q(user)},1,0,1,gen_random_uuid(),'{}'::jsonb)`);
  assert.equal(health(user).clearing, true); assert.equal(health(other).clearing, false);
  db.sql(`UPDATE brain_reading_private.account SET clearing=NULL WHERE user_id=${q(user)}`);
  assert.equal(health(user).clearing, false);
  assert.ok(Date.parse(h.checked_at) > 0);

  // Latest row wins across epochs, whatever its status; the other user's newer run is invisible.
  run(user, { day: '2026-10-04', updatedAgo: '10 days' });
  run(user, { day: '2026-10-14', updatedAgo: '2 days', epoch: 2 });
  run(other, { day: '2026-10-16', updatedAgo: '1 hour' });
  h = health(user);
  assert.equal(h.last_run_day, '2026-10-14'); assert.equal(h.last_status, 'ready'); assert.equal(h.runs_7d, 1);
  assert.ok(Date.now() - Date.parse(h.last_run_at) > 47 * 3600e3 && Date.now() - Date.parse(h.last_run_at) < 49 * 3600e3);
  run(user, { day: '2026-10-16', updatedAgo: '1 minute', status: 'failed', epoch: 2 });
  h = health(user);
  assert.equal(h.last_run_day, '2026-10-16'); assert.equal(h.last_status, 'failed'); assert.equal(h.runs_7d, 2);
  assert.equal(health(other).last_run_day, '2026-10-16');

  // Output is shape-only: no plan ids, no attempt ids, no user ids.
  const text = JSON.stringify(h);
  assert.equal(Object.keys(h).sort().join(','), 'checked_at,clearing,last_run_at,last_run_day,last_status,policy_enabled,runs_7d');
  assert.ok(!text.includes(user) && !text.includes(other));

  // Re-applying the migration is a no-op (wrap() validates and skips an existing pair); rollback removes both halves.
  const before = db.sql(`SELECT count(*) FROM account_erase_private.wrapped`);
  db.sql(migration);
  assert.equal(db.sql(`SELECT count(*) FROM account_erase_private.wrapped`), before, 'idempotent re-apply');
  assert.equal(health(user).last_run_day, '2026-10-16');
  db.sql(rollback);
  assert.equal(db.sql(`SELECT to_regprocedure('public.brain_daily_health(uuid)') IS NULL AND to_regprocedure('account_erase_inner.brain_daily_health(uuid)') IS NULL`), 't');
  assert.equal(db.sql(`SELECT count(*) FROM account_erase_private.wrapped w WHERE w.public_fn::text LIKE '%brain_daily_health%'`), '0');
  db.sql(migration);
  assert.equal(health(user).last_status, 'failed', 'migration applies again after rollback');
  console.log('PASS: brain_daily_health privileges, deletion-hold wrapper, latest-run semantics, 7-day count, shape, idempotent apply and rollback');
} finally {
  db.drop();
}
