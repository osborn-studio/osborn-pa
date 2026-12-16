import { describe, expect, it, vi } from 'vitest';
import { poolClient, poolOptions } from '../app/api/lib/agent-gateway/pool.js';
import { resolveAgentPrincipal } from '../app/api/lib/agent-gateway/principal.js';

const env = {
  SUPABASE_URL: 'https://branch.supabase.co',
  PA_MCP_POOL_URL: 'postgresql://pa_mcp.branch:secret@aws-1-ap-northeast-1.pooler.supabase.com:6543/postgres',
  PA_MCP_POOL_CA: 'line1\\nline2',
};

describe('MCP transaction pool', () => {
  it('requires the dedicated login, matching project, transaction port and verified TLS', () => {
    expect(poolOptions(env)).toMatchObject({
      ssl: { ca: 'line1\nline2', rejectUnauthorized: true }, port: 6543, user: 'pa_mcp.branch', max: 2,
    });
    for (const [from, to] of [['branch', 'other'], ['pa_mcp', 'postgres'], ['6543', '5432'],
      ['.com', '.com.example'], ['/postgres', '/postgres?sslmode=disable']]) {
      expect(() => poolOptions({ ...env, PA_MCP_POOL_URL: env.PA_MCP_POOL_URL.replace(from, to) })).toThrow();
    }
    expect(() => poolOptions({ ...env, PA_MCP_POOL_CA: '' })).toThrow();
  });

  it('uses fixed SQL with positional parameters and preserves the business envelope', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ result: { ok: false, code: 'RATE_LIMITED' } }] });
    const args = { query: "p'ayload", extra: true };
    const response = await poolClient({ query }).rpc('agent_metered_call', {
      p_token: 'token', p_user: 'uid', p_at: 'date', p_op: 'search', p_args: args, p_limit: 120, p_search_limit: 2000,
    });
    expect(query).toHaveBeenCalledWith('SELECT agent_gateway_private.pool_meter($1,$2,$3,$4,$5,$6,$7) AS result',
      ['uid', 'token', 'search', args, 'date', 120, 2000]);
    expect(response.data).toEqual({ ok: false, code: 'RATE_LIMITED' });
  });

  it('fails closed on pool exhaustion without replaying an ambiguous write', async () => {
    const query = vi.fn().mockRejectedValue(new Error('timeout'));
    const db = poolClient({ query });
    const request = new Request('https://preview.invalid/api/mcp', { headers: { authorization: 'Bearer ' + 'a'.repeat(43) } });
    expect(await resolveAgentPrincipal(request, { getDb: () => db })).toMatchObject({ status: 503 });
    expect((await db.rpc('agent_capture', {})).error).toBeTruthy();
    expect(query).toHaveBeenCalledTimes(2);
  });
});
