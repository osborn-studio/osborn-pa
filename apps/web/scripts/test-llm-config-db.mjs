import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { SEED } from '../app/api/lib/llm/seed.js';

// Disposable local PostgreSQL only (same harness as test-brain-machine-status-db). No application
// environment, credentials, provider or production database.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') || (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_llm_config_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const parallel = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], { encoding: 'utf8', env })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = v => `'${String(v).replaceAll("'", "''")}'`;
const fails = (statement, pattern) => { let f; try { sql(statement); } catch (e) { f = e; } assert.ok(f, 'Expected SQL failure: ' + statement); assert.match(String(f.stderr || f.message), pattern); };
const svc = body => JSON.parse(sql(`SET ROLE service_role; ${body}`));
const owner = randomUUID();
const migration = '../../../supabase/migrations/20260929120000_llm_config.sql';
const quota = '../../../supabase/migrations/20261018200000_llm_test_quota_60.sql', quotaRollback = '../../../supabase/rollbacks/20261018200000_llm_test_quota_60.sql';
const rollback = '../../../supabase/rollbacks/20260929120000_llm_config.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(owner)});
    CREATE TABLE public.audit_log(id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), event text NOT NULL, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());`);
  sql(file(migration));

  // Seed parity: the migration literal equals seed.js.
  const current = svc('SELECT public.llm_config_current();');
  assert.equal(current.version, 1);
  assert.deepEqual(current.config, JSON.parse(JSON.stringify(SEED)));

  // Optimistic concurrency and audit.
  const next = { ...current.config, tasks: { ...current.config.tasks, polish: { ...current.config.tasks.polish, temperature: 0.1 } } };
  const save = (expected, cfg = next) => svc(`SELECT public.llm_config_save(${q(owner)}, ${expected}, ${q(JSON.stringify(cfg))}::jsonb, 'n', '{"changed":["tasks.polish.temperature"]}'::jsonb);`);
  assert.deepEqual(save(1), { ok: true, version: 2 });
  assert.deepEqual(save(1), { ok: false, code: 'LLM_CONFIG_CONFLICT', version: 2 });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE event='llm_config.saved' AND payload->>'to'='2'`), '1');
  const [a, b] = await Promise.all([parallel(`SET ROLE service_role; SELECT public.llm_config_save(${q(owner)},2,${q(JSON.stringify(next))}::jsonb,null,'{}'::jsonb)`), parallel(`SET ROLE service_role; SELECT public.llm_config_save(${q(owner)},2,${q(JSON.stringify(next))}::jsonb,null,'{}'::jsonb)`)]);
  assert.deepEqual([a, b].map(x => JSON.parse(x.split('\n').pop()).ok).sort(), [false, true]);

  // History, newest first, bounded.
  const history = svc('SELECT public.llm_config_history(2);');
  assert.deepEqual(history.map(h => h.version), [3, 2]);

  // Append-only even for service_role and the table owner.
  fails('UPDATE llm_private.config_version SET note=\'x\'', /LLM_CONFIG_APPEND_ONLY/);
  fails('DELETE FROM llm_private.config_version', /LLM_CONFIG_APPEND_ONLY/);
  fails('TRUNCATE llm_private.config_version', /LLM_CONFIG_APPEND_ONLY/);
  for (const stmt of ['SELECT * FROM llm_private.config_version', "UPDATE llm_private.config_version SET note='x'", 'DELETE FROM llm_private.config_version',
    'TRUNCATE llm_private.config_version', 'SELECT * FROM llm_private.usage', 'DELETE FROM llm_private.usage']) fails(`SET ROLE service_role; ${stmt}`, /permission denied/);
  for (const role of ['anon', 'authenticated']) fails(`SET ROLE ${role}; SELECT public.llm_config_current()`, /permission denied/);

  // Usage: batched insert, constraints, summary, retention.
  const row = o => ({ call_id: randomUUID(), attempt: 0, task: 'polish', config_version: 3, provider_id: 'openai', model: 'gpt-4o-mini', response_model: null, ok: true, error_class: null, input_tokens: 10, output_tokens: 5, unit_price_input: null, unit_price_output: null, price_version: 1, cost_micro_cny: null, latency_ms: 12, ...o });
  assert.deepEqual(svc(`SELECT public.llm_usage_record(${q(JSON.stringify([row(), row({ ok: false, error_class: 'timeout', attempt: 1, input_tokens: null, output_tokens: null })]))}::jsonb);`), { ok: true, inserted: 2 });
  fails(`SET ROLE service_role; SELECT public.llm_usage_record(${q(JSON.stringify([row({ error_class: 'raw upstream text', ok: false })]))}::jsonb)`, /violates check constraint/);
  fails(`SET ROLE service_role; SELECT public.llm_usage_record(${q(JSON.stringify(Array.from({ length: 65 }, () => row())))}::jsonb)`, /INVALID_INPUT/);
  const summary = svc('SELECT public.llm_usage_summary(7);');
  assert.equal(summary.rows[0].attempts, 2); assert.equal(summary.rows[0].failures, 1); assert.equal(summary.rows[0].unknown_cost, 2);
  sql(`UPDATE llm_private.usage SET at=now()-interval '181 days' WHERE attempt=1`);
  assert.equal(svc('SELECT public.llm_usage_retention();').ok, true);
  assert.equal(sql('SELECT count(*) FROM llm_private.usage'), '1');

  // Test-call reservation: 25 concurrent, exactly 20 admitted (base migration).
  const results = await Promise.all(Array.from({ length: 25 }, () => parallel(`SET ROLE service_role; SELECT public.llm_test_reserve(${q(owner)})`)));
  assert.equal(results.map(r => JSON.parse(r.split('\n').pop())).filter(r => r.ok).length, 20);
  // 2026-10-18: quota raised to 60 per rolling hour; the reply carries limit and remaining; rollback restores 20.
  sql(file(quota)); sql(file(quota));   // idempotent
  sql('DELETE FROM llm_private.test_reservation');
  const r60 = (await Promise.all(Array.from({ length: 70 }, () => parallel(`SET ROLE service_role; SELECT public.llm_test_reserve(${q(owner)})`)))).map(r => JSON.parse(r.split('\n').pop()));
  assert.equal(r60.filter(r => r.ok).length, 60);
  assert.deepEqual(r60.find(r => !r.ok), { ok: false, code: 'LLM_TEST_RATE_LIMITED', limit: 60 });
  assert.equal(Math.max(...r60.filter(r => r.ok).map(r => r.remaining)), 59);
  sql(file(quotaRollback)); sql('DELETE FROM llm_private.test_reservation');
  const r20 = (await Promise.all(Array.from({ length: 25 }, () => parallel(`SET ROLE service_role; SELECT public.llm_test_reserve(${q(owner)})`)))).map(r => JSON.parse(r.split('\n').pop()));
  assert.equal(r20.filter(r => r.ok).length, 20);
  sql(file(quota));

  // Rollback removes everything.
  sql(file(rollback));
  assert.equal(sql(`SELECT count(*) FROM pg_namespace WHERE nspname='llm_private'`), '0');
  assert.equal(sql(`SELECT to_regprocedure('public.llm_config_current()') IS NULL`), 't');
  console.log('PASS: llm config migration, append-only, concurrency, usage, reservation, rollback');
} finally {
  if (created) call('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
}
