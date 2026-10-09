// __tests__/canonical-schedule-scope.test.js
// Phase 3 (design doc 37, blueprint v2 Phase 1) — verify the schedule service
// honours the optional { userId, scopeReads } scope, mirroring
// canonical-goals-scope.test.js: writes stamp user_id; reads + targeted
// updates/deletes add .eq('user_id') ONLY when scopeReads is true.

import { describe, it, expect, vi, beforeEach } from 'vitest';

function makeFakeSupabase(rows = []) {
  const calls = { from: [], eq: [], insertPayload: null, updatePayload: null, deleted: false };
  const builder = {
    select() { return builder; },
    order() { return builder; },
    gte() { return builder; },
    lte() { return builder; },
    insert(payload) { calls.insertPayload = payload; return builder; },
    update(payload) { calls.updatePayload = payload; return builder; },
    delete() { calls.deleted = true; return builder; },
    eq(col, val) { calls.eq.push([col, val]); return builder; },
    single() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
    maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
    then(resolve) { return resolve({ data: rows, error: null }); },
  };
  const sb = { from(t) { calls.from.push(t); return builder; } };
  return { sb, calls };
}

let fake;
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({
  getSupabase: () => fake.sb,
}));

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const ROW = { id: 'e1', title: 't', date: '2026-07-03', status: 'scheduled' };
let listScheduleItems, createScheduleItem, updateScheduleItem, deleteScheduleItem;

beforeEach(async () => {
  ({ listScheduleItems, createScheduleItem, updateScheduleItem, deleteScheduleItem } =
    await import('../app/api/lib/services/canonical-schedule.js'));
});

describe('listScheduleItems scope', () => {
  it('no scope → no user_id filter (today behaviour)', async () => {
    fake = makeFakeSupabase([ROW]);
    await listScheduleItems({ date: '2026-07-03' });
    expect(fake.calls.eq).toEqual([['date', '2026-07-03']]);
  });

  it('scopeReads + userId → filters by user_id', async () => {
    fake = makeFakeSupabase([ROW]);
    await listScheduleItems({}, { userId: OWNER, scopeReads: true });
    expect(fake.calls.eq).toContainEqual(['user_id', OWNER]);
  });

  it('userId without scopeReads → NO filter (dark-launch)', async () => {
    fake = makeFakeSupabase([]);
    await listScheduleItems({}, { userId: OWNER, scopeReads: false });
    expect(fake.calls.eq).toEqual([]);
  });
});

describe('createScheduleItem scope', () => {
  it('stamps user_id on insert when provided', async () => {
    fake = makeFakeSupabase([ROW]);
    await createScheduleItem({ title: 't', date: '2026-07-03' }, { userId: OWNER });
    expect(fake.calls.insertPayload.user_id).toBe(OWNER);
  });

  it('fails closed without a user instead of leaning on the column default (P0-a3)', async () => {
    fake = makeFakeSupabase([ROW]);
    await expect(createScheduleItem({ title: 't', date: '2026-07-03' })).rejects.toMatchObject({ code: 'USER_REQUIRED', statusCode: 401 });
    expect(fake.calls.insertPayload).toBeNull();
  });
});

describe('updateScheduleItem scope', () => {
  it('scopeReads + userId → WHERE includes user_id', async () => {
    fake = makeFakeSupabase([ROW]);
    await updateScheduleItem('e1', { title: 'x' }, { userId: OWNER, scopeReads: true });
    expect(fake.calls.eq).toContainEqual(['id', 'e1']);
    expect(fake.calls.eq).toContainEqual(['user_id', OWNER]);
  });

  it('no scope → WHERE id only (today behaviour)', async () => {
    fake = makeFakeSupabase([ROW]);
    await updateScheduleItem('e1', { title: 'x' });
    expect(fake.calls.eq).toEqual([['id', 'e1']]);
  });
});

describe('deleteScheduleItem scope', () => {
  it('scopeReads + userId → delete WHERE includes user_id', async () => {
    fake = makeFakeSupabase([ROW]);
    await deleteScheduleItem('e1', { userId: OWNER, scopeReads: true });
    expect(fake.calls.deleted).toBe(true);
    expect(fake.calls.eq).toContainEqual(['user_id', OWNER]);
  });

  it('no scope → delete WHERE id only', async () => {
    fake = makeFakeSupabase([ROW]);
    await deleteScheduleItem('e1');
    expect(fake.calls.eq).toEqual([['id', 'e1']]);
  });
});
