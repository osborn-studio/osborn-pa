// Enumeration for the trust-boundary gate: every HTTP route method under app/api, and every
// server-callable function in public and the private schemas (regardless of prosecdef).
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** [{ path: '/api/knowledge-list', file: 'app/api/knowledge-list/route.js', methods: ['GET'] }] sorted by path. */
export async function enumerateRoutes(appDir) {
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name === 'route.js') files.push(full);
    }
  }
  await walk(join(appDir, 'api'));
  const routes = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const methods = exportedMethods(source);
    const rel = relative(appDir, file).split(sep).join('/');
    routes.push({ path: '/' + rel.replace(/\/route\.js$/, ''), file: 'app/' + rel, methods });
  }
  return routes.sort((a, b) => a.path.localeCompare(b.path));
}

/** HTTP methods a route module exports (function declarations, const arrows, and `export { X as GET }`). */
export function exportedMethods(source) {
  const found = new Set();
  for (const m of source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) found.add(m[1]);
  for (const m of source.matchAll(/export\s+(?:const|let)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) found.add(m[1]);
  for (const m of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (METHODS.includes(name)) found.add(name);
    }
  }
  return METHODS.filter(m => found.has(m));
}

/** SQL listing every non-extension, non-aggregate function in the application schemas. */
export const FUNCTION_INVENTORY_SQL = `
select jsonb_agg(f order by f.signature) from (
  select n.nspname as schema, p.proname as name,
    n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' as signature,
    p.prosecdef as security_definer, p.prorettype::regtype::text as returns, p.prokind as kind,
    coalesce((select jsonb_agg(jsonb_build_object('name', a.name, 'type', a.type::regtype::text, 'mode', a.mode) order by a.ord)
      from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[]), coalesce(p.proargnames, array[]::text[]),
                  coalesce(p.proargmodes, array_fill('i'::"char", array[coalesce(array_length(p.proallargtypes,1), p.pronargs)])))
        with ordinality as a(type, name, mode, ord)), '[]'::jsonb) as args,
    has_function_privilege('authenticated', p.oid, 'execute') as authenticated_execute,
    has_function_privilege('anon', p.oid, 'execute') as anon_execute,
    has_function_privilege('service_role', p.oid, 'execute') as service_execute
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog','information_schema','auth','supabase_migrations','vault','storage','graphql','graphql_public','realtime','extensions','net','pgsodium')
    and n.nspname not like 'pg\\_%'
    and p.prokind = 'f'
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e')
) f`;

export const USER_PARAMS = Object.freeze(['p_user', 'p_actor', 'p_user_id', 'p_owner']);

/** The user-identifying argument of a function, or null. */
export function userParam(fn) {
  const arg = (fn.args || []).find(a => USER_PARAMS.includes(a.name) && a.type === 'uuid' && (a.mode === 'i' || a.mode === 'b'));
  return arg ? arg.name : null;
}

/**
 * Registry check: every enumerated function must have a registry entry; entries must name an
 * audience (`anon_allowed: true` records a reviewed anon EXECUTE grant); functions without a user
 * parameter must carry a reviewed note; registry entries for functions that no longer exist are stale.
 * @returns {string[]} problems (empty when the registry is complete)
 */
export function checkRegistry(functions, registry) {
  const problems = [];
  const seen = new Set();
  for (const fn of functions) {
    seen.add(fn.signature);
    const entry = registry[fn.signature];
    if (!entry) { problems.push(`unregistered function ${fn.signature} (add it to rpc-registry.json with an audience and a review note)`); continue; }
    if (!['service', 'authenticated', 'internal'].includes(entry.audience)) problems.push(`${fn.signature}: audience must be service|authenticated|internal`);
    if (!userParam(fn) && (typeof entry.reviewed !== 'string' || !entry.reviewed.trim())) problems.push(`${fn.signature}: no user parameter; a reviewed note is required`);
  }
  for (const signature of Object.keys(registry)) if (!seen.has(signature)) problems.push(`stale registry entry ${signature}`);
  return problems;
}
