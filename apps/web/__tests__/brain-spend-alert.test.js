import { describe, it, expect, vi, beforeEach } from 'vitest';
const { rpc, sendTelegramMessage } = vi.hoisted(() => ({ rpc: vi.fn(), sendTelegramMessage: vi.fn(async () => ({ ok: true })) }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc }) }));
vi.mock('../app/api/lib/telegram.js', () => ({ sendTelegramMessage }));
import { assessSpend, spendMessage, SPEND_UNKNOWN_ALERT_HOURS } from '../app/api/lib/brain-cloud/spend-alert.js';
import { GET } from '../app/api/brain-machine-health/route.js';

const NOW = Date.parse('2026-10-23T12:00:00Z');
const r = (o = {}) => ({ ok: true, unknown: 2, unknown_oldest_hours: 50, ...o });

describe('assessSpend', () => {
  it('uses a 48 hour threshold', () => expect(SPEND_UNKNOWN_ALERT_HOURS).toBe(48));
  it.each([[47, false], [47.9, false], [48, true], [48.5, true], [200, true]])('oldest %s h -> alert %s', (h, alert) => {
    expect(assessSpend(r({ unknown_oldest_hours: h }), NOW).alert).toBe(alert);
  });
  it('reports counts and floors the hours', () => {
    expect(assessSpend(r({ unknown: 3, unknown_oldest_hours: 50.9 }), NOW)).toEqual({ alert: true, unknown: 3, oldestHours: 50 });
  });
  it.each([
    ['no unknown', { unknown: 0, unknown_oldest_hours: null }],
    ['unknown but zero count', { unknown: 0, unknown_oldest_hours: 90 }],
    ['not ok', { ok: false }],
    ['missing hours', { unknown_oldest_hours: undefined }],
    ['null hours', { unknown_oldest_hours: null }],
    ['NaN hours', { unknown_oldest_hours: NaN }],
    ['negative hours', { unknown_oldest_hours: -5 }],
    ['fractional count', { unknown: 1.5 }],
    ['negative count', { unknown: -1 }],
    ['string count', { unknown: '2' }],
  ])('does not alert on %s', (_, o) => expect(assessSpend(r(o), NOW).alert).toBe(false));
  it('does not alert on garbage input', () => {
    for (const v of [null, undefined, 7, 'x', []]) expect(assessSpend(v, NOW).alert).toBe(false);
  });
  it('now does not change the verdict', () => expect(assessSpend(r(), 0)).toEqual(assessSpend(r(), NOW)));
  it('message is Chinese, counts only', () => {
    const text = spendMessage(assessSpend(r({ unknown: 4, unknown_oldest_hours: 72 }), NOW));
    expect(text).toBe('有 4 笔 Brain 分析费用预留超过 72 小时未结清，请检查 Brain 主机是否在线');
  });
});

describe('brain-machine-health spend pass', () => {
  const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
  const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const BOUND = id => ({ external_id: `chat-${id.slice(0, 2)}`, verified_at: '2026-10-11T00:00:00Z' });
  const req = () => new Request('https://pa.example/api/brain-machine-health?slot=3', { headers: { authorization: 'Bearer cron-secret' } });
  const healthy = { waiting: 0, oldest_waiting_at: null, first_expiry_at: null, last_activity_at: null };
  // grants = brain_machine holders; candidates = brain_spend_reconcile_users; results = per-user reconcile result or Error/'deleting'
  const setup = ({ grants = [OWNER], candidates = [OWNER], results = {}, bindings = {}, bindingError = null } = {}) => rpc.mockImplementation(async (name, args) => {
    if (name === 'feature_grant_users') return args.p_feature === 'brain_machine' ? { data: grants.map(user_id => ({ user_id })), error: null } : { data: [], error: null };
    if (name === 'brain_machine_health') return { data: healthy, error: null };
    if (name === 'brain_spend_reconcile_users') return candidates instanceof Error ? { data: null, error: { code: 'x' } } : { data: candidates, error: null };
    if (name === 'brain_spend_reconcile') {
      const v = results[args.p_user] ?? r({ unknown: 0, unknown_oldest_hours: null });
      if (v === 'deleting') return { data: null, error: { message: 'ACCOUNT_DELETION_PENDING', code: '42501' } };
      if (v instanceof Error) return { data: null, error: { message: 'boom' } };
      return { data: v, error: null };
    }
    if (name === 'channel_binding_for') {
      if (bindingError && args.p_user === bindingError) throw new Error('binding down');
      return { data: bindings[args.p_user] ?? null, error: null };
    }
    return { data: null, error: { code: 'unexpected' } };
  });
  beforeEach(() => {
    rpc.mockReset(); sendTelegramMessage.mockReset(); sendTelegramMessage.mockResolvedValue({ ok: true });
    vi.stubEnv('CRON_SECRET', 'cron-secret'); vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('BRAIN_STALL_ALERT', ''); vi.stubEnv('BRAIN_SPEND_RECONCILE', '');
    vi.stubEnv('TELEGRAM_CHAT_ID', '99999');
    vi.useFakeTimers(); vi.setSystemTime(NOW);
  });

  it('alerts a granted user on their own binding with counts only', async () => {
    setup({ grants: [B], candidates: [B], results: { [B]: r({ unknown: 2, unknown_oldest_hours: 50 }) }, bindings: { [B]: BOUND(B) } });
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.spend).toEqual({ users: 1, candidates: 1, checked: 1, unknown_users: 1, alerted: 1, notified: 1, skipped_no_binding: 0, deleting: 0, failed: 0 });
    expect(rpc).toHaveBeenCalledWith('brain_spend_reconcile', { p_user: B });
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(sendTelegramMessage).toHaveBeenCalledWith('有 2 笔 Brain 分析费用预留超过 50 小时未结清，请检查 Brain 主机是否在线', { chatId: 'chat-bb' });
    expect(JSON.stringify(body)).not.toMatch(/bbbbbbbb|9f250d89/);
  });

  it('owner without a binding falls back to the env chat', async () => {
    setup({ results: { [OWNER]: r() } });
    expect((await (await GET(req())).json()).spend).toMatchObject({ notified: 1 });
    expect(sendTelegramMessage.mock.calls[0][1]).toEqual({ chatId: '99999' });
  });

  it('stays quiet under 48h or with no unknown reservations, but counts unknown users', async () => {
    setup({ grants: [OWNER, B], candidates: [OWNER, B], results: { [OWNER]: r({ unknown: 1, unknown_oldest_hours: 47 }) } });
    const { spend } = await (await GET(req())).json();
    expect(spend).toMatchObject({ checked: 2, unknown_users: 1, alerted: 0, notified: 0 });
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it('skips a non-owner without a verified binding and never sends them the env chat', async () => {
    setup({ grants: [B], candidates: [B], results: { [B]: r() } });
    const { spend } = await (await GET(req())).json();
    expect(spend).toMatchObject({ alerted: 1, notified: 0, skipped_no_binding: 1 });
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it('does not reconcile or alert users without the brain_machine grant', async () => {
    setup({ grants: [B], candidates: [B, C], results: { [C]: r() }, bindings: { [C]: BOUND(C) } });
    const { spend } = await (await GET(req())).json();
    expect(spend).toMatchObject({ users: 1, candidates: 2, checked: 1, alerted: 0 });
    expect(rpc.mock.calls.filter(c => c[0] === 'brain_spend_reconcile').map(c => c[1])).toEqual([{ p_user: B }]);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it('normalises candidates (case, duplicates, junk) before intersecting', async () => {
    setup({ grants: [B], candidates: [B.toUpperCase(), B, 'nope', 7, null], results: { [B]: r() }, bindings: { [B]: BOUND(B) } });
    const { spend } = await (await GET(req())).json();
    expect(spend).toMatchObject({ candidates: 1, checked: 1, notified: 1 });
    expect(rpc.mock.calls.filter(c => c[0] === 'brain_spend_reconcile')).toHaveLength(1);
  });

  it('counts a user under deletion separately, and one failure never stops the others', async () => {
    setup({ grants: [OWNER, B, C], candidates: [OWNER, B, C], results: { [OWNER]: 'deleting', [B]: new Error('x'), [C]: r() }, bindings: { [C]: BOUND(C) } });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).spend).toMatchObject({ checked: 1, deleting: 1, failed: 1, notified: 1 });
  });

  it('counts ok:false results and non-ok reconcile data as failures', async () => {
    setup({ results: { [OWNER]: { ok: false } } });
    expect((await (await GET(req())).json()).spend).toMatchObject({ checked: 0, failed: 1, notified: 0 });
  });

  it('Telegram failure or throw is counted, later users still processed, status unchanged', async () => {
    setup({ grants: [B, C, OWNER], candidates: [B, C, OWNER], results: { [B]: r(), [C]: r(), [OWNER]: r() }, bindings: { [B]: BOUND(B), [C]: BOUND(C) } });
    sendTelegramMessage.mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce(new Error('tg down')).mockResolvedValueOnce({ ok: true });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).spend).toMatchObject({ alerted: 3, notified: 1, failed: 2 });
  });

  it('a binding lookup that throws is a failure, not a 503', async () => {
    setup({ grants: [B, C], candidates: [B, C], results: { [B]: r(), [C]: r() }, bindings: { [C]: BOUND(C) }, bindingError: B });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).spend).toMatchObject({ failed: 1, notified: 1 });
  });

  it.each([['rpc error', new Error('x')], ['non-array', 'oops']])('candidate list unavailable (%s) -> spend.error, still 200', async (_, bad) => {
    setup({ candidates: bad instanceof Error ? bad : [] });
    if (!(bad instanceof Error)) rpc.mockImplementation(async (name, args) => (name === 'brain_spend_reconcile_users' ? { data: bad, error: null } : name === 'feature_grant_users' ? { data: args.p_feature === 'brain_machine' ? [{ user_id: OWNER }] : [], error: null } : { data: healthy, error: null }));
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.spend).toEqual({ error: 'spend_unavailable' });
  });

  it('BRAIN_SPEND_RECONCILE=off disables only this pass', async () => {
    vi.stubEnv('BRAIN_SPEND_RECONCILE', 'off');
    setup({ results: { [OWNER]: r() } });
    const body = await (await GET(req())).json();
    expect(body.spend).toEqual({ status: 'disabled' });
    expect(rpc.mock.calls.map(c => c[0])).not.toContain('brain_spend_reconcile_users');
  });

  it('a cloud-check 503 keeps its meaning and the spend pass still reports', async () => {
    setup({ results: { [OWNER]: r() } });
    const base = rpc.getMockImplementation();
    rpc.mockImplementation(async (name, args) => (name === 'brain_machine_health' ? { data: null, error: { code: 'x' } } : base(name, args)));
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect((await res.json()).spend).toMatchObject({ checked: 1, notified: 1 });
  });

  it('logs counts only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    setup({ grants: [B], candidates: [B], results: { [B]: r() }, bindings: { [B]: BOUND(B) } });
    await GET(req());
    const lines = log.mock.calls.map(c => c.join(' ')).filter(l => l.includes('spend'));
    log.mockRestore();
    expect(lines.length).toBe(1);
    expect(lines[0]).not.toMatch(/bbbbbbbb|chat-|Brain 分析/);
  });
});
