// __tests__/p0b2a-grant-routes.test.js — P0-b2-A (second-user design §3.2): the user routes that were
// owner-only behind privilegedAuth now take authenticatedUser + the §3.1 feature grant. Any signed-in
// user (or the owner's accepted integration credentials) with the grant is served their own data;
// without the grant the answer is 403 and the data layer is never reached; anonymous is 401 and a
// session/credential conflict is 409.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const B = '22222222-2222-4222-8222-222222222222';
const WS = '44444444-4444-4444-8444-444444444444';
// The member being enrolled by the members route; holds the workspaces grant unless a test says otherwise.
const M = '55555555-5555-4555-8555-555555555555';
// Test-only values generated here; never real credentials.
const INTEGRATION = 'synthetic-integration', INBOX = 'synthetic-inbox';

const state = vi.hoisted(() => ({ session: null, grants: new Set(), touched: [] }));

vi.mock('../lib/supabase/server.js', () => ({
  getServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: state.session ? { id: state.session } : null } }) } }),
}));
vi.mock('../app/api/lib/auth/principal-observation.js', () => ({ observePrincipal: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => {
  const builder = new Proxy({}, {
    get: (_t, prop) => prop === 'then' ? (r) => r({ data: [], count: 0, error: null }) : () => builder,
  });
  return {
    getSupabase: () => { state.touched.push(['getSupabase']); return { from: () => builder }; },
    getServiceSupabase: () => ({
      rpc: async (name, args) => name === 'has_feature'
        ? { data: state.grants.has(`${args.p_user}:${args.p_feature}`), error: null }
        : name.startsWith('resolve_') ? { data: { ok: false, code: 'NOT_FOUND' }, error: null } : { data: [], error: null },
    }),
    applyReadScope: (q, scope) => { state.touched.push(['applyReadScope', scope]); return q; },
    getUnreadStats: async (scope) => { state.touched.push(['getUnreadStats', scope]); return { unread: 0 }; },
  };
});
vi.mock('../app/api/lib/user-settings.js', () => ({ getUserTimezone: async () => 'Asia/Shanghai' }));
vi.mock('../app/api/lib/knowledge/search.js', () => {
  const hit = (mode) => async (q, scope) => { state.touched.push([mode, scope]); return { query: q, mode, hits: [] }; };
  return { searchGrains: hit('lexical'), searchGrainsVector: hit('vector'), searchGrainsHybrid: hit('hybrid') };
});
vi.mock('../app/api/lib/services/canonical-tasks.js', () => ({
  listTasks: async (_q, scope) => { state.touched.push(['listTasks', scope]); return []; },
  createTask: async (_b, scope) => { state.touched.push(['createTask', scope]); return { id: 'x' }; },
  updateTask: async (_id, _b, scope) => { state.touched.push(['updateTask', scope]); return { id: 'x' }; },
}));
vi.mock('../app/api/lib/services/canonical-goals.js', () => ({
  listGoals: async (scope) => { state.touched.push(['listGoals', scope]); return []; },
  createGoal: async () => ({}), updateGoal: async () => ({}),
}));
vi.mock('../app/api/lib/services/life-commands.js', () => ({
  executeLifeCommand: async (_c, deps) => { await deps.goalService.list(); return { ok: true }; },
}));
vi.mock('../app/api/lib/knowledge/workspace-store.js', () => ({
  ROLES: ['reader', 'writer', 'admin'],
  ensurePersonalWorkspace: async (scope) => { state.touched.push(['ensurePersonalWorkspace', scope]); },
  listWorkspaces: async (scope) => { state.touched.push(['listWorkspaces', scope]); return []; },
  createWorkspace: async (_i, scope) => { state.touched.push(['createWorkspace', scope]); return { id: WS }; },
  assignContentToWorkspace: async (_c, _w, scope) => { state.touched.push(['assignContentToWorkspace', scope]); return { ok: true }; },
  addMember: async (_w, _u, _r, scope) => { state.touched.push(['addMember', scope]); return { ok: true }; },
  workspaceSavedUrlIds: async (_w, scope) => { state.touched.push(['workspaceSavedUrlIds', scope]); return { member: true, savedUrlIds: ['s1'] }; },
}));
vi.mock('../app/api/lib/knowledge/canonical-store.js', () => ({ resolveOrCreateContentItem: async () => ({ id: 'ci' }) }));
vi.mock('../app/api/lib/brain-cloud/list-badges.js', () => ({ attachMachineBadges: async (rows) => rows }));

const list = await import('../app/api/knowledge-list/route.js');
const stats = await import('../app/api/knowledge-stats/route.js');
const search = await import('../app/api/knowledge/search/route.js');
const briefing = await import('../app/api/knowledge-briefing/route.js');
const tasks = await import('../app/api/life/tasks/route.js');
const priorities = await import('../app/api/life/priorities/route.js');
const commands = await import('../app/api/life/commands/route.js');
const workspaces = await import('../app/api/knowledge/workspaces/route.js');
const assign = await import('../app/api/knowledge/workspaces/assign/route.js');
const members = await import('../app/api/knowledge/workspaces/members/route.js');

function call(handler, { path, method = 'GET', auth, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = auth;
  return handler(new Request(`https://pa.example${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
}
const scopes = () => state.touched.filter(([, scope]) => scope).map(([, scope]) => scope);

const ROUTES = [
  ['knowledge-list GET', list.GET, 'knowledge_reader', { path: '/api/knowledge-list' }],
  ['knowledge-stats GET', stats.GET, 'knowledge_reader', { path: '/api/knowledge-stats' }],
  ['knowledge/search GET (lexical)', search.GET, 'knowledge_reader', { path: '/api/knowledge/search?q=x&mode=lexical' }],
  ['knowledge-briefing GET', briefing.GET, 'knowledge_reader', { path: '/api/knowledge-briefing?mode=evening' }],
  ['life/tasks GET', tasks.GET, 'life_completion', { path: '/api/life/tasks' }],
  ['life/tasks POST', tasks.POST, 'life_completion', { path: '/api/life/tasks', method: 'POST', body: { title: 't' } }],
  ['life/tasks PATCH', tasks.PATCH, 'life_completion', { path: '/api/life/tasks?id=t1', method: 'PATCH', body: { title: 't' } }],
  ['life/priorities GET', priorities.GET, 'life_completion', { path: '/api/life/priorities' }],
  ['life/commands POST', commands.POST, 'life_completion', { path: '/api/life/commands', method: 'POST', body: { source: 'web', action: 'query', resource: 'goal' } }],
  ['knowledge/workspaces GET', workspaces.GET, 'workspaces', { path: '/api/knowledge/workspaces' }],
  ['knowledge/workspaces POST', workspaces.POST, 'workspaces', { path: '/api/knowledge/workspaces', method: 'POST', body: { name: 'Team' } }],
  ['knowledge/workspaces/assign POST', assign.POST, 'workspaces', { path: '/api/knowledge/workspaces/assign', method: 'POST', body: { workspaceId: WS, contentItemId: 'ci' } }],
  ['knowledge/workspaces/members POST', members.POST, 'workspaces', { path: '/api/knowledge/workspaces/members', method: 'POST', body: { workspaceId: WS, userId: M, role: 'reader' } }],
];

beforeEach(() => {
  __resetFeatureCache();
  state.session = null; state.grants = new Set([`${M}:workspaces`]); state.touched.length = 0;
  for (const [k, v] of Object.entries({
    OWNER_USER_ID: OWNER, INTEGRATION_TOKEN: INTEGRATION, INBOX_TOKEN: INBOX, CRON_SECRET: '', LOCAL_FIRST_CANONICAL: 'enabled',
    KV_REST_API_URL: '', KV_REST_API_TOKEN: '', BRAIN_MACHINE_ENABLED: '', PA_BRIDGE_ENABLED: '',
  })) vi.stubEnv(k, v);
});
afterEach(() => vi.unstubAllEnvs());

describe.each(ROUTES)('%s', (_name, handler, feature, req) => {
  it('anonymous → 401, and the public inbox token is not a credential', async () => {
    expect((await call(handler, req)).status).toBe(401);
    expect((await call(handler, { ...req, auth: `Bearer ${INBOX}` })).status).toBe(401);
    expect(state.touched).toEqual([]);
  });

  it(`a signed-in user without the ${feature} grant → 403 and the data layer is never reached`, async () => {
    state.session = OWNER;
    const res = await call(handler, req);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Forbidden', code: 'FEATURE_NOT_GRANTED' });
    expect(state.touched).toEqual([]);
  });

  it(`a non-owner session with the ${feature} grant is served, scoped to that user`, async () => {
    state.session = B; state.grants.add(`${B}:${feature}`);
    const res = await call(handler, req);
    expect(res.status).toBeLessThan(300);
    expect(scopes().length).toBeGreaterThan(0);
    for (const scope of scopes()) expect(scope).toMatchObject({ userId: B });
  });

  it('the owner\'s private integration bearer (accepted before) still works with the owner\'s grant', async () => {
    state.grants.add(`${OWNER}:${feature}`);
    const res = await call(handler, { ...req, auth: `Bearer ${INTEGRATION}` });
    expect(res.status).toBeLessThan(300);
    for (const scope of scopes()) expect(scope).toMatchObject({ userId: OWNER });
  });

  it('a session and a credential naming different users → 409', async () => {
    state.session = B; state.grants.add(`${B}:${feature}`).add(`${OWNER}:${feature}`);
    const res = await call(handler, { ...req, auth: `Bearer ${INTEGRATION}` });
    expect(res.status).toBe(409);
    expect(state.touched).toEqual([]);
  });
});

describe('knowledge/search — semantic retrieval additionally requires semantic_search', () => {
  it('mode=vector without semantic_search → 403', async () => {
    state.session = B; state.grants.add(`${B}:knowledge_reader`);
    const res = await call(search.GET, { path: '/api/knowledge/search?q=x&mode=vector' });
    expect(res.status).toBe(403);
    expect(state.touched).toEqual([]);
  });
  it('hybrid (the default) without semantic_search degrades to lexical retrieval', async () => {
    state.session = B; state.grants.add(`${B}:knowledge_reader`);
    const res = await call(search.GET, { path: '/api/knowledge/search?q=x' });
    expect(res.status).toBe(200);
    expect((await res.json()).mode).toBe('lexical');
    expect(state.touched.map(([n]) => n)).toEqual(['lexical']);
  });
  it('with semantic_search, vector and hybrid run as requested, scoped to the user', async () => {
    state.session = B; state.grants.add(`${B}:knowledge_reader`).add(`${B}:semantic_search`);
    expect((await call(search.GET, { path: '/api/knowledge/search?q=x&mode=vector' })).status).toBe(200);
    expect((await call(search.GET, { path: '/api/knowledge/search?q=x' })).status).toBe(200);
    expect(state.touched).toEqual([['vector', { userId: B, scopeReads: true }], ['hybrid', { userId: B, scopeReads: true }]]);
  });
});

describe('knowledge-list — the workspace view needs the workspaces grant (§3.2)', () => {
  it('a reader without the workspaces grant gets an empty workspace view, never a membership lookup', async () => {
    state.session = B; state.grants.add(`${B}:knowledge_reader`);
    const res = await call(list.GET, { path: `/api/knowledge-list?workspace=${WS}` });
    expect(res.status).toBe(200);
    expect(state.touched.map(([n]) => n)).not.toContain('workspaceSavedUrlIds');
  });
  it('with the workspaces grant the membership lookup runs as the user', async () => {
    state.session = B; state.grants.add(`${B}:knowledge_reader`).add(`${B}:workspaces`);
    expect((await call(list.GET, { path: `/api/knowledge-list?workspace=${WS}` })).status).toBe(200);
    expect(state.touched).toContainEqual(['workspaceSavedUrlIds', { userId: B, scopeReads: true }]);
  });
});

describe('knowledge/workspaces/members — the enrolled member must hold the workspaces grant (DB fence 20261020110000)', () => {
  const enrol = (userId) => call(members.POST, { path: '/api/knowledge/workspaces/members', method: 'POST', body: { workspaceId: WS, userId, role: 'reader' } });
  it('a granted member is added', async () => {
    state.session = B; state.grants.add(`${B}:workspaces`);
    const res = await enrol(M);
    expect(res.status).toBe(201);
    expect(state.touched.map(([n]) => n)).toEqual(['addMember']);
  });
  it('an ungranted member → 403 member_not_granted and addMember is never called', async () => {
    state.session = B; state.grants = new Set([`${B}:workspaces`]);
    const res = await enrol(OWNER);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'member_not_granted' });
    expect(state.touched).toEqual([]);
  });
  it('a malformed member id fails closed (403) without a write', async () => {
    state.session = B; state.grants.add(`${B}:workspaces`);
    const res = await enrol('not-a-uuid');
    expect(res.status).toBe(403);
    expect(state.touched).toEqual([]);
  });
});
