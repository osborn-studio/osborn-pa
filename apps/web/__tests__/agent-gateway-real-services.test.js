// Agent gateway G-b: the real service layer under the gateway, against a query-logging Supabase fake.
//   zero-write (spec r7 P1, G4): the four read tools issue no INSERT / UPDATE / UPSERT / DELETE and never call listGoals
//   zero-LLM (G11): no embedding call, no network fetch, across all eleven tools
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { A, EVENT_ID, GOAL_ID, TOKEN_A, captureReply, eventWire, goalWire, principalA } from './helpers/agent-gateway-fixtures.js';

const h = vi.hoisted(() => {
  const state = { ops: [], rpcs: [], tables: {}, rpcReplies: {} };
  const builder = table => {
    const record = op => (...args) => { state.ops.push({ table, op, args }); return b; };
    const rows = () => state.tables[table] ?? [];
    const b = {
      select: record('select'), eq: record('eq'), in: record('in'), order: record('order'), limit: record('limit'), range: record('range'), gte: record('gte'), lte: record('lte'),
      insert: record('insert'), update: record('update'), upsert: record('upsert'), delete: record('delete'),
      maybeSingle: async () => { state.ops.push({ table, op: 'maybeSingle', args: [] }); return { data: rows()[0] ?? null, error: null }; },
      single: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve) => resolve({ data: rows(), error: null }),
    };
    return b;
  };
  const db = {
    from: table => builder(table),
    rpc: async (name, params) => {
      state.rpcs.push([name, params]);
      const reply = state.rpcReplies[name];
      return { data: typeof reply === 'function' ? reply(params) : reply ?? null, error: null };
    },
  };
  return { state, db, embedText: vi.fn(async () => { throw new Error('embedText must not be called'); }), fetchSpy: vi.fn(async () => { throw new Error('fetch must not be called'); }) };
});

vi.mock('../app/api/lib/knowledge/supabase.js', () => ({
  getSupabase: () => h.db, getServiceSupabase: () => h.db, applyReadScope: q => q, _resetClient: () => {},
}));
vi.mock('../app/api/lib/knowledge/embed.js', () => ({ embedText: h.embedText }));
vi.mock('../app/api/lib/services/canonical-goals.js', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, listGoals: vi.fn(actual.listGoals) };
});

import { invokeTool } from '../app/api/lib/agent-gateway/invoke.js';
import * as canonicalGoals from '../app/api/lib/services/canonical-goals.js';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';

const WRITE_OPS = ['insert', 'update', 'upsert', 'delete'];
const ARGS = {
  'pa.whoami': {},
  'pa.goals.list': {},
  'pa.goals.create': { text: 'g', idempotency_key: 'k' },
  'pa.goals.update': { goal_id: GOAL_ID, if_unmodified_since: '2026-10-22T08:15:30.123456Z', text: 'r', idempotency_key: 'k' },
  'pa.goals.complete': { goal_id: GOAL_ID, done: true, if_unmodified_since: '2026-10-22T08:15:30.123456Z', idempotency_key: 'k' },
  'pa.schedule.list': { date: '2026-10-24' },
  'pa.schedule.place': { goal_id: GOAL_ID, date: '2026-10-24', idempotency_key: 'k' },
  'pa.schedule.move': { event_id: EVENT_ID, if_unmodified_since: '2026-10-22T08:15:30.123456Z', date: '2026-10-25', idempotency_key: 'k' },
  'pa.priorities.today': {},
  'pa.knowledge.search': { q: 'gateway' },
  'pa.knowledge.save': { type: 'url', content: 'https://example.org/a', idempotency_key: 'k' },
};
const READ_TOOLS = ['pa.goals.list', 'pa.schedule.list', 'pa.priorities.today', 'pa.knowledge.search'];

// The wire rows of the service layer are database rows (snake_case); goalWire above is the mapped form.
const goalRow = (over = {}) => ({
  id: GOAL_ID, user_id: A, title: 'Ship the gateway', column_name: 'tomorrow', done: false, done_at: null, archived: false, archived_at: null, status: 'todo', notes: 'n',
  target_date: null, due_at: null, timezone: 'Asia/Shanghai', rollover_policy: 'automatic', priority_score: 2, priority_reason: null, pinned_priority: false,
  parent_goal_id: null, scheduled_at: null, start_at: null, end_at: null, created_at: '2026-10-01T00:00:00+00:00', updated_at: '2026-10-20T01:00:00.000000+00:00',
  notion_page_id: null, ...over,
});

beforeEach(() => {
  __resetFeatureCache();
  h.state.ops.length = 0; h.state.rpcs.length = 0;
  h.state.tables = {
    goals: [goalRow(), goalRow({ id: '00000000-0000-4000-8000-000000000002', title: 'Other', column_name: 'today' })],
    calendar_events: [{ id: EVENT_ID, user_id: A, title: 'Work', date: '2026-10-24', start_at: '2026-10-24T01:00:00+00:00', end_at: '2026-10-24T02:00:00+00:00', timezone: 'Asia/Shanghai',
      category: 'work', done: false, status: 'scheduled', created_at: '2026-10-22T00:00:00+00:00', updated_at: '2026-10-22T00:00:00.5+00:00' }],
    goal_event_links: [{ event_id: EVENT_ID, goal_id: GOAL_ID }],
    knowledge_capture_account: [{ capture_epoch: 1 }],
  };
  h.state.rpcReplies = {
    has_feature: true,
    agent_rate_take: { ok: true },
    agent_call_observe: { ok: true },
    search_grains: [{ grain_id: '99999999-9999-4999-8999-999999999999', content_item_id: '77777777-7777-4777-8777-777777777777', ordinal: 1, kind: 'claim', text: 'passage', rank: 0.3,
      item_title: 'Title', item_url: 'https://example.org/a', canonical_id: '88888888-8888-4888-8888-888888888888' }],
    agent_goal_create: { ok: true, goal: goalWire() }, agent_goal_update: { ok: true, goal: goalWire() }, agent_goal_complete: { ok: true, goal: goalWire(), synced_events: 0 },
    agent_goal_place: { ok: true, goal_id: GOAL_ID, event: eventWire(), link_id: '12121212-1212-4212-8212-121212121212', sync_completion: true },
    agent_event_move: { ok: true, event: eventWire() }, agent_capture: captureReply(),
  };
  vi.mocked(canonicalGoals.listGoals).mockClear();
  h.embedText.mockClear(); h.fetchSpy.mockClear();
  vi.stubGlobal('fetch', h.fetchSpy);
});

describe('read tools are write-free', () => {
  it.each(READ_TOOLS)('%s issues no INSERT/UPDATE/UPSERT/DELETE and never calls listGoals', async name => {
    const out = await invokeTool(principalA(), name, ARGS[name], { schedule: () => {} });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(h.state.ops.filter(o => WRITE_OPS.includes(o.op))).toEqual([]);
    expect(canonicalGoals.listGoals).not.toHaveBeenCalled();
    // The only RPCs a read tool may issue: the feature lookup, the rate counter, the lexical search.
    expect(h.state.rpcs.map(([n]) => n).filter(n => !['has_feature', 'agent_rate_take', 'search_grains'].includes(n))).toEqual([]);
  });

  it('goals.list on a goal that has rolled over still writes nothing: the move is virtual', async () => {
    const out = await invokeTool(principalA(), 'pa.goals.list', {}, { schedule: () => {}, now: () => new Date('2026-10-23T03:00:00Z') });
    const moved = out.result.goals.find(g => g.id === GOAL_ID);
    expect([moved.stored_horizon, moved.effective_horizon]).toEqual(['tomorrow', 'today']);
    expect(h.state.ops.filter(o => WRITE_OPS.includes(o.op))).toEqual([]);
  });

  it('scopes every goals / events / links query to the principal\'s user', async () => {
    await invokeTool(principalA(), 'pa.goals.list', {}, { schedule: () => {} });
    await invokeTool(principalA(), 'pa.schedule.list', { date: '2026-10-24' }, { schedule: () => {} });
    for (const table of ['goals', 'calendar_events', 'goal_event_links']) {
      const eqs = h.state.ops.filter(o => o.table === table && o.op === 'eq').map(o => o.args);
      expect(eqs, table).toContainEqual(['user_id', A]);
    }
    const search = h.state.rpcs.find(([n]) => n === 'search_grains');
    await invokeTool(principalA(), 'pa.knowledge.search', { q: 'x' }, { schedule: () => {} });
    expect(h.state.rpcs.find(([n]) => n === 'search_grains')[1].p_user_id).toBe(A);
    expect(search).toBeUndefined();
  });
});

describe('zero LLM, zero network (G11)', () => {
  it('no tool calls an embedding, a provider or the network', async () => {
    for (const [name, args] of Object.entries(ARGS)) {
      const out = await invokeTool(principalA(), name, args, { schedule: () => {} });
      expect([name, out.ok]).toEqual([name, true]);
    }
    expect(h.embedText).not.toHaveBeenCalled();
    expect(h.fetchSpy).not.toHaveBeenCalled();
  });
  it('the search is lexical: search_grains only, never the vector RPC', async () => {
    await invokeTool(principalA(), 'pa.knowledge.search', { q: 'x' }, { schedule: () => {} });
    expect(h.state.rpcs.map(([n]) => n)).toContain('search_grains');
    expect(h.state.rpcs.map(([n]) => n)).not.toContain('search_grains_vector');
  });
  it('the write tools reach the database only through their agent_* RPCs', async () => {
    for (const name of Object.keys(ARGS).filter(n => !READ_TOOLS.includes(n))) await invokeTool(principalA(), name, ARGS[name], { schedule: () => {} });
    expect(h.state.ops.filter(o => WRITE_OPS.includes(o.op))).toEqual([]);
    const called = h.state.rpcs.map(([n]) => n);
    for (const rpc of ['agent_goal_create', 'agent_goal_update', 'agent_goal_complete', 'agent_goal_place', 'agent_event_move', 'agent_capture']) expect(called).toContain(rpc);
  });
});

describe('knowledge.save envelope parity with saveLegacyCapture', () => {
  it('sends the same envelope and options a legacy save of the same payload would, with the agent channel', async () => {
    const { buildLegacyCaptureInput } = await import('../app/api/lib/knowledge/legacy-capture-adapter.js');
    const now = new Date('2026-10-23T03:00:00.000Z');
    const reference = await buildLegacyCaptureInput({ type: 'url', content: 'https://example.org/a', channel: 'agent', strategy: 'auto', extracted: { title: 'T' } },
      { db: h.db, userId: A, now: () => now, eventId: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    await invokeTool(principalA(), 'pa.knowledge.save', { type: 'url', content: 'https://example.org/a', title: 'T', idempotency_key: 'k' }, { schedule: () => {}, now: () => now });
    const sent = h.state.rpcs.find(([n]) => n === 'agent_capture')[1];
    expect({ ...sent.p_capture, client_event_uuid: 'same' }).toEqual({ ...reference.capture, client_event_uuid: 'same' });
    expect(sent.p_options).toEqual(reference.options);
    expect(sent.p_capture).toMatchObject({ type: 'url', channel: 'agent', capture_epoch: 1, intent: 'import', processing_mode: 'async', capture_timezone: 'UTC' });
  });
});
