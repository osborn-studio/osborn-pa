// /api/agent-gateway-prune: scheduler-only retention for the agent gateway tables. Thin route: auth, one RPC, counts back.
import { it, expect, vi, beforeEach } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock('../app/api/lib/notion.js', () => ({ cronAuth: mocks.auth }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc: mocks.rpc }) }));
import { GET } from '../app/api/agent-gateway-prune/route.js';
import vercel from '../vercel.json' with { type: 'json' };

const get = () => GET(new Request('https://pa.test/api/agent-gateway-prune?user=x', { headers: { authorization: 'Bearer x' } }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockReturnValue(true);
  mocks.rpc.mockResolvedValue({ data: { ok: true, call_log: 3, idempotency: 2, rate_bucket: 7 }, error: null });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('refuses anything but the scheduler without touching the database', async () => {
  mocks.auth.mockReturnValue(false);
  const res = await get();
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: 'unauthorized' });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('calls the prune RPC once, with no arguments, and returns the three counts', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.json()).toEqual({ ok: true, call_log: 3, idempotency: 2, rate_bucket: 7 });
  expect(mocks.rpc.mock.calls).toEqual([['agent_gateway_prune']]);
});

it('a database error or an unexpected answer is a content-free 503', async () => {
  mocks.rpc.mockResolvedValue({ data: null, error: { message: 'secret detail' } });
  let res = await get();
  expect(res.status).toBe(503);
  expect(JSON.stringify(await res.json())).not.toMatch(/secret/);
  mocks.rpc.mockResolvedValue({ data: { ok: false }, error: null });
  expect((await get()).status).toBe(503);
  mocks.rpc.mockRejectedValue(new Error('network'));
  expect((await get()).status).toBe(503);
});

it('non-numeric counts are reported as zero', async () => {
  mocks.rpc.mockResolvedValue({ data: { ok: true, call_log: 'x', idempotency: -1, rate_bucket: 1.5 }, error: null });
  expect(await (await get()).json()).toEqual({ ok: true, call_log: 0, idempotency: 0, rate_bucket: 0 });
});

it('is scheduled daily in vercel.json', () => {
  expect(vercel.crons.filter(c => c.path === '/api/agent-gateway-prune')).toEqual([{ path: '/api/agent-gateway-prune', schedule: '35 3 * * *' }]);
});
