import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db;
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({
  getSupabase: () => db.sb,
}));

import { listGoals, rowToWireFormat, updateGoal } from '../app/api/lib/services/canonical-goals.js';

const OWNER = 'owner';
const VERSION = '2026-08-01T15:59:00.123456+00:00';
const PERSISTED_VERSION = '2026-08-01T16:01:00.654321+00:00';
const scope = { userId: OWNER, scopeReads: true };

function goal(id = 'rolling', patch = {}) {
  return {
    id, user_id: OWNER, title: `Goal ${id}`, column_name: 'tomorrow',
    updated_at: VERSION, created_at: '2026-07-01T00:00:00+00:00',
    done: false, done_at: null, archived: false, archived_at: null,
    status: 'in_progress', notes: 'Keep these notes', target_date: '2026-08-02',
    due_at: '2026-08-02T03:00:00+00:00', timezone: 'Asia/Shanghai',
    rollover_policy: 'automatic', priority_score: '7.5', priority_reason: 'Due soon',
    pinned_priority: false, parent_goal_id: 'parent',
    scheduled_at: '2026-08-02T01:00:00+00:00', start_at: '2026-08-02T02:00:00+00:00',
    end_at: '2026-08-02T03:00:00+00:00', notion_page_id: 'notion-page',
    ...patch,
  };
}

// Test-local stateful Supabase boundary: SELECT snapshots, filtered atomic UPDATE,
// simulated DB trigger, and fresh SELECT. No domain/service logic is mocked.
// Tokens use the same offset/format so exact comparison retains all microseconds.
function makeDatabase(initialRows, { beforeUpdate, errorFor, trigger = {} } = {}) {
  const rows = new Map(initialRows.map((row) => [row.id, structuredClone(row)]));
  const calls = [];
  const sb = {
    from(table) {
      expect(table).toBe('goals');
      const query = { operation: 'select', filters: [], selected: null, order: null };
      function execute(mode) {
        const phase = query.operation === 'update' ? 'update' : query.order ? 'list' : 'reread';
        calls.push({ ...structuredClone(query), phase, mode });
        const error = errorFor?.(phase, query, rows);
        if (error) return { data: null, error };
        if (phase === 'update') beforeUpdate?.(rows, query);
        let matched = [...rows.values()].filter((row) =>
          query.filters.every(([key, value]) => row[key] === value));
        if (query.order) {
          const { key, ascending } = query.order;
          matched.sort((a, b) => String(a[key]).localeCompare(String(b[key])) * (ascending ? 1 : -1));
        }
        if (phase === 'update') {
          matched = matched.map((row) => {
            const persisted = { ...row, ...query.patch, ...trigger, updated_at: PERSISTED_VERSION };
            rows.set(row.id, persisted);
            return persisted;
          });
          if (!query.selected) return { data: null, error: null };
        }
        if (mode === 'single' && matched.length !== 1) {
          return { data: null, error: { code: 'PGRST116', message: 'Expected one row' } };
        }
        if (mode === 'maybeSingle' && matched.length > 1) throw new Error('Multiple rows');
        const data = mode ? matched[0] ?? null : matched;
        return { data: structuredClone(data), error: null };
      }
      const builder = {
        select(columns) { query.selected = columns; return builder; },
        order(key, options) { query.order = { key, ...options }; return builder; },
        eq(key, value) { query.filters.push([key, value]); return builder; },
        update(patch) { query.operation = 'update'; query.patch = patch; return builder; },
        single() { return Promise.resolve().then(() => execute('single')); },
        maybeSingle() { return Promise.resolve().then(() => execute('maybeSingle')); },
        then(resolve, reject) { return Promise.resolve().then(() => execute()).then(resolve, reject); },
      };
      return builder;
    },
  };
  return { sb, rows, calls };
}

const updates = () => db.calls.filter((query) => query.phase === 'update');
const rereads = () => db.calls.filter((query) => query.phase === 'reread');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-08-01T16:01:00Z')); // August 2 in Shanghai
});
afterEach(() => vi.useRealTimers());

describe('listGoals rollover persistence', () => {
  it('returns persisted DTO fields and version in the original list position', async () => {
    const first = goal('first', { column_name: 'inbox', updated_at: '2026-08-01T16:00:00+00:00' });
    const last = goal('last', { rollover_policy: 'manual', updated_at: '2026-07-31T00:00:00+00:00' });
    db = makeDatabase([last, goal(), first], { trigger: { title: 'Persisted title', notes: 'Persisted note' } });

    const result = await listGoals(scope);

    expect(result.map((row) => row.id)).toEqual(['first', 'rolling', 'last']);
    expect(result).toEqual([first, db.rows.get('rolling'), last].map(rowToWireFormat));
    expect(result[1]).toMatchObject({ column: 'today', updatedAt: PERSISTED_VERSION, text: 'Persisted title', note: 'Persisted note' });
    expect(updates()).toHaveLength(1);
    expect(updates()[0]).toMatchObject({
      patch: { column_name: 'today' }, selected: '*', mode: 'maybeSingle',
      filters: [['id', 'rolling'], ['user_id', OWNER], ['updated_at', VERSION]],
    });
    expect(updates()[0].patch).toEqual({ column_name: 'today' });
    expect(rereads()).toHaveLength(0);
  });

  it('allows the next guarded board drag using the returned microsecond version', async () => {
    db = makeDatabase([goal()]);
    const [listed] = await listGoals(scope);
    const moved = await updateGoal(listed.id, { column: 'this_week', ifUnmodifiedSince: listed.updatedAt }, scope);
    expect(moved).toMatchObject({ column: 'this_week', rolloverPolicy: 'manual' });
    expect(updates()[1].filters).toContainEqual(['updated_at', PERSISTED_VERSION]);
  });

  it.each([
    VERSION, '2026-08-01T15:59:00.12345+00:00',
    '2026-08-01T23:59:00.123456+08:00', '2026-08-01T15:59:00Z',
  ])('passes the exact original version to CAS without normalization: %s', async (version) => {
    db = makeDatabase([goal('rolling', { updated_at: version })]);
    expect(await listGoals(scope)).toEqual([rowToWireFormat(db.rows.get('rolling'))]);
    expect(db.rows.get('rolling').column_name).toBe('today');
    expect(updates()[0].filters).toContainEqual(['updated_at', version]);
  });

  it.each([
    ['manual move', { column_name: 'next_month', rollover_policy: 'manual' }],
    ['completion', { done: true, done_at: '2026-08-02', status: 'done' }],
    ['metadata edit', { title: 'Edited elsewhere', notes: 'New note', priority_score: '99' }],
    ['one microsecond change', { updated_at: '2026-08-01T15:59:00.123457+00:00', notes: 'Same millisecond' }],
  ])('keeps a concurrent %s, re-reads all fields, and never retries rollover', async (_label, patch) => {
    const concurrent = goal('rolling', { updated_at: PERSISTED_VERSION, ...patch });
    const first = goal('first', { column_name: 'inbox', updated_at: '2026-08-01T16:00:00+00:00' });
    const last = goal('last', { rollover_policy: 'manual', updated_at: '2026-07-31T00:00:00+00:00' });
    db = makeDatabase([first, goal(), last], { beforeUpdate: (rows) => rows.set('rolling', concurrent) });

    const result = await listGoals(scope);

    expect(db.rows.get('rolling')).toEqual(concurrent);
    expect(result).toEqual([first, concurrent, last].map(rowToWireFormat));
    expect(updates()).toHaveLength(1);
    expect(updates()[0].filters).toContainEqual(['updated_at', VERSION]);
    expect(rereads()).toHaveLength(1);
    expect(rereads()[0]).toMatchObject({ selected: '*', mode: 'maybeSingle', filters: [['id', 'rolling'], ['user_id', OWNER]] });
  });

  it.each(['deleted', 'unowned'])('omits a %s rollover candidate after a zero-row update', async (change) => {
    const keep = goal('keep', { rollover_policy: 'pinned', updated_at: '2026-07-31T00:00:00+00:00' });
    db = makeDatabase([goal(), keep], {
      beforeUpdate: (rows) => change === 'deleted'
        ? rows.delete('rolling')
        : rows.set('rolling', goal('rolling', { user_id: 'other' })),
    });
    expect(await listGoals({ userId: OWNER, scopeReads: false })).toEqual([rowToWireFormat(keep)]);
    expect(updates()).toHaveLength(1);
    expect(rereads()).toHaveLength(1);
    expect(rereads()[0].filters).toEqual([['id', 'rolling'], ['user_id', OWNER]]);
  });

  it.each([true, false])('preserves scopeReads=%s list visibility but rolls only owned rows', async (scopeReads) => {
    const foreign = goal('foreign', { user_id: 'other', updated_at: '2026-08-01T16:00:00+00:00' });
    const unowned = goal('unowned', { user_id: null, updated_at: '2026-07-31T00:00:00+00:00' });
    db = makeDatabase([goal(), foreign, unowned]);
    const result = await listGoals({ userId: OWNER, scopeReads });
    expect(result).toEqual((scopeReads ? [db.rows.get('rolling')] : [foreign, db.rows.get('rolling'), unowned]).map(rowToWireFormat));
    expect(db.rows.get('foreign')).toEqual(foreign);
    expect(db.rows.get('unowned')).toEqual(unowned);
    expect(updates()).toHaveLength(1);
    expect(db.calls[0].filters).toEqual(scopeReads ? [['user_id', OWNER]] : []);
    expect(db.calls[0].order).toEqual({ key: 'updated_at', ascending: false });
  });

  it.each([{}, { scopeReads: true }, { scopeReads: false }])('does not roll or narrow reads without userId: %j', async (noUserScope) => {
    const rows = [goal(), goal('foreign', { user_id: 'other' })];
    db = makeDatabase(rows);
    expect(await listGoals(noUserScope)).toEqual(rows.map(rowToWireFormat));
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].filters).toEqual([]);
  });

  it.each([
    { rollover_policy: 'manual' }, { rollover_policy: 'pinned' }, { pinned_priority: true },
    { done: true }, { archived: true }, { status: 'blocked' }, { status: 'deferred' },
    { status: 'done' }, { status: 'archived' }, { status: 'cancelled' },
    { column_name: 'inbox' }, { column_name: 'today' }, { column_name: 'lifetime' },
    { target_date: '2026-08-03', updated_at: PERSISTED_VERSION },
  ])('leaves protected or not-yet-due rows unchanged: %j', async (patch) => {
    const row = goal('unchanged', patch);
    db = makeDatabase([row]);
    expect(await listGoals(scope)).toEqual([rowToWireFormat(row)]);
    expect(updates()).toHaveLength(0);
  });

  it.each([
    undefined, null, '', '   ', 'not-a-timestamp', 123456, {}, '2026-08-02',
    '2026-99-01T15:59:00.123456+00:00', 'infinity',
  ])('fails closed for invalid required updated_at: %j', async (version) => {
    db = makeDatabase([goal('invalid', { updated_at: version })]);
    await expect(listGoals(scope)).rejects.toThrow('supabase rollover: invalid updated_at');
    expect(updates()).toHaveLength(0);
    expect(db.rows.get('invalid').column_name).toBe('tomorrow');
  });

  it.each(['list', 'update', 'reread'])('propagates a genuine %s query error without a success list', async (phase) => {
    db = makeDatabase([goal()], {
      beforeUpdate: (rows) => rows.set('rolling', goal('rolling', { updated_at: PERSISTED_VERSION, notes: 'Concurrent' })),
      errorFor: (actualPhase) => actualPhase === phase ? { message: `${phase} unavailable`, code: 'XX000' } : null,
    });
    await expect(listGoals(scope)).rejects.toThrow(`${phase} unavailable`);
    expect(db.rows.get('rolling').column_name).toBe('tomorrow');
    expect(updates()).toHaveLength(phase === 'list' ? 0 : 1);
    expect(rereads()).toHaveLength(phase === 'reread' ? 1 : 0);
  });

  it('propagates a rejected query promise', async () => {
    db = makeDatabase([goal()], { beforeUpdate: () => { throw new Error('connection lost'); } });
    await expect(listGoals(scope)).rejects.toThrow('connection lost');
    expect(db.rows.get('rolling').column_name).toBe('tomorrow');
  });

  it('rejects a later failure without pretending to roll back an earlier committed rollover', async () => {
    db = makeDatabase([goal('first'), goal('second', { updated_at: '2026-07-31T00:00:00+00:00' })], {
      errorFor: (phase, query) => phase === 'update' && query.filters.some(([key, value]) => key === 'id' && value === 'second')
        ? { message: 'second write failed' } : null,
    });
    await expect(listGoals(scope)).rejects.toThrow('second write failed');
    expect(db.rows.get('first')).toMatchObject({ column_name: 'today', updated_at: PERSISTED_VERSION });
    expect(db.rows.get('second').column_name).toBe('tomorrow');
    expect(updates()).toHaveLength(2);
  });
});
