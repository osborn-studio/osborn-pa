// __tests__/p0b2a-migrated-routes.test.js — P0-b2-A (second-user design §2 I1/I9, §3.2): every former
// caller of the owner fallback resolves through resolveUserOrReject. Each route answers an anonymous
// request with its 401 envelope, a session/credential conflict with 409, and keeps working for the
// browser session and for the credentials it accepted before — always scoped to the resolved user.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ROW = '33333333-3333-4333-8333-333333333333';
// Test-only values generated here; never real credentials.
const INTEGRATION = 'synthetic-integration', INBOX = 'synthetic-inbox', CRON = 'synthetic-cron';

const state = vi.hoisted(() => ({ session: null, eqCalls: [] }));
const svc = vi.hoisted(() => ({
  listScheduleItems: vi.fn(async () => []), createScheduleItem: vi.fn(async () => ({ id: 'x' })), updateScheduleItem: vi.fn(async () => ({ id: 'x' })),
  deleteScheduleItem: vi.fn(async () => ({})), getScheduleNotionPageId: vi.fn(async () => null), setScheduleNotionPageId: vi.fn(async () => {}),
  listGoals: vi.fn(async () => []), createGoal: vi.fn(async () => ({ id: 'x' })), updateGoal: vi.fn(async () => ({ id: 'x' })), setGoalNotionPageId: vi.fn(async () => {}),
  listEnergyEntries: vi.fn(async () => []), upsertEnergyEntry: vi.fn(async () => ({ id: 'x' })), deleteEnergyEntry: vi.fn(async () => ({ ok: true })),
  listReviews: vi.fn(async () => []), upsertReview: vi.fn(async () => ({ id: 'x' })),
  getWeeklyStats: vi.fn(async () => []), recordAudit: vi.fn(async () => {}),
}));

vi.mock('../lib/supabase/server.js', () => ({
  getServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: state.session ? { id: state.session } : null } }) } }),
}));
vi.mock('../app/api/lib/auth/principal-observation.js', () => ({ observePrincipal: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => {
  const builder = {
    select: () => builder, update: () => builder,
    eq: (col, val) => { state.eqCalls.push([col, val]); return builder; },
    maybeSingle: async () => ({ data: { id: ROW, notion_page_id: null, updated_at: '2026-10-01T00:00:00Z', notes: '' }, error: null }),
    single: async () => ({ data: { id: ROW, updated_at: '2026-10-02T00:00:00Z' }, error: null }),
    then: (r) => r({ data: [], error: null }),
  };
  // ownerAdmin (P0-b2-B) reads profiles.role through the service client: the owner is the admin, nobody else.
  const profiles = { id: null, select: () => profiles, eq: (col, val) => { if (col === 'id') profiles.id = val; return profiles; },
    maybeSingle: async () => ({ data: profiles.id === OWNER ? { role: 'admin' } : null, error: null }) };
  return {
    getSupabase: () => ({ from: () => builder }),
    getServiceSupabase: () => ({ rpc: async () => ({ data: { ok: false, code: 'NOT_FOUND' }, error: null }), from: (table) => (table === 'profiles' ? profiles : builder) }),
    getWeeklyStats: svc.getWeeklyStats,
  };
});
vi.mock('../app/api/lib/services/canonical-schedule.js', () => ({
  listScheduleItems: svc.listScheduleItems, createScheduleItem: svc.createScheduleItem, updateScheduleItem: svc.updateScheduleItem,
  deleteScheduleItem: svc.deleteScheduleItem, getScheduleNotionPageId: svc.getScheduleNotionPageId, setScheduleNotionPageId: svc.setScheduleNotionPageId,
}));
vi.mock('../app/api/lib/services/canonical-goals.js', () => ({
  listGoals: svc.listGoals, createGoal: svc.createGoal, updateGoal: svc.updateGoal, setGoalNotionPageId: svc.setGoalNotionPageId,
}));
vi.mock('../app/api/lib/services/energy.js', () => ({
  listEnergyEntries: svc.listEnergyEntries, upsertEnergyEntry: svc.upsertEnergyEntry, deleteEnergyEntry: svc.deleteEnergyEntry,
}));
vi.mock('../app/api/lib/services/reviews.js', () => ({ listReviews: svc.listReviews, upsertReview: svc.upsertReview }));
vi.mock('../app/api/lib/audit.js', () => ({ recordAudit: svc.recordAudit }));
vi.mock('../app/api/lib/channel-binding.js', () => ({ telegramDestination: async () => null }));

const schedule = await import('../app/api/notion-schedule/route.js');
const goals = await import('../app/api/notion-goals/route.js');
const lifeCalendar = await import('../app/api/life/calendar/route.js');
const lifeGoals = await import('../app/api/life/goals/route.js');
const lifeEnergy = await import('../app/api/life/energy/route.js');
const lifeReviews = await import('../app/api/life/reviews/route.js');
const digest = await import('../app/api/knowledge-digest/route.js');
const vault = await import('../app/api/sync/upsert-from-vault/route.js');

const BASE = 'https://pa.example';
function call(handler, { path, method = 'GET', auth, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = auth;
  return handler(new Request(`${BASE}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
}

const schedulePost = { title: 'Standup', date: '2026-10-20' };
const goalPost = { text: 'Ship P0-b2' };
const energyPost = { date: '2026-10-20', kind: 'energy', value: 3 };
const reviewPost = { period: 'day', periodStart: '2026-10-20', content: 'ok' };

// Every handler that used to call resolveUserIdOrOwner, with the service call that receives the user.
const HANDLERS = [
  ['notion-schedule GET', schedule.GET, { path: '/api/notion-schedule?date=2026-10-20' }, () => svc.listScheduleItems.mock.calls.at(-1)[1]],
  ['notion-schedule POST', schedule.POST, { path: '/api/notion-schedule', method: 'POST', body: schedulePost }, () => svc.createScheduleItem.mock.calls.at(-1)[1]],
  ['notion-schedule PATCH', schedule.PATCH, { path: `/api/notion-schedule?id=${ROW}`, method: 'PATCH', body: { title: 'x' } }, () => svc.updateScheduleItem.mock.calls.at(-1)[2]],
  ['notion-schedule DELETE', schedule.DELETE, { path: `/api/notion-schedule?id=${ROW}`, method: 'DELETE' }, () => svc.deleteScheduleItem.mock.calls.at(-1)[1]],
  ['notion-goals GET', goals.GET, { path: '/api/notion-goals' }, () => svc.listGoals.mock.calls.at(-1)[0]],
  ['notion-goals POST', goals.POST, { path: '/api/notion-goals', method: 'POST', body: goalPost }, () => svc.createGoal.mock.calls.at(-1)[1]],
  ['notion-goals PATCH', goals.PATCH, { path: `/api/notion-goals?id=${ROW}`, method: 'PATCH', body: { text: 'x' } }, () => svc.updateGoal.mock.calls.at(-1)[2]],
  ['life/calendar GET', lifeCalendar.GET, { path: '/api/life/calendar?date=2026-10-20' }, () => svc.listScheduleItems.mock.calls.at(-1)[1]],
  ['life/calendar POST', lifeCalendar.POST, { path: '/api/life/calendar', method: 'POST', body: schedulePost }, () => svc.createScheduleItem.mock.calls.at(-1)[1]],
  ['life/calendar PATCH', lifeCalendar.PATCH, { path: `/api/life/calendar?id=${ROW}`, method: 'PATCH', body: { title: 'x' } }, () => svc.updateScheduleItem.mock.calls.at(-1)[2]],
  ['life/goals GET', lifeGoals.GET, { path: '/api/life/goals' }, () => svc.listGoals.mock.calls.at(-1)[0]],
  ['life/goals POST', lifeGoals.POST, { path: '/api/life/goals', method: 'POST', body: goalPost }, () => svc.createGoal.mock.calls.at(-1)[1]],
  ['life/goals PATCH', lifeGoals.PATCH, { path: `/api/life/goals?id=${ROW}`, method: 'PATCH', body: { text: 'x' } }, () => svc.updateGoal.mock.calls.at(-1)[2]],
  ['life/energy GET', lifeEnergy.GET, { path: '/api/life/energy?date=2026-10-20' }, () => svc.listEnergyEntries.mock.calls.at(-1)[1]],
  ['life/energy POST', lifeEnergy.POST, { path: '/api/life/energy', method: 'POST', body: energyPost }, () => svc.upsertEnergyEntry.mock.calls.at(-1)[1]],
  ['life/energy DELETE', lifeEnergy.DELETE, { path: `/api/life/energy?id=${ROW}`, method: 'DELETE' }, () => svc.deleteEnergyEntry.mock.calls.at(-1)[1]],
  ['life/reviews GET', lifeReviews.GET, { path: '/api/life/reviews' }, () => svc.listReviews.mock.calls.at(-1)[1]],
  ['life/reviews POST', lifeReviews.POST, { path: '/api/life/reviews', method: 'POST', body: reviewPost }, () => svc.upsertReview.mock.calls.at(-1)[1]],
];

beforeEach(() => {
  vi.clearAllMocks();
  state.session = null; state.eqCalls.length = 0;
  for (const [k, v] of Object.entries({
    OWNER_USER_ID: OWNER, INTEGRATION_TOKEN: INTEGRATION, INBOX_TOKEN: INBOX, CRON_SECRET: CRON, MULTI_TENANT_READS: '',
    LOCAL_FIRST_CANONICAL: 'enabled', FEATURE_PHASE_F_VAULT_REVERSE: 'enabled', TELEGRAM_BOT_TOKEN: '',
  })) vi.stubEnv(k, v);
});
afterEach(() => vi.unstubAllEnvs());

describe.each(HANDLERS)('%s', (_name, handler, req, scopeOf) => {
  it('anonymous → 401 and the data layer is never reached', async () => {
    const res = await call(handler, req);
    expect(res.status).toBe(401);
    expect(scopeOf).toThrow(); // no service call was recorded
  });

  it('the owner\'s browser session still works, scoped to the owner', async () => {
    state.session = OWNER;
    const res = await call(handler, req);
    expect(res.status).toBeLessThan(300);
    expect(scopeOf()).toMatchObject({ userId: OWNER });
  });

  it('the private integration bearer it accepted before still works, as the owner', async () => {
    const res = await call(handler, { ...req, auth: `Bearer ${INTEGRATION}` });
    expect(res.status).toBeLessThan(300);
    expect(scopeOf()).toMatchObject({ userId: OWNER });
  });

  it('a session and a credential naming different users → 409, never the owner', async () => {
    state.session = OTHER;
    const res = await call(handler, { ...req, auth: `Bearer ${INTEGRATION}` });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Principal conflict', code: 'PRINCIPAL_CONFLICT' });
    expect(scopeOf).toThrow();
  });
});

describe('scoped reads with a resolved user (MULTI_TENANT_READS retired)', () => {
  it('canonical schedule/goal reads scope by the user whatever the old env flag says', async () => {
    vi.stubEnv('MULTI_TENANT_READS', 'off');
    state.session = OWNER;
    await call(lifeCalendar.GET, { path: '/api/life/calendar' });
    expect(svc.listScheduleItems.mock.calls.at(-1)[1]).toEqual({ userId: OWNER, scopeReads: true });
    await call(goals.GET, { path: '/api/notion-goals' });
    expect(svc.listGoals.mock.calls.at(-1)[0]).toEqual({ userId: OWNER, scopeReads: true });
  });
});

describe('knowledge-digest (cron)', () => {
  const path = '/api/knowledge-digest';
  it('anonymous → 401', async () => {
    expect((await call(digest.GET, { path })).status).toBe(401);
    expect(svc.getWeeklyStats).not.toHaveBeenCalled();
  });
  it('Vercel cron (Authorization: Bearer CRON_SECRET) resolves the owner without any fallback', async () => {
    const res = await call(digest.GET, { path, auth: `Bearer ${CRON}` });
    expect(res.status).toBe(200);
    expect(svc.getWeeklyStats).toHaveBeenCalledWith({ userId: OWNER, scopeReads: true });
  });
  it('?secret=CRON_SECRET and the private integration bearer keep working as the owner', async () => {
    expect((await call(digest.GET, { path: `${path}?secret=${CRON}` })).status).toBe(200);
    expect((await call(digest.GET, { path, auth: `Bearer ${INTEGRATION}` })).status).toBe(200);
    expect(svc.getWeeklyStats.mock.calls).toEqual([[{ userId: OWNER, scopeReads: true }], [{ userId: OWNER, scopeReads: true }]]);
  });
  it('a non-owner session beside the cron secret → 409', async () => {
    state.session = OTHER;
    const res = await call(digest.GET, { path, auth: `Bearer ${CRON}` });
    expect(res.status).toBe(409);
    expect(svc.getWeeklyStats).not.toHaveBeenCalled();
  });
});

describe('sync/upsert-from-vault (inbox bearer, feature-flagged)', () => {
  const req = { path: '/api/sync/upsert-from-vault', method: 'POST', body: { entity: 'goal', ref_id: ROW, changes: { notes: 'n' } } };
  it('anonymous → 401', async () => {
    expect((await call(vault.POST, req)).status).toBe(401);
    expect(state.eqCalls).toEqual([]);
  });
  it('the inbox bearer it accepted before still works and the read is always scoped to the owner', async () => {
    vi.stubEnv('MULTI_TENANT_READS', '');
    const res = await call(vault.POST, { ...req, auth: `Bearer ${INBOX}` });
    expect(res.status).toBe(200);
    expect(state.eqCalls.filter(([col]) => col === 'user_id')).toEqual([['user_id', OWNER], ['user_id', OWNER]]); // read and write
  });
  it('a non-owner session beside the inbox bearer → 409 and nothing is read', async () => {
    state.session = OTHER;
    const res = await call(vault.POST, { ...req, auth: `Bearer ${INBOX}` });
    expect(res.status).toBe(409);
    expect(state.eqCalls).toEqual([]);
  });
});

describe('retired names are gone from the app', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const files = (dir) => readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(m?js|jsx|ts|tsx)$/.test(name) ? [p] : [];
  });
  it('no file in app/, lib/ or components/ mentions resolveUserIdOrOwner, owner_fallback or MULTI_TENANT_READS', () => {
    const hits = ['app', 'lib', 'components'].flatMap((d) => files(join(root, d)))
      .filter((f) => /resolveUserIdOrOwner|owner_fallback|MULTI_TENANT_READS/.test(readFileSync(f, 'utf8')));
    expect(hits.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});
