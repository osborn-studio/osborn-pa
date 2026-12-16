// Optional MCP-only transport. The pooler authenticates a dedicated login with
// EXECUTE on five functions and no table access. Unconfigured deployments keep
// PostgREST. Never replay a failed or ambiguous call over another transport.
import { Pool } from 'pg';
import { getApiTokenLabel } from '../auth/api-token.js';
import { getMcpSupabase } from '../knowledge/supabase.js';

export function poolOptions(env) {
  const url = new URL(env.PA_MCP_POOL_URL);
  const ref = new URL(env.SUPABASE_URL).hostname.split('.')[0];
  if (url.protocol !== 'postgresql:' || !/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)
    || url.username !== `pa_mcp.${ref}` || !url.password || url.port !== '6543' || url.pathname !== '/postgres'
    || url.search || url.hash || !env.PA_MCP_POOL_CA) throw new Error('Invalid MCP pool configuration');
  return {
    host: url.hostname, port: 6543, database: 'postgres', user: url.username, password: decodeURIComponent(url.password),
    ssl: { ca: env.PA_MCP_POOL_CA.replaceAll('\\n', '\n'), rejectUnauthorized: true },
    max: 2, idleTimeoutMillis: 5000, connectionTimeoutMillis: 1800, query_timeout: 3000,
    allowExitOnIdle: true,
  };
}

// Fixed SQL with unnamed parameterized queries for transaction pooling.
const statements = new Map([
  ['resolve_api_token', ['SELECT public.resolve_api_token($1) AS result', ['p_hash']]],
  ['has_feature', ['SELECT public.has_feature($1,$2) AS result', ['p_user', 'p_feature']]],
  ['agent_metered_call', ['SELECT agent_gateway_private.pool_meter($1,$2,$3,$4,$5,$6,$7) AS result',
    ['p_user', 'p_token', 'p_op', 'p_args', 'p_at', 'p_limit', 'p_search_limit']]],
  ['agent_capture', ['SELECT public.agent_capture($1,$2,$3,$4,$5,$6) AS result',
    ['p_user', 'p_token', 'p_key', 'p_hash', 'p_capture', 'p_options']]],
  ['agent_call_observe', ['SELECT public.agent_call_observe($1,$2,$3,$4,$5,$6) AS result',
    ['p_user', 'p_token', 'p_tool', 'p_ok', 'p_code', 'p_duration_ms']]],
]);

export function poolClient(pool) {
  return {
    async rpc(name, params) {
      if (name === 'agent_rate_take') return getMcpSupabase().rpc('agent_rate_take', params);
      const statement = statements.get(name);
      if (!statement) throw new Error('Unsupported MCP operation');
      const [text, keys] = statement;
      try {
        const { rows } = await pool.query(text, keys.map(key => params[key]));
        return { data: rows[0].result };
      } catch (error) {
        return { error: { code: error.code, message: error.message } };
      }
    },
  };
}

let client;
export function getMcpDb() {
  if (!process.env.PA_MCP_POOL_URL) return getMcpSupabase();
  if (!client) {
    const pool = new Pool(poolOptions(process.env));
    pool.on('error', () => console.error('[agent-gateway.pool] idle connection lost'));
    client = poolClient(pool);
  }
  return client;
}

// whoami uses the existing scoped service lookup. The pool has no table access.
export const mcpServices = {
  getApiTokenLabel: (_db, scope) => getApiTokenLabel(getMcpSupabase(), scope),
};
