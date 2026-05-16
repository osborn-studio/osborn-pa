// __tests__/outbox.test.js
// Phase B coverage for the L1 outbox write queue.

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';

import { DB_NAME, getDb, _resetDbSingletonForTests } from '../lib/local/db.js';
import outbox, {
  enqueue,
  listPending,
  listDead,
  pendingCount,
  deadCount,
  replay,
  retry,
  discard,
  OUTBOX_STATUS,
  MAX_ATTEMPTS,
} from '../lib/local/outbox.js';

async function freshDb() {
  _resetDbSingletonForTests();
  await Dexie.delete(DB_NAME);
}

beforeEach(async () => {
  await freshDb();
});

afterEach(async () => {
  const db = getDb();
  if (db) db.close();
  await freshDb();
});

function makeRequest(overrides = {}) {
  return {
    url: '/api/notion-schedule?id=evt-1',
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: { date: '2026-05-10', timeStart: '09:00' },
    ...overrides,
  };
}

describe('outbox.enqueue', () => {
  it('inserts a new pending entry and returns its seq', async () => {
    const seq = await enqueue({
      entity: 'schedule',
      op: 'patch',
      ref_id: 'evt-1',
      request: makeRequest(),
    });
    expect(seq).toBeGreaterThan(0);
    const pending = await listPending();
    expect(pending).toHaveLength(1);
    expect(pending[0].entity).toBe('schedule');
    expect(pending[0].status).toBe('pending');
    expect(pending[0].attempts).toBe(0);
    expect(typeof pending[0].request.body).toBe('string');
    expect(JSON.parse(pending[0].request.body)).toEqual({ date: '2026-05-10', timeStart: '09:00' });
  });

  it('merges payloads when the same dedupe key is enqueued twice while pending', async () => {
    const seq1 = await enqueue({
      entity: 'schedule',
      op: 'patch',
      ref_id: 'evt-1',
      request: makeRequest({ body: { timeStart: '09:00' } }),
    });
    const seq2 = await enqueue({
      entity: 'schedule',
      op: 'patch',
      ref_id: 'evt-1',
      request: makeRequest({ body: { timeStart: '10:00', timeEnd: '11:00' } }),
    });
    expect(seq2).toBe(seq1); // same row, merged

    const pending = await listPending();
    expect(pending).toHaveLength(1);
    const body = JSON.parse(pending[0].request.body);
    expect(body.timeStart).toBe('10:00'); // last-writer-wins
    expect(body.timeEnd).toBe('11:00');
  });

  it('does NOT merge entries with different dedupeBucket', async () => {
    await enqueue({
      entity: 'knowledge',
      op: 'patch',
      ref_id: 'a1',
      dedupeBucket: 'read',
      request: makeRequest({ url: '/api/knowledge-read', body: { id: 'a1', status: 'read' } }),
    });
    await enqueue({
      entity: 'knowledge',
      op: 'patch',
      ref_id: 'a1',
      dedupeBucket: 'star',
      request: makeRequest({ url: '/api/knowledge-read', body: { id: 'a1', status: 'star' } }),
    });
    const pending = await listPending();
    expect(pending).toHaveLength(2);
  });

  it('rejects malformed input', async () => {
    await expect(enqueue({})).rejects.toThrow();
    await expect(enqueue({ entity: 'schedule', op: 'patch' })).rejects.toThrow();
  });
});

describe('outbox.replay — happy path', () => {
  it('drains pending entries in seq order and marks them synced', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'a',
      request: makeRequest({ url: '/api/notion-schedule?id=a' }),
    });
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'b',
      request: makeRequest({ url: '/api/notion-schedule?id=b' }),
    });

    const calls = [];
    const fetcher = vi.fn(async (url, init) => {
      calls.push({ url, method: init?.method });
      return { ok: true, status: 200 };
    });

    const summary = await replay({ fetcher });
    expect(summary).toEqual({ attempted: 2, synced: 2, failed: 0, dead: 0 });
    expect(calls.map((c) => c.url)).toEqual(['/api/notion-schedule?id=a', '/api/notion-schedule?id=b']);
    expect(await pendingCount()).toBe(0);
  });

  it('passes method/headers/body through to fetcher unchanged', async () => {
    await enqueue({
      entity: 'goals', op: 'patch', ref_id: 'g1',
      request: {
        url: '/api/notion-goals?id=g1',
        method: 'PATCH',
        headers: { 'X-Test': '1', 'Content-Type': 'application/json' },
        body: { done: true },
      },
    });

    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    await replay({ fetcher });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('/api/notion-goals?id=g1');
    expect(init.method).toBe('PATCH');
    expect(init.headers['X-Test']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({ done: true });
  });
});

describe('outbox.replay — backoff and dead-letter', () => {
  it('keeps an entry pending after the first failure (attempts=1)', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'fail',
      request: makeRequest(),
    });
    const fetcher = vi.fn(async () => ({ ok: false, status: 500 }));
    const summary = await replay({ fetcher });
    expect(summary).toEqual({ attempted: 1, synced: 0, failed: 1, dead: 0 });
    const pending = await listPending();
    expect(pending).toHaveLength(1);
    expect(pending[0].attempts).toBe(1);
    expect(pending[0].last_error).toContain('500');
  });

  it('does NOT retry within backoff window', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'b',
      request: makeRequest(),
    });
    const fetcher = vi.fn(async () => ({ ok: false, status: 500 }));
    const t0 = 1_000_000;
    await replay({ fetcher, now: t0 });
    // Second tick within the 1s backoff — should NOT re-attempt.
    await replay({ fetcher, now: t0 + 100 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retries after backoff window elapses', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'c',
      request: makeRequest(),
    });
    let count = 0;
    const fetcher = vi.fn(async () => {
      count += 1;
      return { ok: count >= 2, status: count >= 2 ? 200 : 500 };
    });
    const t0 = 2_000_000;
    await replay({ fetcher, now: t0 });
    // First backoff is 1s; advance past it.
    await replay({ fetcher, now: t0 + 2_000 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await pendingCount()).toBe(0);
  });

  it('can ignore backoff for immediate replay after the browser comes online', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'instant',
      request: makeRequest(),
    });
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    const t0 = 9_000_000;
    await replay({ fetcher, now: t0 });
    await replay({ fetcher, now: t0 + 100, ignoreBackoff: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await pendingCount()).toBe(0);
  });

  it('recovers interrupted in-flight entries before replaying', async () => {
    const db = getDb();
    await db.table('outbox').add({
      entity: 'knowledge',
      op: 'patch',
      ref_id: 'article-1',
      dedupe_key: 'knowledge:patch:article-1:read',
      request: makeRequest({
        url: '/api/knowledge-read',
        method: 'PATCH',
        body: { id: 'article-1', status: 'read' },
      }),
      status: OUTBOX_STATUS.inFlight,
      attempts: 0,
      last_attempt_at: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    const summary = await replay({ fetcher });
    expect(summary).toEqual({ attempted: 1, synced: 1, failed: 0, dead: 0 });
    expect(await pendingCount()).toBe(0);
  });

  it('promotes to dead-letter after MAX_ATTEMPTS', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'doomed',
      request: makeRequest(),
    });
    const fetcher = vi.fn(async () => ({ ok: false, status: 500 }));
    let now = 5_000_000;
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      await replay({ fetcher, now });
      now += 60_000; // jump past every backoff
    }
    expect(fetcher).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(await pendingCount()).toBe(0);
    expect(await deadCount()).toBe(1);
    const dead = await listDead();
    expect(dead[0].status).toBe(OUTBOX_STATUS.dead);
    expect(dead[0].attempts).toBe(MAX_ATTEMPTS);
  });

  it('handles fetcher throws (network error) like a 0 status', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'net',
      request: makeRequest(),
    });
    const fetcher = vi.fn(async () => { throw new Error('NetworkError'); });
    const summary = await replay({ fetcher });
    expect(summary.failed + summary.dead).toBe(1);
    const pending = await listPending();
    expect(pending[0]?.last_error).toContain('Network');
  });
});

describe('outbox.retry / discard (dead-letter actions)', () => {
  it('retry moves an entry back to pending with attempts=0', async () => {
    const seq = await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'd',
      request: makeRequest(),
    });
    // Force it into dead state.
    const fetcher = vi.fn(async () => ({ ok: false, status: 500 }));
    let now = 7_000_000;
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      await replay({ fetcher, now });
      now += 60_000;
    }
    expect(await deadCount()).toBe(1);

    await retry(seq);
    expect(await deadCount()).toBe(0);
    const pending = await listPending();
    expect(pending[0].attempts).toBe(0);
    expect(pending[0].last_error).toBeNull();
  });

  it('discard removes the dead-letter row entirely', async () => {
    const seq = await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'x',
      request: makeRequest(),
    });
    const fetcher = vi.fn(async () => ({ ok: false, status: 500 }));
    let now = 9_000_000;
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      await replay({ fetcher, now });
      now += 60_000;
    }
    await discard(seq);
    expect(await deadCount()).toBe(0);
    expect(await pendingCount()).toBe(0);
  });
});

describe('outbox.subscribe', () => {
  it('fires on enqueue and on replay state transitions', async () => {
    const events = [];
    const unsub = outbox.subscribe(() => events.push(events.length));
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 's',
      request: makeRequest(),
    });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    await replay({ fetcher });
    unsub();
    // At least one enqueue + a few transitions during replay.
    expect(events.length).toBeGreaterThanOrEqual(2);
  });
});

describe('outbox.gcSynced (called by replay)', () => {
  it('drops synced rows older than the TTL', async () => {
    await enqueue({
      entity: 'schedule', op: 'patch', ref_id: 'old',
      request: makeRequest(),
    });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    await replay({ fetcher, now: Date.now() });

    // We should have 0 pending and 0 dead. Synced rows are kept briefly,
    // but a replay that runs much later should GC them.
    const future = Date.now() + 60 * 60_000; // 1h later
    await replay({ fetcher, now: future });

    const db = getDb();
    const all = await db.table('outbox').toArray();
    expect(all).toHaveLength(0);
  });
});
