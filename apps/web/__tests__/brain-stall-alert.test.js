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
  beforeEach(() => {
    rpc.mockReset(); sendTelegramMessage.mockClear();
    vi.stubEnv('CRON_SECRET', 'cron-secret'); vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('BRAIN_STALL_ALERT', '');
    vi.useFakeTimers(); vi.setSystemTime(NOW);
  });
  it('requires the cron secret', async () => {
    expect((await GET(req('Bearer wrong'))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('sends one Telegram alert when stalled', async () => {
    rpc.mockResolvedValue({ data: h(), error: null });
    const body = await (await GET(req())).json();
    expect(rpc).toHaveBeenCalledWith('brain_machine_health', { p_user: OWNER });
    expect(body).toMatchObject({ ok: true, stalled: true, waiting: 3, notified: true });
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
  });
  it('stays quiet when healthy', async () => {
    rpc.mockResolvedValue({ data: h({ last_activity_at: '2026-10-06T11:30:00Z' }), error: null });
    expect(await (await GET(req())).json()).toMatchObject({ ok: true, stalled: false, notified: false });
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });
  it('can be switched off', async () => {
    vi.stubEnv('BRAIN_STALL_ALERT', 'off');
    expect(await (await GET(req())).json()).toMatchObject({ status: 'disabled' });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('returns 503 when health cannot be read', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'x' } });
    expect((await GET(req())).status).toBe(503);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });
});
