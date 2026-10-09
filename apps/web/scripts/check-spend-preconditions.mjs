#!/usr/bin/env node
// Read-only deploy precondition check for per-user spend admission (P0-d, design §3.5).
//   PGHOST=... PGPORT=... PGDATABASE=... PGUSER=... node apps/web/scripts/check-spend-preconditions.mjs
// Uses libpq's connection environment (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD/PGPASSFILE,
// PGSSLMODE) through psql; nothing about the connection is printed. Exits 0 when every enabled model
// a task uses has prices and every granted user has llm_text and embedding limit rows; otherwise
// prints the problems (model ids, task names, user counts only) and exits 1. Exit 2 means the check
// itself could not run (missing tables, psql failure). Run it BEFORE applying migration
// 20261011110000 and deploying: the runtime fails closed per call when these are missing.
import { execFileSync } from 'node:child_process';
import { evaluateSpendPreconditions } from '../app/api/lib/llm/spend-preconditions.js';

// SQL goes through stdin: with -c psql would return only the last statement's result (the COMMIT).
const psql = sql => execFileSync('psql', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();

// Only the shapes the decision needs leave the database. feature_grant may not exist yet (it is
// resolved at parse time, so its presence is probed first); without it there are no granted users.
const grantsQuery = hasGrants => (hasGrants
  ? `(SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('user_id', user_id)), '[]') FROM public.feature_grant)`
  : `'[]'::jsonb`);
const query = hasGrants => `SELECT jsonb_build_object(
  'config', (SELECT config FROM llm_private.config_version ORDER BY id DESC LIMIT 1),
  'grants', ${grantsQuery(hasGrants)},
  'limits', (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'meter', meter)), '[]') FROM public.user_spend_limit))`;
const readOnly = sql => psql(`BEGIN READ ONLY; SET LOCAL statement_timeout = '15s'; ${sql}; COMMIT;`);

let input;
try {
  const hasGrants = readOnly(`SELECT to_regclass('public.feature_grant') IS NOT NULL`).split('\n')[0] === 't';
  input = JSON.parse(readOnly(query(hasGrants)).split('\n').find(line => line.startsWith('{')));
} catch (error) {
  const text = String(error?.stderr || error?.message || '');
  // Never echo the connection string or server details: name the missing object or a generic failure.
  const missing = text.match(/relation "([a-z_.]+)" does not exist/)?.[1];
  console.error(missing ? `PRECONDITION_CHECK_UNAVAILABLE: ${missing} missing (apply 20260929120000_llm_config and 20261010110000_user_spend first)` : 'PRECONDITION_CHECK_UNAVAILABLE: could not query the database');
  process.exit(2);
}
if (!input?.config) { console.error('PRECONDITION_CHECK_UNAVAILABLE: no LLM configuration version'); process.exit(2); }
const result = evaluateSpendPreconditions(input);
for (const p of result.problems) {
  console.error(p.message);
  if (p.code === 'LLM_MODEL_PRICES_REQUIRED') for (const m of p.detail.models) console.error(`  ${m.model_id}: used by ${m.tasks.join(', ')}`);
  if (p.code === 'SPEND_LIMIT_ROWS_REQUIRED') console.error(`  ${p.detail.missing_users} of ${p.detail.granted_users} granted user(s) lack limits (llm_text: ${p.detail.missing_by_meter.llm_text}, embedding: ${p.detail.missing_by_meter.embedding})`);
}
console.log(result.ok
  ? `OK: ${result.summary.task_models_checked} task model(s) priced, ${result.summary.granted_users} granted user(s) have llm_text and embedding limits`
  : `FAILED: ${result.problems.length} precondition(s) not met; set prices in /settings/llm and limits with admin_set_spend_limit, then re-run`);
process.exit(result.ok ? 0 : 1);
