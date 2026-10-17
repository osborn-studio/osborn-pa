import { describe, it, expect, vi, beforeEach } from 'vitest';
const { rpc, sendTelegramMessage } = vi.hoisted(() => ({ rpc: vi.fn(), sendTelegramMessage: vi.fn(async () => ({ ok: true })) }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc }) }));
vi.mock('../app/api/lib/telegram.js', () => ({ sendTelegramMessage }));
import { assessDailyStall, dailyStallMessage, DAILY_STALL_MS } from '../app/api/lib/brain-reading/daily-stall.js';
import { GET } from '../app/api/brain-machine-health/route.js';

// 2026-10-14 00:38Z was the last daily run before the ledger went unreachable; the 07:20Z health slot
// on 10-15 is the first one past the 30 h threshold.
const NOW = Date.parse('2026-10-15T07:20:00Z');
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const d = (o = {}) => ({ last_run_day: '2026-10-14', last_run_at: '2026-10-14T00:38:05Z', last_status: 'ready', runs_7d: 7, policy_enabled: true, clearing: false, checked_at: '2026-10-15T07:20:00Z', ...o });
const req = (auth = 'Bearer cron-secret') => new Request('https://pa.example/api/brain-machine-health?slot=2', { headers: { authorization: auth } });

describe('assessDailyStall', () => {
  it('uses a 30 hour threshold (one missed 00:10Z run is caught by the 07:20Z slot)', () => {
    expect(DAILY_STALL_MS).toBe(30 * 3600e3);
  });
  it('flags a loop whose last run is 30h+ old', () => {
    expect(assessDailyStall(d(), NOW)).toMatchObject({ stalled: true, hoursSince: 30, lastRunAt: '2026-10-14T00:38:05Z', lastStatus: 'ready' });
  });
  it('stays quiet when the loop ran within 30h, even when that run failed (the daily route reports its own failures)', () => {
    expect(assessDailyStall(d({ last_run_at: '2026-10-15T00:38:00Z', last_status: 'failed' }), NOW).stalled).toBe(false);
  });
  it('does not flag a user who never had a run (no baseline to be stale against)', () => {
    expect(assessDailyStall(d({ last_run_day: null, last_run_at: null, last_status: null, runs_7d: 0 }), NOW)).toMatchObject({ stalled: false, neverRan: true });
  });
  it('a paused reading policy or a clearing account is what the scheduler skips on, not an outage (Codex P2 r2, 2026-10-17)', () => {
    expect(assessDailyStall(d({ policy_enabled: false }), NOW)).toMatchObject({ stalled: false, paused: true });
    expect(assessDailyStall(d({ clearing: true }), NOW)).toMatchObject({ stalled: false, paused: true });
    expect(assessDailyStall(d(), NOW).paused).toBe(false);
  });
  it('treats malformed health as not stalled rather than alerting on garbage', () => {
    expect(assessDailyStall(null, NOW).stalled).toBe(false);
    expect(assessDailyStall({ last_run_at: 'yesterday-ish' }, NOW).stalled).toBe(false);
  });
  it('message carries hours, the last run time and status, and names the ledger as the first thing to check', () => {
    const text = dailyStallMessage(assessDailyStall(d(), NOW));
    expect(text).toContain('30 小时');
    expect(text).toContain('2026-10-14 00:38');
    expect(text).toContain('ready');
    expect(text).toContain('ledger.osbornpa.com');
    expect(text).toContain('/api/brain-reading-daily');
    expect(text).not.toMatch(/9f250d89/); // never user ids
  });
});

describe('GET /api/brain-machine-health — daily loop pass', () => {
  // Cloud Brain is healthy throughout so only the daily pass can alert.
  const machineHealthy = { waiting: 0, oldest_waiting_at: null, first_expiry_at: null, last_activity_at: '2026-10-15T07:00:00Z' };
  const setup = ({ machineUsers = [OWNER], dailyUsers = [OWNER], daily = () => d(), bindings = {} } = {}) => rpc.mockImplementation(async (name, args) => {
    if (name === 'feature_grant_users') {
      if (args.p_feature === 'brain_machine') return { data: machineUsers.map((user_id) => ({ user_id })), error: null };
      if (args.p_feature === 'brain_daily_automation') return { data: dailyUsers.map((user_id) => ({ user_id })), error: null };
      return { data: [], error: null };
    }
    if (name === 'brain_machine_health') return { data: machineHealthy, error: null };
    if (name === 'brain_daily_health') { const value = daily(args.p_user); return value instanceof Error ? { data: null, error: { code: 'x' } } : { data: value, error: null }; }
    if (name === 'channel_binding_for') return { data: bindings[args.p_user] ?? null, error: null };
    return { data: null, error: { code: 'unexpected' } };
  });
  beforeEach(() => {
    rpc.mockReset(); sendTelegramMessage.mockClear();
    vi.stubEnv('CRON_SECRET', 'cron-secret'); vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('BRAIN_STALL_ALERT', ''); vi.stubEnv('TELEGRAM_CHAT_ID', '99999');
    vi.stubEnv('BRAIN_DAILY_AUTOMATION', 'owner'); vi.stubEnv('BRAIN_DAILY_LOOP_ENABLED', 'owner'); vi.stubEnv('BRAIN_READING_ENABLED', 'owner');
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    setup();
  });
  it('alerts the owner once when the daily loop has not run for 30h+, and reports the pass in the body', async () => {
    const body = await (await GET(req())).json();
    expect(rpc).toHaveBeenCalledWith('feature_grant_users', { p_feature: 'brain_daily_automation' });
    expect(rpc).toHaveBeenCalledWith('brain_daily_health', { p_user: OWNER });
    expect(body).toMatchObject({ ok: true, stalled: 0, notified: 0, daily: { users: 1, checked: 1, stalled: 1, notified: 1, skipped_no_binding: 0, failed: 0 } });
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(sendTelegramMessage.mock.calls[0][0]).toContain('每日阅读循环');
    expect(sendTelegramMessage.mock.calls[0][1]).toEqual({ chatId: '99999' });
  });
  it('stays quiet when the loop ran recently', async () => {
    setup({ daily: () => d({ last_run_at: '2026-10-15T00:38:00Z' }) });
    expect(await (await GET(req())).json()).toMatchObject({ ok: true, daily: { checked: 1, stalled: 0, notified: 0 } });
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });
  it('skips the pass entirely while daily automation is off (no RPC, no alert)', async () => {
    vi.stubEnv('BRAIN_DAILY_AUTOMATION', '');
    const body = await (await GET(req())).json();
    expect(body.daily).toEqual({ status: 'disabled' });
    expect(rpc).not.toHaveBeenCalledWith('feature_grant_users', { p_feature: 'brain_daily_automation' });
    expect(rpc).not.toHaveBeenCalledWith('brain_daily_health', expect.anything());
  });
  it.each(['BRAIN_DAILY_LOOP_ENABLED', 'BRAIN_READING_ENABLED'])('mirrors the scheduler: %s off disables the pass too (Codex P2, 2026-10-17)', async (flag) => {
    vi.stubEnv(flag, '');
    const body = await (await GET(req())).json();
    expect(body.daily).toEqual({ status: 'disabled' });
    expect(rpc).not.toHaveBeenCalledWith('brain_daily_health', expect.anything());
  });
  it('in owner mode a non-owner grant holder is not eligible for the scheduler, so it is not assessed or alerted (Codex P2, 2026-10-17)', async () => {
    setup({ dailyUsers: [OWNER, B], bindings: { [B]: { external_id: '4242', verified_at: '2026-10-11T00:00:00Z' } } });
    const body = await (await GET(req())).json();
    expect(body.daily).toMatchObject({ users: 2, not_eligible: 1, checked: 1, stalled: 1, notified: 1 });
    expect(rpc).not.toHaveBeenCalledWith('brain_daily_health', { p_user: B });
    expect(sendTelegramMessage.mock.calls.map((c) => c[1].chatId)).toEqual(['99999']);
  });
  it('a failing daily health read is counted and never turns the whole check into a 503', async () => {
    setup({ daily: () => new Error('x') });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, daily: { checked: 0, failed: 1, notified: 0 } });
  });
  it('a non-owner without a verified binding is skipped and never gets the env chat', async () => {
    for (const flag of ['BRAIN_DAILY_AUTOMATION', 'BRAIN_DAILY_LOOP_ENABLED', 'BRAIN_READING_ENABLED']) { vi.stubEnv(flag, 'allowlist'); vi.stubEnv(`${flag}_ALLOWLIST`, `${OWNER},${B}`); }
    setup({ dailyUsers: [OWNER, B] });
    const body = await (await GET(req())).json();
    expect(body.daily).toMatchObject({ users: 2, not_eligible: 0, checked: 2, stalled: 2, notified: 1, skipped_no_binding: 1 });
    expect(sendTelegramMessage.mock.calls.map((c) => c[1].chatId)).toEqual(['99999']);
  });
  it('a paused policy is counted as paused and never alerted', async () => {
    setup({ daily: () => d({ policy_enabled: false }) });
    expect(await (await GET(req())).json()).toMatchObject({ daily: { checked: 1, paused: 1, stalled: 0, notified: 0 } });
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });
  it('still runs and reports when every cloud-health read fails (the 503 keeps its meaning) (Codex P2 r2, 2026-10-17)', async () => {
    rpc.mockImplementation(async (name, args) => {
      if (name === 'feature_grant_users') return { data: [{ user_id: OWNER }], error: null };
      if (name === 'brain_machine_health') return { data: null, error: { code: 'x' } };
      if (name === 'brain_daily_health') return { data: d(), error: null };
      if (name === 'channel_binding_for') return { data: null, error: null };
      return { data: null, error: { code: 'unexpected' } };
    });
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, error: 'health_unavailable', daily: { checked: 1, stalled: 1, notified: 1 } });
    expect(sendTelegramMessage.mock.calls[0][0]).toContain('每日阅读循环');
  });
  it('grant list unavailable for the daily pass is reported, not fatal', async () => {
    rpc.mockImplementation(async (name, args) => {
      if (name === 'feature_grant_users' && args.p_feature === 'brain_daily_automation') return { data: null, error: { code: 'x' } };
      if (name === 'feature_grant_users') return { data: [{ user_id: OWNER }], error: null };
      if (name === 'brain_machine_health') return { data: machineHealthy, error: null };
      return { data: null, error: { code: 'unexpected' } };
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, daily: { error: 'daily_unavailable' } });
  });
});
