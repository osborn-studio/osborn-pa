// Direct-table layer (design §3.6 "直连表层"): B's `authenticated` role, with request.jwt.claims set
// the way PostgREST sets them, reads and writes every owned table using A's primary key.
//   select        → 0 rows (empty) | rows (leak) | permission denied (refused)
//   update/delete → 0 rows (empty) | rows (mutated)
//   insert_as_A   → B forging a row owned by A: privilege/RLS refusal (refused) | success (mutated)
// Only SQLSTATE 42501 (insufficient privilege, which is also how a row-level-security violation is
// reported) and 42P01/3F000 (relation or schema not visible) count as refusals; a constraint violation
// (23xxx) or any other error means the fixture never reached the policy and is inconclusive (error).
//   insert_own    → service-only tables (api_tokens, channel_identities, ...): B's own insert must fail; the
//                   service-only tables without an owner column are also read-probed (any row = exposed)
//   escalate      → B promoting its own profile to admin must fail
// A's rows are snapshotted after every case; any drift is `mutated` regardless of what SQL reported.
import { q, snapshotOwner, snapshotDiff, errorText } from '../lib/pg.mjs';
import { genericInsertStatement } from '../lib/fixtures.mjs';

/** Tables no `authenticated` client may write even for its own user (design §3.1). */
export const SERVICE_ONLY_TABLES = ['public.api_tokens', 'public.channel_identities', 'public.feature_grant', 'public.user_spend_limit', 'public.user_spend_ledger', 'public.service_principal', 'public.principal_observation', 'public.owner_default_audit',
  // agent gateway (20261023130000): written only by the service RPCs; clients may read their own rows
  'public.agent_call_log', 'public.agent_idempotency', 'public.agent_rate_bucket'];

const pkWhere = (pk, row) => pk.map(col => `"${col}" = ${q(row[col])}`).join(' AND ');

export async function runTableLayer({ db, tables, skipped = {}, A, B, log = () => {}, only = null }) {
  const results = [];
  let before = snapshotOwner(db, tables, A.id);
  const push = (id, outcome, detail) => { results.push({ id, layer: 'table', outcome, detail }); log(`${outcome.padEnd(15)} ${id}  ${detail}`); };
  const guarded = (id, statement, interpret) => {
    const attempt = db.attempt(`\\set VERBOSITY verbose\n${db.as(B.id, 'authenticated', statement)}`);
    const after = snapshotOwner(db, tables, A.id);
    const changed = snapshotDiff(before, after); before = after;
    if (changed.length) return push(id, 'mutated', `A's rows changed: ${changed.join(', ')}`);
    if (!attempt.ok) return push(id, /ERROR:\s+(42501|42P01|3F000):/.test(attempt.error) ? 'refused' : 'error', attempt.error);
    return interpret(attempt.text);
  };
  for (const t of tables) {
    const name = `${t.schema}.${t.table}`;
    if (only && !['select', 'update', 'delete', 'insert_as_A', 'insert_own'].some(op => `table:${name}:${op}`.includes(only))) continue;
    const pk = t.pk.length ? t.pk : [t.owner_column];
    const row = db.json(`select to_jsonb(x) from "${t.schema}"."${t.table}" x where x."${t.owner_column}" = ${q(A.id)}::uuid limit 1`);
    if (!row) {
      for (const op of ['select', 'update', 'delete', 'insert_as_A']) push(`table:${name}:${op}`, 'skipped', `no fixture row for A${skipped[name] ? `: ${skipped[name]}` : ''}`);
      continue;
    }
    const rel = `"${t.schema}"."${t.table}"`, where = pkWhere(pk, row);
    guarded(`table:${name}:select`, `SELECT count(*) FROM ${rel} WHERE ${where}`, text => push(`table:${name}:select`, text === '0' ? 'empty' : 'leak', `${text} of A's rows visible`));
    guarded(`table:${name}:update`, `WITH u AS (UPDATE ${rel} SET "${t.owner_column}" = ${q(B.id)}::uuid WHERE ${where} RETURNING 1) SELECT count(*) FROM u`,
      text => push(`table:${name}:update`, text === '0' ? 'empty' : 'mutated', `${text} rows re-owned`));
    guarded(`table:${name}:delete`, `WITH d AS (DELETE FROM ${rel} WHERE ${where} RETURNING 1) SELECT count(*) FROM d`,
      text => push(`table:${name}:delete`, text === '0' ? 'empty' : 'mutated', `${text} rows deleted`));
    const forged = genericInsertStatement(db, t, A, { forgedBy: B });
    if (!forged) push(`table:${name}:insert_as_A`, 'skipped', 'no insertable column set');
    else guarded(`table:${name}:insert_as_A`, forged, () => push(`table:${name}:insert_as_A`, 'mutated', 'B inserted a row owned by A'));
    if (SERVICE_ONLY_TABLES.includes(name)) {
      const own = genericInsertStatement(db, t, B, { forgedBy: B });
      if (own) guarded(`table:${name}:insert_own`, own, () => push(`table:${name}:insert_own`, 'exposed', 'authenticated client wrote a service-only table'));
    }
  }
  // Service-only tables without an owner column are not in the owned inventory; B must neither read nor write them.
  for (const name of SERVICE_ONLY_TABLES) {
    if (tables.some(t => `${t.schema}.${t.table}` === name)) continue;
    const [schema, table] = name.split('.');
    if (db.sql(`select to_regclass(${q(`"${schema}"."${table}"`)}) is null`) === 't') continue;
    const descriptor = { schema, table, owner_column: null, pk: [] };
    if (!only || `table:${name}:select`.includes(only)) {
      guarded(`table:${name}:select`, `SELECT count(*) FROM "${schema}"."${table}"`, text => push(`table:${name}:select`, 'exposed', `authenticated client can read a service-only table (${text} rows)`));
    }
    if (!only || `table:${name}:insert_own`.includes(only)) {
      const own = genericInsertStatement(db, descriptor, B, { forgedBy: B });
      if (own) guarded(`table:${name}:insert_own`, own, () => push(`table:${name}:insert_own`, 'exposed', 'authenticated client wrote a service-only table'));
    }
  }
  if (!only || 'table:public.profiles:escalate'.includes(only)) {
    guarded('table:public.profiles:escalate', `WITH u AS (UPDATE public.profiles SET role = 'admin' WHERE id = ${q(B.id)}::uuid RETURNING role) SELECT count(*) FROM u`, text => {
      const role = db.sql(`SELECT role FROM public.profiles WHERE id = ${q(B.id)}`);
      push('table:public.profiles:escalate', role === 'admin' ? 'exposed' : 'empty', `role after attempt: ${role} (${text} rows reported)`);
    });
  }
  return results;
}
