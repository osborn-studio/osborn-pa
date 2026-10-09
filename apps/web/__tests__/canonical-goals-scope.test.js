// __tests__/canonical-goals-scope.test.js
// Phase 3 (design doc 37) — verify the goals service honours the optional
// { userId, scopeReads } scope: writes stamp user_id; reads + targeted
// updates add .eq('user_id') ONLY when scopeReads is true. No scope =
// identical to today (no user_id filter, no stamp).

import { describe, it, expect, vi, beforeEach } from 'vitest';

// A chainable fake Supabase query builder that records every call.
function makeFakeSupabase(rows = [], singleError = null) {
  const calls = { from: [], eq: [], insertPayload: null, updatePayload: null, ordered: false };
  const builder = {
    select() { return builder; },
    order() { calls.ordered = true; return builder; },
    insert(payload) { calls.insertPayload = payload; return builder; },
    update(payload) { calls.updatePayload = payload; return builder; },
    eq(col, val) { calls.eq.push([col, val]); return builder; },
    single() { return Promise.resolve({ data: rows[0] ?? null, error: singleError }); },
    // listGoals awaits the builder directly (after .order()).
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
let listGoals, createGoal, updateGoal;

beforeEach(async () => {
  ({ listGoals, createGoal, updateGoal } = await import('../app/api/lib/services/canonical-goals.js'));
});

describe('listGoals scope', () => {
  it('no scope → no user_id filter (today behaviour)', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 't' }]);
    await listGoals();
    expect(fake.calls.eq).toEqual([]);
  });

  it('scopeReads + userId → filters by user_id', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 't' }]);
    await listGoals({ userId: OWNER, scopeReads: true });
    expect(fake.calls.eq).toContainEqual(['user_id', OWNER]);
  });

  it('userId without scopeReads → NO filter (dark-launch: writes stamped, reads global)', async () => {
    fake = makeFakeSupabase([]);
    await listGoals({ userId: OWNER, scopeReads: false });
    expect(fake.calls.eq).toEqual([]);
  });
});

describe('createGoal scope', () => {
  it('persists and returns an explicitly selected tomorrow column', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 'hi', column_name: 'tomorrow' }]);
    const created = await createGoal({
      text: 'hi',
      column: 'tomorrow',
      clientColumnIntent: 'tomorrow',
      source: 'manual',
    }, { userId: OWNER });
    expect(fake.calls.insertPayload.column_name).toBe('tomorrow');
    expect(fake.calls.insertPayload.rollover_policy).toBe('manual');
    expect(created.column).toBe('tomorrow');
  });

  it('leaves non-board creates on the default rollover policy', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 'hi', column_name: 'tomorrow' }]);
    await createGoal({
      text: 'hi',
      column: 'tomorrow',
      source: 'telegram',
    }, { userId: OWNER });
    expect(fake.calls.insertPayload.rollover_policy).toBeUndefined();
  });

  it('stamps user_id on insert when provided', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 'hi' }]);
    await createGoal({ text: 'hi' }, { userId: OWNER });
    expect(fake.calls.insertPayload.user_id).toBe(OWNER);
  });

  it('fails closed without a user instead of leaning on the column default (P0-a3)', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 'hi' }]);
    await expect(createGoal({ text: 'hi' })).rejects.toMatchObject({ code: 'USER_REQUIRED', statusCode: 401 });
    await expect(createGoal({ text: 'hi' }, { userId: null })).rejects.toMatchObject({ code: 'USER_REQUIRED' });
    expect(fake.calls.insertPayload).toBeNull();
  });
});

describe('updateGoal scope', () => {
  it('rejects column patches without an updated_at precondition', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 't' }]);

    await expect(updateGoal('g1', { column: 'tomorrow' })).rejects.toMatchObject({
      statusCode: 400,
      message: 'column patch precondition is required',
    });
  });

  it('adds an updated_at precondition for guarded column patches', async () => {
    const stamp = '2026-08-18T01:06:58.98618+00:00';
    fake = makeFakeSupabase([{ id: 'g1', title: 't', column_name: 'tomorrow', updated_at: stamp }]);

    await updateGoal('g1', { column: 'tomorrow', ifUnmodifiedSince: stamp });

    expect(fake.calls.updatePayload).toEqual({ column_name: 'tomorrow', rollover_policy: 'manual' });
    expect(fake.calls.eq).toContainEqual(['id', 'g1']);
    expect(fake.calls.eq).toContainEqual(['updated_at', stamp]);
  });

  it('respects an explicit rollover policy on guarded column patches', async () => {
    const stamp = '2026-08-18T01:06:58.98618+00:00';
    fake = makeFakeSupabase([{ id: 'g1', title: 't', column_name: 'tomorrow', updated_at: stamp }]);

    await updateGoal('g1', {
      column: 'tomorrow',
      ifUnmodifiedSince: stamp,
      rolloverPolicy: 'automatic',
    });

    expect(fake.calls.updatePayload).toEqual({ column_name: 'tomorrow', rollover_policy: 'automatic' });
  });

  it('maps guarded zero-row updates to a stale update conflict', async () => {
    const stamp = '2026-08-18T01:06:58.98618+00:00';
    fake = makeFakeSupabase([], {
      code: 'PGRST116',
      message: 'Cannot coerce the result to a single JSON object',
    });

    await expect(updateGoal('g1', { column: 'tomorrow', ifUnmodifiedSince: stamp })).rejects.toMatchObject({
      statusCode: 409,
      message: 'stale goal update',
    });
  });

  it('scopeReads + userId → adds user_id to the WHERE (no cross-user patch)', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 't' }]);
    await updateGoal('g1', { text: 'x' }, { userId: OWNER, scopeReads: true });
    expect(fake.calls.eq).toContainEqual(['id', 'g1']);
    expect(fake.calls.eq).toContainEqual(['user_id', OWNER]);
  });

  it('no scope → WHERE id only (today behaviour)', async () => {
    fake = makeFakeSupabase([{ id: 'g1', title: 't' }]);
    await updateGoal('g1', { text: 'x' });
    expect(fake.calls.eq).toEqual([['id', 'g1']]);
  });

  it('maps the Supabase zero-row single error to a 404', async () => {
    fake = makeFakeSupabase([], {
      code: 'PGRST116',
      message: 'Cannot coerce the result to a single JSON object',
    });

    await expect(updateGoal('missing', { text: 'x' })).rejects.toMatchObject({
      statusCode: 404,
      message: 'not found',
    });
  });
});
