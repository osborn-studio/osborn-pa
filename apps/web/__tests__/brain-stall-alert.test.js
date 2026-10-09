import { describe, it, expect, vi, beforeEach } from 'vitest';
const { rpc, sendTelegramMessage } = vi.hoisted(() => ({ rpc: vi.fn(), sendTelegramMessage: vi.fn(async () => ({ ok: true })) }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc }) }));
vi.mock('../app/api/lib/telegram.js', () => ({ sendTelegramMessage }));
import { assessStall, stallMessage } from '../app/api/lib/brain-cloud/stall.js';
import { GET } from '../app/api/brain-machine-health/route.js';

const NOW = Date.parse('2026-10-06T12:00:00Z');
const h = (o = {}) => ({ waiting: 3, oldest_waiting_at: '2026-10-06T03:00:00Z', first_expiry_at: '2026-10-12T03:00:00Z', last_activity_at: '2026-10-05T20:00:00Z', ...o });
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const req = (auth = 'Bearer cron-secret') => new Request('https://pa.example/api/brain-machine-health?slot=1', { headers: { authorization: auth } });

describe('assessStall', () => {
  it('flags work waiting 6h+ with no runtime activity for 6h+', () => {
    expect(assessStall(h(), NOW)).toMatchObject({ stalled: true, waiting: 3, waitingHours: 9, idleHours: 16 });
  });
  it('treats a never-active runtime as idle', () => {
    expect(assessStall(h({ last_activity_at: null }), NOW).stalled).toBe(true);
  });
  it.each([
    ['nothing waiting', { waiting: 0, oldest_waiting_at: null }],
    ['waiting under 6h', { oldest_waiting_at: '2026-10-06T07:00:00Z' }],
    ['recent activity (working through a backlog)', { last_activity_at: '2026-10-06T10:00:00Z' }],
  ])('does not flag %s', (_, o) => {
    expect(assessStall(h(o), NOW).stalled).toBe(false);
  });
  it('message has counts and times only, and how to check', () => {
    const text = stallMessage(assessStall(h(), NOW));
    expect(text).toContain('3 篇');
    expect(text).toContain('9 小时');
    expect(text).toContain('console.py status');
  });
});

describe('GET /api/brain-machine-health', () => {
  const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  // feature_grant_users → brain_machine holders; brain_machine_health → per-user health; channel_binding_for → delivery.
  const setup = ({ users = [OWNER], health = () => h(), bindings = {} } = {}) => rpc.mockImplementation(async (name, args) => {
    if (name === 'feature_grant_users') return { data: users.map((user_id) => ({ user_id })), error: null };
    if (name === 'brain_machine_health') { const value = health(args.p_user); return value instanceof Error ? { data: null, error: { code: 'x' } } : { data: value, error: null }; }
    if (name === 'channel_binding_for') return { data: bindings[args.p_user] ?? null, error: null };
    return { data: null, error: { code: 'unexpected' } };
  });
  beforeEach(() => {
    rpc.mockReset(); sendTelegramMessage.mockClear();
    vi.stubEnv('CRON_SECRET', 'cron-secret'); vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('BRAIN_STALL_ALERT', ''); vi.stubEnv('TELEGRAM_CHAT_ID', '99999');
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    setup();
  });
  it('requires the cron secret', async () => {
    expect((await GET(req('Bearer wrong'))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('sends one Telegram alert to the owner (env chat while unbound) when stalled', async () => {
    const body = await (await GET(req())).json();
    expect(rpc).toHaveBeenCalledWith('feature_grant_users', { p_feature: 'brain_machine' });
    expect(rpc).toHaveBeenCalledWith('brain_machine_health', { p_user: OWNER });
    expect(body).toMatchObject({ ok: true, users: 1, checked: 1, stalled: 1, waiting: 3, notified: 1, skipped_no_binding: 0, failed: 0 });
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(sendTelegramMessage.mock.calls[0][1]).toEqual({ chatId: '99999' });
  });
  it('owner with a verified binding is alerted on the bound chat', async () => {
    setup({ bindings: { [OWNER]: { external_id: '31337', verified_at: '2026-10-11T00:00:00Z' } } });
    expect(await (await GET(req())).json()).toMatchObject({ notified: 1 });
    expect(sendTelegramMessage.mock.calls[0][1]).toEqual({ chatId: '31337' });
  });
  it('stays quiet when healthy', async () => {
    setup({ health: () => h({ last_activity_at: '2026-10-06T11:30:00Z' }) });
    expect(await (await GET(req())).json()).toMatchObject({ ok: true, stalled: 0, notified: 0 });
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });
  it('can be switched off', async () => {
    vi.stubEnv('BRAIN_STALL_ALERT', 'off');
    expect(await (await GET(req())).json()).toMatchObject({ status: 'disabled' });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('returns 503 when no health could be read, or the grant list is unavailable', async () => {
    setup({ health: () => new Error('x') });
    expect((await GET(req())).status).toBe(503);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: null, error: { code: 'x' } });
    expect((await GET(req())).status).toBe(503);
  });
  it('iterates every granted user; a non-owner without a verified binding is skipped and never gets the env chat', async () => {
    setup({ users: [OWNER, B] });
    const body = await (await GET(req())).json();
    expect(body).toMatchObject({ ok: true, users: 2, checked: 2, stalled: 2, notified: 1, skipped_no_binding: 1, failed: 0 });
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(sendTelegramMessage.mock.calls[0][1]).toEqual({ chatId: '99999' });
    setup({ users: [OWNER, B], bindings: { [B]: { external_id: '4242', verified_at: '2026-10-11T00:00:00Z' } } });
    sendTelegramMessage.mockClear();
    expect(await (await GET(req())).json()).toMatchObject({ notified: 2, skipped_no_binding: 0 });
    expect(sendTelegramMessage.mock.calls.map((c) => c[1].chatId).sort()).toEqual(['4242', '99999']);
  });
  it("one user's failure is counted and does not stop the others", async () => {
    setup({ users: [B, OWNER], health: (user) => (user === B ? new Error('x') : h()) });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, users: 2, checked: 1, stalled: 1, notified: 1, failed: 1 });
  });
});
