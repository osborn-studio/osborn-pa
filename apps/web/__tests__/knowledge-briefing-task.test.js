import { describe, it, expect, vi, beforeEach } from 'vitest';
const chatCompletion = vi.fn(async () => JSON.stringify({ items: [{ idx: 0, brief: '播报' }] }));
vi.mock('../app/api/lib/knowledge/llm.js', () => ({ chatCompletion }));
const USER = '00000000-0000-4000-8000-00000000000a';
vi.mock('../app/api/lib/auth/route-auth.js', () => ({ authenticatedUser: async () => ({ ok: true, userId: USER }), authFailure: () => new Response(null, { status: 401 }) }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ buildScope: () => ({}) }));
vi.mock('../app/api/lib/user-settings.js', () => ({ getUserTimezone: async () => 'Asia/Shanghai' }));
const rows = [
  { id: 'a', title: '中文标题', summary: '旧摘要', tags: [], created_at: new Date().toISOString() },
  { id: 'b', title: '第二篇', summary: null, tags: [], created_at: new Date().toISOString() },
];
const chain = () => { const q = new Proxy({}, { get: (_, k) => (k === 'then' ? (r) => r({ data: rows, error: null }) : () => q) }); return q; };
const signals = [];
const service = { rpc: vi.fn() };
const store = new Map();
vi.mock('@upstash/redis', () => ({ Redis: class { async get(k) { return store.get(k) ?? null; } async set(k, v) { store.set(k, structuredClone(v)); } } }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: () => chain(), getServiceSupabase: () => service, applyReadScope: q => q }));
const { GET } = await import('../app/api/knowledge-briefing/route.js');

const sources = [
  { saved_id: 'a', analysis_summary: 'Brain 的分析摘要', conclusion: 'read', body_excerpt: '正文开头' },
  { saved_id: 'b', analysis_summary: null, conclusion: null, body_excerpt: '第二篇的正文开头' },
];
beforeEach(() => {
  chatCompletion.mockClear();
  service.rpc.mockReset();
  signals.length = 0;
  service.rpc.mockImplementation(() => ({ abortSignal: (signal) => { signals.push(signal); return Promise.resolve({ data: sources, error: null }); } }));
  delete process.env.BRAIN_MACHINE_ENABLED;
  process.env.OWNER_USER_ID = USER; // the machine flag is per user: value owner admits only OWNER_USER_ID
  delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  store.clear();
});

describe('knowledge briefing LLM call', () => {
  it('uses the briefing task and forwards the request signal', async () => {
    const request = new Request('https://pa.example/api/knowledge-briefing?mode=morning');
    await GET(request);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(chatCompletion.mock.calls[0][0]).toMatchObject({ task: 'briefing', signal: request.signal });
  });
});

describe('briefing sources from the new store (knowledge loop item 7)', () => {
  it('summarizes from the visible Brain summary, else the Reader body, else the old summary', async () => {
    process.env.BRAIN_MACHINE_ENABLED = 'owner';
    await GET(new Request('https://pa.example/api/knowledge-briefing?mode=morning'));
    const [name, args] = service.rpc.mock.calls[0];
    expect(name).toBe('knowledge_briefing_sources');
    expect({ ...args, p_saved: [...args.p_saved].sort() }).toEqual({ p_user: USER, p_saved: ['a', 'b'], p_machine: true });
    const prompt = chatCompletion.mock.calls[0][0].messages[1].content;
    expect(prompt).toMatch(/\] 标题: 中文标题\nBrain 摘要: Brain 的分析摘要/);
    expect(prompt).toMatch(/\] 标题: 第二篇\n正文: 第二篇的正文开头/);
    expect(prompt).not.toContain('旧摘要');
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  it('falls back to the Brain summary or body when the LLM brief is missing', async () => {
    chatCompletion.mockResolvedValueOnce(JSON.stringify({ items: [] }));
    const body = await (await GET(new Request('https://pa.example/api/knowledge-briefing?mode=evening'))).json();
    expect(service.rpc).toHaveBeenCalledWith('knowledge_briefing_sources', { p_user: USER, p_saved: ['a', 'b'], p_machine: false });
    expect(body.articles.map(a => [a.id, a.brief])).toEqual([['a', 'Brain 的分析摘要'], ['b', '第二篇的正文开头']]);
  });

  it('keeps the old fields when the sources are unavailable', async () => {
    service.rpc.mockImplementation(() => ({ abortSignal: () => Promise.resolve({ data: null, error: { code: 'PGRST202' } }) }));
    const body = await (await GET(new Request('https://pa.example/api/knowledge-briefing?mode=evening'))).json();
    expect(body.ok).toBe(true);
    expect(body.articles.map(a => [a.id, a.brief])).toEqual([['a', '旧摘要'], ['b', '']]);
  });
});

describe('cached morning briefing revalidates Brain visibility', () => {
  const morning = () => GET(new Request('https://pa.example/api/knowledge-briefing?mode=morning'));
  beforeEach(() => { process.env.KV_REST_API_URL = 'https://kv.example'; process.env.KV_REST_API_TOKEN = 't'; process.env.BRAIN_MACHINE_ENABLED = 'owner'; });

  it('serves the cache while the Brain summaries it used are unchanged, and never exposes the fingerprint', async () => {
    const first = await (await morning()).json();
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(first._analysisKeys).toBeUndefined();
    const second = await (await morning()).json();
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('regenerates when a cached Brain summary is no longer visible', async () => {
    await morning();
    service.rpc.mockImplementation(() => ({ abortSignal: () => Promise.resolve({ data: sources.map(x => ({ ...x, analysis_summary: null })), error: null }) }));
    const again = await (await morning()).json();
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(again)).not.toContain('Brain 的分析摘要');
  });
});
