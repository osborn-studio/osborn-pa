import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ stats: vi.fn(), resolve: vi.fn(), rpc: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getWeeklyStats: mocks.stats, getServiceSupabase: () => ({ rpc: mocks.rpc }) }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveUserIdOrOwner: mocks.resolve, buildScope: ({ userId }) => ({ userId, scopeReads: true }) }));
import { GET } from '../app/api/knowledge-digest/route.js';
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const req = () => new Request('https://pa.test/api/knowledge-digest?secret=cron');
const binding = (row) => mocks.rpc.mockImplementation(async (name) => name === 'channel_binding_for' ? (row instanceof Error ? { data: null, error: { message: 'x' } } : { data: row, error: null }) : { data: null, error: { message: 'unexpected' } });
let fetcher;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CRON_SECRET', 'cron'); vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('TELEGRAM_BOT_TOKEN', '123:abc'); vi.stubEnv('TELEGRAM_CHAT_ID', '99999');
  mocks.resolve.mockResolvedValue({ userId: OWNER });
  mocks.stats.mockResolvedValue([{ title: 'T1', tags: ['a', 'b'] }, { title: 'T2', tags: ['a'] }]);
  fetcher = vi.fn(async () => Response.json({ ok: true })); vi.stubGlobal('fetch', fetcher);
  binding(null);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it('requires the cron secret or the private bearer', async () => {
  expect((await GET(new Request('https://pa.test/api/knowledge-digest'))).status).toBe(401);
  expect(mocks.stats).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});
it('owner without a binding row: delivered to TELEGRAM_CHAT_ID exactly as before (transition fallback)', async () => {
  const body = await (await GET(req())).json();
  expect(body).toMatchObject({ ok: true, articles: 2 }); expect(body.message).toContain('2 篇');
  expect(mocks.rpc).toHaveBeenCalledWith('channel_binding_for', { p_user: OWNER, p_channel: 'telegram' });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetcher.mock.calls[0][1].body).chat_id).toBe('99999');
});
it('owner with a verified binding: delivered to the bound chat, env chat ignored', async () => {
  binding({ external_id: '31337', verified_at: '2026-10-11T00:00:00Z' });
  expect((await (await GET(req())).json()).ok).toBe(true);
  expect(JSON.parse(fetcher.mock.calls[0][1].body).chat_id).toBe('31337');
});
it('owner binding exists but is un-verified: skipped and counted, nothing sent', async () => {
  binding({ external_id: '31337', verified_at: null });
  expect(await (await GET(req())).json()).toEqual({ ok: true, articles: 2, skipped: 'no_channel_binding' });
  expect(fetcher).not.toHaveBeenCalled();
});
it('a non-owner is never sent to TELEGRAM_CHAT_ID: no binding → skipped; verified binding → own chat', async () => {
  mocks.resolve.mockResolvedValue({ userId: B });
  expect(await (await GET(req())).json()).toEqual({ ok: true, articles: 2, skipped: 'no_channel_binding' });
  expect(fetcher).not.toHaveBeenCalled();
  binding({ external_id: '4242', verified_at: '2026-10-11T00:00:00Z' });
  expect((await (await GET(req())).json()).ok).toBe(true);
  expect(JSON.parse(fetcher.mock.calls[0][1].body).chat_id).toBe('4242');
  expect(mocks.rpc).toHaveBeenLastCalledWith('channel_binding_for', { p_user: B, p_channel: 'telegram' });
});
it('binding lookup failure skips delivery (fail closed) instead of falling back', async () => {
  binding(new Error('down'));
  expect(await (await GET(req())).json()).toEqual({ ok: true, articles: 2, skipped: 'binding_unavailable' });
  expect(fetcher).not.toHaveBeenCalled();
});
it('no articles: no lookup, no send', async () => {
  mocks.stats.mockResolvedValue([]);
  expect(await (await GET(req())).json()).toEqual({ ok: true, message: 'No articles this week' });
  expect(mocks.rpc).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});
