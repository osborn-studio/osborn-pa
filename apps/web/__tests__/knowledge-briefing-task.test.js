import { describe, it, expect, vi } from 'vitest';
const chatCompletion = vi.fn(async () => JSON.stringify({ items: [{ idx: 0, brief: '播报' }] }));
vi.mock('../app/api/lib/knowledge/llm.js', () => ({ chatCompletion }));
vi.mock('../app/api/lib/auth/integration-auth.js', () => ({ privilegedAuth: async () => true }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveUserIdOrOwner: async () => ({ userId: 'u' }), buildScope: () => ({}) }));
vi.mock('../app/api/lib/user-settings.js', () => ({ getUserTimezone: async () => 'Asia/Shanghai' }));
const rows = [{ id: 'a', title: '中文标题', summary: '摘要', tags: [], created_at: new Date().toISOString() }];
const chain = () => { const q = new Proxy({}, { get: (_, k) => (k === 'then' ? (r) => r({ data: rows, error: null }) : () => q) }); return q; };
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: () => chain(), applyReadScope: q => q }));
const { GET } = await import('../app/api/knowledge-briefing/route.js');

describe('knowledge briefing LLM call', () => {
  it('uses the briefing task and forwards the request signal', async () => {
    const request = new Request('https://pa.example/api/knowledge-briefing?mode=morning');
    await GET(request);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(chatCompletion.mock.calls[0][0]).toMatchObject({ task: 'briefing', signal: request.signal });
  });
});
