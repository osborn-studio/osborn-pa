// The existing-code changes G-b makes for the gateway: each is additive and keeps its previous behaviour.
import { describe, expect, it, vi } from 'vitest';
import { resolveMorningPriorities } from '@osborn-pa/domain';
import { createKnowledgeSavePayload, KNOWLEDGE_CHANNELS } from '@osborn-pa/sdk';
import { buildLegacyCaptureInput, saveLegacyCapture } from '../app/api/lib/knowledge/legacy-capture-adapter.js';
import { getApiTokenLabel } from '../app/api/lib/auth/api-token.js';
import { A, B, GOAL_ID, TOKEN_A } from './helpers/agent-gateway-fixtures.js';

// ── listGoalsReadOnly ───────────────────────────────────────────────────────────────────────────────────────────────────
let fake;
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: () => fake.sb, getServiceSupabase: () => fake.sb }));
const makeFake = (rows = [], error = null) => {
  const calls = { from: [], ops: [] };
  const builder = {};
  for (const op of ['select', 'eq', 'in', 'order', 'limit', 'range', 'insert', 'update', 'upsert', 'delete']) builder[op] = (...args) => { calls.ops.push([op, ...args]); return builder; };
  builder.then = resolve => resolve({ data: error ? null : rows, error });
  return { sb: { from: table => { calls.from.push(table); return builder; } }, calls };
};
const row = (over = {}) => ({ id: GOAL_ID, user_id: A, title: 't', column_name: 'tomorrow', status: 'todo', done: false, rollover_policy: 'automatic', created_at: '2026-10-01T00:00:00+00:00', updated_at: '2026-10-20T01:00:00.000000+00:00', ...over });

describe('listGoalsReadOnly', () => {
  it('is a single SELECT scoped to the user, newest first: no insert / update / upsert / delete, no rollover', async () => {
    const { listGoalsReadOnly } = await import('../app/api/lib/services/canonical-goals.js');
    fake = makeFake([row({ column_name: 'tomorrow' }), row({ id: 'g2', column_name: 'next_week' })]);
    const goals = await listGoalsReadOnly({ userId: A, scopeReads: true });
    expect(fake.calls.from).toEqual(['goals']);
    expect(fake.calls.ops).toEqual([['select', '*', { count: 'exact' }], ['eq', 'user_id', A], ['order', 'updated_at', { ascending: false }], ['order', 'id', { ascending: true }], ['range', 0, 999]]);
    expect(goals.map(g => [g.id, g.column])).toEqual([[GOAL_ID, 'tomorrow'], ['g2', 'next_week']]); // overdue rollovers are NOT persisted or applied
    expect(goals[0]).toMatchObject({ text: 't', updatedAt: '2026-10-20T01:00:00.000000+00:00', status: 'todo' }); // rowToWireFormat
  });
  it('applies an optional row cap', async () => {
    const { listGoalsReadOnly } = await import('../app/api/lib/services/canonical-goals.js');
    fake = makeFake([row()]);
    await listGoalsReadOnly({ userId: A, scopeReads: true }, { limit: 11 });
    expect(fake.calls.ops).toContainEqual(['range', 0, 10]);
  });
  it('pages past the server row cap until the limit or the end (PostgREST max-rows)', async () => {
    const { listGoalsReadOnly } = await import('../app/api/lib/services/canonical-goals.js');
    const all = Array.from({ length: 2500 }, (_, i) => row({ id: `g${String(i).padStart(5, '0')}` }));
    const requests = [];
    const serverCap = 1000;
    const paged = { sb: { from: () => {
      let range = [0, 0]; let counted = false;
      const b = { select: (_c, opts) => { counted = Boolean(opts?.count); return b; }, eq: () => b, order: () => b, range: (from, to) => { range = [from, to]; requests.push([from, to]); return b; },
        then: resolve => resolve({ data: all.slice(range[0], Math.min(range[1] + 1, range[0] + serverCap)), error: null, count: counted ? all.length : null }) };
      return b;
    } } };
    fake = paged;
    expect(await listGoalsReadOnly({ userId: A }, { limit: 2001 })).toHaveLength(2001);
    expect(requests).toEqual([[0, 999], [1000, 1999], [2000, 2000]]);
    requests.length = 0;
    expect(await listGoalsReadOnly({ userId: A })).toHaveLength(2500);
    expect(requests).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    requests.length = 0;
    expect(await listGoalsReadOnly({ userId: A }, { limit: 30 })).toHaveLength(30);
    expect(requests).toEqual([[0, 29]]);
  });
  it('without a reported total a short page ends the read', async () => {
    const { listGoalsReadOnly } = await import('../app/api/lib/services/canonical-goals.js');
    fake = makeFake([row(), row({ id: 'g2' })]);
    expect(await listGoalsReadOnly({ userId: A })).toHaveLength(2);
    expect(fake.calls.ops.filter(o => o[0] === 'range')).toHaveLength(1);
  });
  it('has no unscoped mode and drops rows of other users defensively', async () => {
    const { listGoalsReadOnly } = await import('../app/api/lib/services/canonical-goals.js');
    fake = makeFake([row(), row({ id: 'other', user_id: B })]);
    await expect(listGoalsReadOnly({})).rejects.toThrow(/userId required/);
    await expect(listGoalsReadOnly()).rejects.toThrow(/userId required/);
    expect((await listGoalsReadOnly({ userId: A })).map(g => g.id)).toEqual([GOAL_ID]);
  });
  it('surfaces a database error', async () => {
    const { listGoalsReadOnly } = await import('../app/api/lib/services/canonical-goals.js');
    fake = makeFake([], { message: 'boom' });
    await expect(listGoalsReadOnly({ userId: A })).rejects.toThrow(/supabase: boom/);
  });
  it('listGoals still persists the rollover with its CAS update (page behaviour unchanged)', async () => {
    const { listGoals } = await import('../app/api/lib/services/canonical-goals.js');
    // a tiny stateful fake: the SELECT returns the row, the CAS update returns the moved row
    const ops = [];
    const sb = { from: () => {
      const b = {};
      for (const op of ['select', 'eq', 'order']) b[op] = (...a) => { ops.push([op, ...a]); return b; };
      b.update = (...a) => { ops.push(['update', ...a]); return b; };
      b.maybeSingle = async () => ({ data: row({ column_name: 'today' }), error: null });
      b.then = resolve => resolve({ data: [row({ updated_at: '2020-01-01T00:00:00.000000+00:00' })], error: null });
      return b;
    } };
    fake = { sb };
    const out = await listGoals({ userId: A, scopeReads: true });
    expect(ops.some(o => o[0] === 'update' && o[1].column_name === 'today')).toBe(true);
    expect(out[0].column).toBe('today');
  });
});

describe('listGoalIdsForEvents', () => {
  it('maps events to goals for the user\'s own scheduled_for links, in chunks, read-only', async () => {
    const { listGoalIdsForEvents } = await import('../app/api/lib/services/canonical-life-links.js');
    fake = makeFake([{ event_id: 'e1', goal_id: 'g1' }, { event_id: 'e1', goal_id: 'g9' }, { event_id: 'e2', goal_id: 'g2' }]);
    const map = await listGoalIdsForEvents(['e1', 'e2', 'e1'], { userId: A });
    expect([...map]).toEqual([['e1', 'g1'], ['e2', 'g2']]);
    expect(fake.calls.from).toEqual(['goal_event_links']);
    expect(fake.calls.ops).toEqual(expect.arrayContaining([['eq', 'user_id', A], ['eq', 'link_type', 'scheduled_for'], ['in', 'event_id', ['e1', 'e2']]]));
    expect(fake.calls.ops.filter(o => ['insert', 'update', 'upsert', 'delete'].includes(o[0]))).toEqual([]);
    fake = makeFake([]);
    expect((await listGoalIdsForEvents([], { userId: A })).size).toBe(0);
    expect(fake.calls.from).toEqual([]);
    await expect(listGoalIdsForEvents(['e1'], {})).rejects.toThrow(/userId required/);
  });
});

// ── resolveMorningPriorities limit ──────────────────────────────────────────────────────────────────────────────────────
describe('resolveMorningPriorities options.limit', () => {
  const goals = Array.from({ length: 8 }, (_, i) => ({ id: `g${i}`, text: `g${i}`, column: 'today', status: 'todo', priorityScore: i, createdAt: `2026-10-0${i + 1}T00:00:00Z` }));
  const opts = { timezone: 'Asia/Shanghai', now: new Date('2026-10-23T03:00:00Z') };
  it('defaults to 3: existing callers are unchanged', () => {
    expect(resolveMorningPriorities(goals, opts).map(g => g.id)).toEqual(['g7', 'g6', 'g5']);
    expect(resolveMorningPriorities(goals).length).toBe(3);
  });
  it('honours a positive integer limit', () => {
    expect(resolveMorningPriorities(goals, { ...opts, limit: 5 }).map(g => g.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(resolveMorningPriorities(goals, { ...opts, limit: 8 })).toHaveLength(8);
    expect(resolveMorningPriorities(goals, { ...opts, limit: 99 })).toHaveLength(8);
  });
  it.each([0, -1, 2.5, '5', null, NaN])('ignores an invalid limit (%s) and keeps 3', limit => {
    expect(resolveMorningPriorities(goals, { ...opts, limit })).toHaveLength(3);
  });
});

// ── buildLegacyCaptureInput ─────────────────────────────────────────────────────────────────────────────────────────────
describe('buildLegacyCaptureInput', () => {
  const db = (epoch = 7) => {
    const query = { select: vi.fn(() => query), eq: vi.fn(() => query), maybeSingle: vi.fn(async () => ({ data: { capture_epoch: epoch }, error: null })) };
    return { from: vi.fn(() => query), rpc: vi.fn(async () => ({ data: { ok: true, status: 'queued', canonical: { id: A, content_item_id: A } }, error: null })), query };
  };
  const NOW = new Date('2026-10-23T03:00:00.000Z');
  const EVENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const payload = { type: 'url', content: 'https://example.org/article', channel: 'agent', strategy: 'auto', extracted: { title: 'Hello' } };

  it('returns the envelope and options saveLegacyCapture sends to knowledge_capture_legacy (parity)', async () => {
    const d = db();
    const built = await buildLegacyCaptureInput(payload, { db: d, userId: A, now: () => NOW, eventId: () => EVENT });
    expect(built.failure).toBeUndefined();
    const d2 = db();
    await saveLegacyCapture(payload, { db: d2, userId: A, now: () => NOW, eventId: () => EVENT });
    const [name, sent] = d2.rpc.mock.calls[0];
    expect(name).toBe('knowledge_capture_legacy');
    expect(built.capture).toEqual(sent.p_capture);
    expect(built.options).toEqual(sent.p_options);
    expect(built.options).toEqual({ strategy: 'auto', title: 'Hello', external: null });
    expect(built.capture).toMatchObject({ channel: 'agent', capture_epoch: 7, client_event_uuid: EVENT, intent: 'import', processing_mode: 'async', type: 'url' });
    expect(d.rpc).not.toHaveBeenCalled(); // building writes nothing
  });
  it('reads the epoch with the user scope and nothing else', async () => {
    const d = db();
    await buildLegacyCaptureInput({ type: 'text', content: 'a note', channel: 'agent' }, { db: d, userId: A });
    expect(d.from.mock.calls).toEqual([['knowledge_capture_account']]);
    expect(d.query.eq).toHaveBeenCalledWith('user_id', A);
  });
  it.each([
    [{ type: 'file', content: 'x' }, 'INVALID_CAPTURE'],
    [{ type: 'url', content: '   ' }, 'INVALID_CAPTURE'],
    [{ type: 'url', content: 'https://example.org', extracted: { title: 'x'.repeat(1025) } }, 'INVALID_LEGACY_OPTIONS'],
    [{ type: 'url', content: 'http://localhost/admin' }, undefined],
    [{ type: 'url', content: 'https://example.org', strategy: 'obliterate' }, undefined],
  ])('returns a failure result for %j without touching the database', async (bad, code) => {
    const d = db();
    const built = await buildLegacyCaptureInput(bad, { db: d, userId: A });
    expect(built.failure).toMatchObject({ statusCode: 400, ...(code ? { code } : {}) });
    expect(built.capture).toBeUndefined();
    expect(d.from).not.toHaveBeenCalled();
  });
  it('throws what saveLegacyCapture used to catch (epoch read failure), so each caller owns the mapping', async () => {
    const d = db();
    d.query.maybeSingle.mockResolvedValue({ data: null, error: { message: 'x' } });
    await expect(buildLegacyCaptureInput(payload, { db: d, userId: A })).rejects.toMatchObject({ code: 'CAPTURE_METADATA_FAILED' });
    expect(await saveLegacyCapture(payload, { db: d, userId: A })).toMatchObject({ error: 'CAPTURE_UNAVAILABLE', statusCode: 503 });
  });
});

describe('agent channel and token label', () => {
  it('the sdk accepts the agent channel (additively) and still rejects unknown ones', () => {
    expect(KNOWLEDGE_CHANNELS).toEqual(expect.arrayContaining(['telegram', 'chrome_clipper', 'agent']));
    expect(createKnowledgeSavePayload({ type: 'text', content: 'x', channel: 'agent' }).channel).toBe('agent');
    expect(() => createKnowledgeSavePayload({ type: 'text', content: 'x', channel: 'carrier-pigeon' })).toThrow();
  });
  it('getApiTokenLabel reads the user\'s own token only and never throws', async () => {
    const query = { select: vi.fn(() => query), eq: vi.fn(() => query), maybeSingle: vi.fn(async () => ({ data: { label: 'Claude Code', name: 'agent' }, error: null })) };
    const db = { from: vi.fn(() => query) };
    expect(await getApiTokenLabel(db, { userId: A, tokenId: TOKEN_A })).toBe('Claude Code');
    expect(query.eq.mock.calls).toEqual([['id', TOKEN_A], ['user_id', A]]);
    expect(await getApiTokenLabel(db, { userId: 'nope', tokenId: TOKEN_A })).toBeNull();
    expect(await getApiTokenLabel({ from: () => { throw new Error('x'); } }, { userId: A, tokenId: TOKEN_A })).toBeNull();
    query.maybeSingle.mockResolvedValue({ data: { label: null, name: 'legacy name' }, error: null });
    expect(await getApiTokenLabel(db, { userId: A, tokenId: TOKEN_A })).toBe('legacy name');
  });
});

describe('gateway deps stay equivalent to the session-side helpers they mirror', () => {
  it('buildScope is resolve-user.js buildScope', async () => {
    const { resolveDeps } = await import('../app/api/lib/agent-gateway/deps.js');
    const { buildScope } = await import('../app/api/lib/auth/resolve-user.js');
    for (const input of [{ userId: A }, { userId: null }, {}, undefined]) expect(resolveDeps().buildScope(input)).toEqual(buildScope(input));
  });
  it('userHasFeature answers like route-auth.js userHasFeature, and closed on error', async () => {
    const { resolveDeps } = await import('../app/api/lib/agent-gateway/deps.js');
    const { userHasFeature } = await import('../app/api/lib/auth/route-auth.js');
    const { __resetFeatureCache } = await import('../app/api/lib/auth/feature-grant.js');
    const getDb = answer => () => ({ rpc: async () => answer });
    for (const answer of [{ data: true, error: null }, { data: false, error: null }, { data: null, error: { message: 'x' } }, { data: 'yes', error: null }]) {
      __resetFeatureCache();
      const mine = await resolveDeps().userHasFeature(A, 'life_completion', { getDb: getDb(answer) });
      __resetFeatureCache();
      expect(mine).toBe(await userHasFeature(A, 'life_completion', { getDb: getDb(answer) }));
    }
    __resetFeatureCache();
    expect(await resolveDeps().userHasFeature(A, 'life_completion', { getDb: () => { throw new Error('no env'); } })).toBe(false);
  });
});
