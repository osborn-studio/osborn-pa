import { describe, it, expect, vi, beforeEach } from 'vitest';
const rpc = vi.fn();
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc }) }));
vi.mock('../app/api/lib/notion.js', () => ({ cronAuth: () => true }));
const { GET } = await import('../app/api/life-horizon/retention/route.js');
beforeEach(() => rpc.mockReset());
describe('daily retention cron', () => {
  it('also prunes LLM usage', async () => {
    rpc.mockResolvedValue({ data: { ok: true }, error: null });
    const res = await GET(new Request('https://pa.example/api/life-horizon/retention'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lh: 'ok', learning: 'ok', llm: 'ok' });
    expect(rpc.mock.calls.map(c => c[0])).toContain('llm_usage_retention');
  });
  it('reports a failed LLM prune as 503', async () => {
    rpc.mockImplementation(async name => (name === 'llm_usage_retention' ? { data: null, error: { code: 'x' } } : { data: { ok: true }, error: null }));
    const res = await GET(new Request('https://pa.example/api/life-horizon/retention'));
    expect(res.status).toBe(503); expect((await res.json()).llm).toBe('failed');
  });
});
