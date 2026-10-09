// Disposable local PostgreSQL for the trust-boundary gate. Same guard and psql pattern as the other
// *-db.mjs harnesses: 127.0.0.1:55439 only, the real migration chain, no application credentials.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { realMigrationSteps, recordVersion, PSQL_VARIABLES } from '../../bridge/local-schema.mjs';

export const PG_HOST = '127.0.0.1';
export const PG_PORT = '55439';

export function assertLocalPg() {
  if ((process.env.PGHOST && process.env.PGHOST !== PG_HOST) || (process.env.PGPORT && process.env.PGPORT !== PG_PORT)) {
    throw new Error(`LOCAL_ONLY: requires ${PG_HOST}:${PG_PORT}`);
  }
}

export const q = value => `'${String(value).replaceAll("'", "''")}'`;
export const qj = value => `${q(JSON.stringify(value))}::jsonb`;

export function pgUser() { return process.env.PGUSER || userInfo().username; }

/** psql runner bound to one database; every call is one short-lived session. */
export function psqlRunner(database) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
  env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8'; env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
  const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', PG_HOST, '-p', PG_PORT,
    ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name, ...PSQL_VARIABLES];
  const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  return { call, sql: input => call(database, input) };
}

/** Error text of a failed psql call: the ERROR line (with SQLSTATE under \set VERBOSITY verbose) and up to two context lines. */
export function errorText(error) {
  const lines = String(error?.stderr || error?.message || error).split('\n').map(l => l.trimEnd()).filter(l => l && !/^\s*\^\s*$/.test(l));
  const first = lines.findIndex(l => /^(ERROR|FATAL|psql):/.test(l));
  const kept = first >= 0 ? [lines[first], ...lines.slice(first + 1).filter(l => !/^LINE \d+:/.test(l)).slice(0, 2)] : lines.slice(-3);
  return kept.join(' | ').slice(0, 400);
}

/**
 * Create `pa_trust_boundary_<id>` from the real chain. Returns helpers and `drop()`.
 * `as(user, role, statement)` runs statement the way PostgREST would for that principal.
 */
export async function createDatabase(repoRoot) {
  assertLocalPg();
  const database = `pa_trust_boundary_${randomUUID().replaceAll('-', '')}`;
  const { call, sql } = psqlRunner(database);
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`);
  try {
    for (const step of await realMigrationSteps(repoRoot)) {
      sql(step.sql.replaceAll('alter database postgres set', `alter database ${database} set`));
      if (step.version) sql(recordVersion(step.version));
    }
  } catch (error) {
    call('postgres', `DROP DATABASE ${database} WITH (FORCE)`);
    throw error;
  }
  const claims = (user, role) => JSON.stringify(user ? { sub: user, role, aud: role, email: `${role}@synthetic.test` } : { role });
  // DO blocks print nothing, so `statement` is the only output of the psql session.
  const as = (user, role, statement) => `DO $tb$ BEGIN PERFORM set_config('request.jwt.claims', ${q(claims(user, role))}, false); END $tb$; SET ROLE ${role}; ${statement}`;
  const json = text => (text === '' ? null : JSON.parse(text));
  return {
    name: database, sql, call, as,
    json: statement => json(sql(statement)),
    asUser: (user, role, statement) => sql(as(user, role, statement)),
    asUserJson: (user, role, statement) => json(sql(as(user, role, statement))),
    /** Run and return { ok, text|error }. Never throws. */
    attempt(statement) { try { return { ok: true, text: sql(statement) }; } catch (error) { return { ok: false, error: errorText(error) }; } },
    drop() { call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); },
  };
}

const APP_SCHEMAS_SQL = `n.nspname not in ('pg_catalog','information_schema','supabase_migrations') and n.nspname not like 'pg\\_%'`;

/** Every table whose rows belong to a user: {schema, table, owner_column, pk: [cols]}. */
export function ownedTables(db) {
  return db.json(`select coalesce(jsonb_agg(t order by t.schema, t.table), '[]') from (
    select n.nspname as schema, c.relname as table,
      (select a.attname from pg_attribute a where a.attrelid = c.oid and a.attname in ('user_id','owner_id') and not a.attisdropped order by a.attname = 'user_id' desc limit 1) as owner_column,
      coalesce((select jsonb_agg(a.attname order by k.ord) from pg_constraint x
        cross join lateral unnest(x.conkey) with ordinality as k(attnum, ord)
        join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
        where x.conrelid = c.oid and x.contype = 'p'), '[]'::jsonb) as pk,
      c.relrowsecurity as rls, (select count(*) from pg_policy where polrelid = c.oid) as policies,
      has_table_privilege('authenticated', c.oid, 'select') as authenticated_select,
      has_schema_privilege('authenticated', n.oid, 'usage') as authenticated_usage
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p') and ${APP_SCHEMAS_SQL} and n.nspname <> 'auth'
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname in ('user_id','owner_id') and not a.attisdropped)
    union all
    select 'public', 'profiles', 'id', '["id"]'::jsonb, c.relrowsecurity, (select count(*) from pg_policy where polrelid = c.oid),
      has_table_privilege('authenticated', c.oid, 'select'), true
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'profiles'
  ) t`);
}

/** Count + content hash of one user's rows in every owned table. One psql round-trip. */
export function snapshotOwner(db, tables, owner) {
  const parts = tables.map(t => `select ${q(`${t.schema}.${t.table}`)} as t, count(*) as n,
    md5(coalesce(string_agg(to_jsonb(x)::text, '|' order by to_jsonb(x)::text), '')) as h from "${t.schema}"."${t.table}" x where x."${t.owner_column}" = ${q(owner)}::uuid`);
  parts.push(`select 'auth.users', count(*), md5(coalesce(string_agg(to_jsonb(x)::text, '|'), '')) from auth.users x where x.id = ${q(owner)}::uuid`);
  const rows = db.json(`select jsonb_object_agg(t, jsonb_build_object('n', n, 'h', h)) from (${parts.join(' union all ')}) s`);
  return rows || {};
}

/** Tables whose count or hash differ between two snapshots. */
export function snapshotDiff(before, after) {
  const changed = [];
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[table], b = after[table];
    if (!a || !b || a.n !== b.n || a.h !== b.h) changed.push(`${table}(${a?.n ?? '-'}→${b?.n ?? '-'})`);
  }
  return changed.sort();
}
