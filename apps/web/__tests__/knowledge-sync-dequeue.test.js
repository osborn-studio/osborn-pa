// __tests__/knowledge-sync-dequeue.test.js — §3.3 (P0-c): the legacy queue consumer writes the
// owner's vault, so `dequeue` filters `user_id = OWNER_USER_ID` and reports (never prints) any
// non-owner pending rows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const OWNER = '00000000-0000-4000-8000-00000000000a';
const calls = [];
function chain(result) {
  const q = new Proxy({}, { get(_, name) {
    if (name === 'then') return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
    return (...args) => { calls.push([name, ...args]); return q; };
  } });
  return q;
}
const results = { count: { count: 0, error: null }, select: { data: [], error: null }, update: { data: null, error: null } };
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from(table) {
  calls.push(['from', table]);
  return new Proxy({}, { get(_, name) { return (...args) => {
    calls.push([name, ...args]);
    if (name === 'select' && args[1]?.head) return chain(results.count);
    if (name === 'select') return chain(results.select);
    return chain(results.update);
  }; } });
} }) }));
const { dequeue, _resetClient } = await import('../app/api/lib/knowledge/supabase.js');

beforeEach(() => {
  calls.length = 0; _resetClient();
  vi.stubEnv('SUPABASE_URL', 'https://pa.invalid'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic-service'); vi.stubEnv('OWNER_USER_ID', OWNER);
  results.count = { count: 0, error: null }; results.select = { data: [], error: null };
});
afterEach(() => vi.unstubAllEnvs());

describe('dequeue', () => {
  it('filters pending rows to the owner and marks only those processing', async () => {
    results.select = { data: [{ id: 'q1', user_id: OWNER }], error: null };
    const log = vi.fn();
    expect(await dequeue(10, { log })).toEqual([{ id: 'q1', user_id: OWNER }]);
    const selectIndex = calls.findIndex(c => c[0] === 'select' && c[1] === '*');
    expect(calls.slice(selectIndex, selectIndex + 5)).toEqual([
      ['select', '*'], ['eq', 'status', 'pending'], ['eq', 'user_id', OWNER], ['order', 'created_at', { ascending: true }], ['limit', 10],
    ]);
    const updateIndex = calls.findIndex(c => c[0] === 'update');
    expect(calls.slice(updateIndex, updateIndex + 3)).toEqual([['update', { status: 'processing' }], ['eq', 'user_id', OWNER], ['in', 'id', ['q1']]]);
    expect(log).not.toHaveBeenCalled();
  });
  it('asserts the invariant: a non-owner pending row is counted in the log, without content', async () => {
    results.count = { count: 2, error: null };
    const log = vi.fn();
    await dequeue(10, { log });
    expect(log).toHaveBeenCalledWith('[knowledge-sync] articles_queue has pending rows owned by a non-owner', { count: 2 });
    expect(JSON.stringify(log.mock.calls)).not.toContain('title');
    // Only legacy `pending` rows are the invariant; the canonical RPC's per-user `waiting_for_body`
    // rows (knowledge_capture) are a different contract and are neither counted nor dequeued.
    const countIndex = calls.findIndex(c => c[0] === 'select' && c[1] === 'id');
    expect(calls.slice(countIndex, countIndex + 3)).toEqual([['select', 'id', { count: 'exact', head: true }], ['eq', 'status', 'pending'], ['neq', 'user_id', OWNER]]);
  });
  it('dequeues nothing when OWNER_USER_ID is missing or malformed', async () => {
    const log = vi.fn();
    expect(await dequeue(10, { ownerUserId: '', log })).toEqual([]);
    expect(await dequeue(10, { ownerUserId: 'not-a-uuid', log })).toEqual([]);
    expect(calls.filter(c => c[0] === 'from')).toHaveLength(0);
    expect(log).toHaveBeenCalledTimes(2);
  });
  it('a counting failure never blocks the owner sync', async () => {
    results.count = { count: null, error: { message: 'boom' } };
    results.select = { data: [{ id: 'q2', user_id: OWNER }], error: null };
    expect(await dequeue(5, { log: vi.fn() })).toHaveLength(1);
  });
});
