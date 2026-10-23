// /api/llm-spend-reconcile — cron-only per-user reconciliation of llm_text / embedding reservations
// (docs/superpowers/specs/2026-10-23-llm-spend-reconcile-design.md §3.2, §4.1). The route is thin:
// one RPC per granted user, counts summed, no ids in the response, one user's failure never stops the rest.
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), reconcile: vi.fn(), users: vi.fn() }));
vi.mock('../app/api/lib/notion.js', () => ({ cronAuth: mocks.auth }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc: (name, args) => (name === 'llm_spend_reconcile_users' ? mocks.users(name, args) : mocks.reconcile(name, args)) }) }));
import { GET } from '../app/api/llm-spend-reconcile/route.js';

const A = '10000000-0000-4000-8000-00000000000a', B = '10000000-0000-4000-8000-00000000000b';
const ZERO = { candidates: 0, settled: 0, settled_micro_cny: 0, released: 0, released_micro_cny: 0, released_unevidenced: 0, released_unevidenced_micro_cny: 0,
  unknown: 0, unknown_oldest_hours: null, young: 0, busy: 0, mismatch: 0, ambiguous: 0, failed: 0, truncated: false };
const result = (over = {}) => ({ data: { ok: true, ...ZERO, checked_at: '2026-10-23T03:25:00Z', ...over }, error: null });
const get = (url = 'https://pa.test/api/llm-spend-reconcile') => GET(new Request(url, { headers: { authorization: 'Bearer x' } }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockReturnValue(true);
  mocks.users.mockResolvedValue({ data: [A, B], error: null });
  mocks.reconcile.mockResolvedValue(result());
  vi.unstubAllEnvs();
});
afterEach(() => vi.unstubAllEnvs());

it('requires cron auth and honours the off switch without touching the database', async () => {
  mocks.auth.mockReturnValue(false);
  expect((await get()).status).toBe(401);
  mocks.auth.mockReturnValue(true);
  vi.stubEnv('LLM_SPEND_RECONCILE', 'off');
  const r = await get();
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, status: 'disabled' });
  expect(mocks.users).not.toHaveBeenCalled();
  expect(mocks.reconcile).not.toHaveBeenCalled();
});

it('reconciles every user with outstanding reservations (not feature grants), sums the counts and never echoes ids', async () => {
  mocks.users.mockResolvedValue({ data: [A, A.toUpperCase(), B, 'not-a-uuid', 7], error: null });
  mocks.reconcile
    .mockResolvedValueOnce(result({ candidates: 3, settled: 1, settled_micro_cny: 70, released: 1, released_micro_cny: 500, released_unevidenced: 1, released_unevidenced_micro_cny: 500, unknown: 1, unknown_oldest_hours: 30 }))
    .mockResolvedValueOnce(result({ candidates: 2, young: 1, ambiguous: 1, unknown_oldest_hours: 2, truncated: true }));
  const r = await get('https://pa.test/api/llm-spend-reconcile?user_id=attacker&p_user=attacker');
  expect(r.status).toBe(200);
  expect(r.headers.get('cache-control')).toBe('no-store');
  const body = await r.json();
  expect(body).toEqual({ ok: true, users: 2, checked: 2, deleting: 0, failed_users: 0, candidates: 5, settled: 1, settled_micro_cny: 70, released: 1,
    released_micro_cny: 500, released_unevidenced: 1, released_unevidenced_micro_cny: 500, unknown: 1, unknown_oldest_hours: 30, young: 1, busy: 0, mismatch: 0,
    ambiguous: 1, failed: 0, truncated: true });
  expect(JSON.stringify(body)).not.toMatch(/attacker|10000000-/);
  expect(mocks.users).toHaveBeenCalledWith('llm_spend_reconcile_users', undefined);
  expect(mocks.reconcile.mock.calls.map(c => c[0])).toEqual(['llm_spend_reconcile', 'llm_spend_reconcile']);
  expect(mocks.reconcile.mock.calls.map(c => c[1])).toEqual([{ p_user: A }, { p_user: B }]);
});

it('counts a user under deletion separately and keeps going after any failure', async () => {
  mocks.reconcile
    .mockResolvedValueOnce({ data: null, error: { message: 'ACCOUNT_DELETION_PENDING', code: '42501' } })
    .mockResolvedValueOnce(result({ candidates: 1, settled: 1, settled_micro_cny: 9 }));
  let body = await (await get()).json();
  expect(body).toMatchObject({ ok: true, users: 2, checked: 1, deleting: 1, failed_users: 0, settled: 1, settled_micro_cny: 9 });

  mocks.reconcile
    .mockRejectedValueOnce(new Error(`secret detail about ${A}`))
    .mockResolvedValueOnce(result({ candidates: 1, released: 1, released_micro_cny: 4 }));
  const r = await get();
  body = await r.json();
  expect(r.status).toBe(200);
  expect(body).toMatchObject({ ok: true, users: 2, checked: 1, deleting: 0, failed_users: 1, released: 1, released_micro_cny: 4 });
  expect(JSON.stringify(body)).not.toMatch(/secret|10000000-/);

  mocks.reconcile.mockResolvedValue({ data: { ok: false, code: 'INVALID_INPUT' }, error: null });
  expect((await get()).status).toBe(503);

  // every listed user under deletion is not an outage
  mocks.reconcile.mockResolvedValue({ data: null, error: { message: 'ACCOUNT_DELETION_PENDING' } });
  const held = await get();
  expect(held.status).toBe(200);
  expect(await held.json()).toMatchObject({ ok: true, users: 2, checked: 0, deleting: 2 });
});

it('fails closed when the user list is unavailable or no user could be reconciled, and is a no-op for zero users', async () => {
  mocks.users.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
  let r = await get();
  expect(r.status).toBe(503);
  expect(await r.json()).toEqual({ ok: false, error: 'reconcile_unavailable' });
  mocks.users.mockRejectedValueOnce(new Error('network'));
  expect((await get()).status).toBe(503);

  mocks.reconcile.mockRejectedValue(new Error('down'));
  r = await get();
  expect(r.status).toBe(503);
  expect(await r.json()).toMatchObject({ ok: false, error: 'reconcile_unavailable', users: 2, checked: 0, failed_users: 2 });

  mocks.users.mockResolvedValue({ data: [], error: null });
  r = await get();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ ok: true, users: 0, checked: 0 });
  expect(mocks.reconcile).toHaveBeenCalledTimes(2);
});
