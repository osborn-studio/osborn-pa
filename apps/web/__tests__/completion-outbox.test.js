import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { IDBIndex, IDBObjectStore } from 'fake-indexeddb';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCompletionOutbox } from '../lib/local/completion-outbox.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SOURCE = '33333333-3333-4333-8333-333333333333';
const EVENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEXT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const STAMP = '2026-09-14T01:02:03.123456+00:00';
const command = (patch = {}) => ({ source: 'goal', sourceId: SOURCE, done: true,
  eventUuid: EVENT, expectedUpdatedAt: STAMP, applyLinks: true, ...patch });
function receipt(c = command()) {
  const row = { id: c.sourceId, done: c.done, status: c.done ? 'done' : 'todo',
    updated_at: STAMP, completion_event_uuid: c.eventUuid };
  return { version: 1, event_uuid: c.eventUuid, source: c.source, source_id: c.sourceId,
    done: c.done, apply_links: c.applyLinks, goals: c.source === 'goal'
      ? [{ ...row, done_at: c.done ? STAMP : null, previous_work_status: null, reopened_from: null }] : [],
    events: c.source === 'event' ? [row] : [] };
}
const ok = (c) => ({ ok: true, status: 200, json: async () => receipt(c) });
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
let instances, identity, fetcher;
function queue(options = {}) {
  const q = createCompletionOutbox({ principalId: A, getActivePrincipal: () => identity?.id ?? null, getAuthenticatedUser: async () => identity, fetcher, ...options });
  instances.push(q); return q;
}
beforeEach(() => { instances = []; identity = { id: A }; fetcher = vi.fn(async (_url, init) => ok(JSON.parse(init.body))); });
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(instances.map(q => q.close()));
  for (const id of [A, B]) await Dexie.delete(`osborn_pa_completion_outbox_v1:${id}`);
});

describe('principal-bound durable completion commands', () => {
  it('regression: enqueues and reads durably offline without calling server auth', async () => {
    const auth = vi.fn(async () => { throw new Error('offline'); });
    vi.stubGlobal('navigator', { onLine: false });
    const q = queue({ getAuthenticatedUser: auth });
    const saved = await q.enqueue(command()); await q.close();
    const reopened = queue({ getAuthenticatedUser: auth });
    expect(await reopened.read(EVENT)).toEqual(saved);
    expect(await reopened.list()).toEqual([saved]);
    expect(await reopened.status()).toMatchObject({ pending: 1, head: saved });
    expect(auth).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it('regression: HTTP 401 pauses pending intent and never lets the tail overtake', async () => {
    fetcher.mockResolvedValueOnce({ ok: false, status: 401 });
    const q = queue(); await q.enqueue(command()); await q.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT }));
    expect(await q.replayNext()).toEqual({ state: 'paused', reason: 'HTTP_401', serverCode: null });
    expect(await q.read(EVENT)).toMatchObject({ status: 'pending', command: command(), receipt: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await q.replayNext();
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it('regression: explicitly dismisses a 409 head, retains dedupe, then accepts fresh intent', async () => {
    fetcher.mockResolvedValueOnce({ ok: false, status: 409 });
    const q = queue(); const original = await q.enqueue(command());
    expect((await q.replayNext()).state).toBe('blocked');
    const fresh = command({ eventUuid: NEXT, expectedUpdatedAt: '2026-09-14T02:00:00.654321+00:00' });
    expect((await q.replayNext()).state).toBe('blocked');
    await expect(q.dismissBlocked(NEXT)).rejects.toMatchObject({ code: 'NOT_BLOCKED_HEAD' });
    const tombstone = await q.dismissBlocked(EVENT);
    await q.enqueue(fresh);
    expect(tombstone).toMatchObject({ seq: original.seq, status: 'dismissed', command: command(),
      lastError: 'HTTP_409', receipt: null, dismissedAt: expect.any(Number) });
    expect(await q.dismissBlocked(EVENT)).toEqual(tombstone);
    expect(await q.enqueue(command())).toEqual(tombstone);
    await expect(q.enqueue(command({ expectedUpdatedAt: null }))).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await q.close(); const reopened = queue();
    expect(await reopened.read(EVENT)).toEqual(tombstone);
    expect(await reopened.status()).toMatchObject({ dismissed: 1, pending: 1, head: { command: fresh } });
    expect((await reopened.replayNext()).state).toBe('acknowledged');
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual(fresh);
  });
  it.each([1, 14, 15])('regression: rejects lease %s with explicit timeout 15', leaseMs => {
    expect(() => queue({ leaseMs, requestTimeoutMs: 15 })).toThrow('INVALID_OPTIONS');
  });
  it.each([null, B, Promise.resolve(A)])('denies local access for inactive/wrong/async snapshot %j', async active => {
    const auth = vi.fn(async () => ({ id: A })); let snapshot = A;
    const q = queue({ getActivePrincipal: () => snapshot, getAuthenticatedUser: auth });
    await q.enqueue(command()); snapshot = active;
    for (const action of [() => q.enqueue(command()), () => q.read(EVENT), () => q.list(),
      () => q.status(), () => q.retryBlocked(EVENT), () => q.dismissBlocked(EVENT)]) {
      await expect(action()).rejects.toHaveProperty('code', active === B ? 'PRINCIPAL_MISMATCH' : 'AUTH_REQUIRED');
    }
    expect(auth).not.toHaveBeenCalled();
  });
  it.each([null, { id: B }])('fresh server identity %j cannot be replaced by a matching local snapshot', async user => {
    const q = queue({ getAuthenticatedUser: async () => user }); await q.enqueue(command());
    expect((await q.replayNext()).state).toBe('paused'); expect(fetcher).not.toHaveBeenCalled();
    expect((await q.read(EVENT)).status).toBe('pending');
  });
  it.each([400, 403, 404, 409, 413, 422])('dismisses only definitive HTTP %s without local auth calls', async status => {
    const auth = vi.fn(async () => ({ id: A })); const q = queue({ getAuthenticatedUser: auth });
    await q.enqueue(command()); fetcher.mockResolvedValueOnce({ ok: false, status }); await q.replayNext();
    auth.mockClear(); vi.stubGlobal('navigator', { onLine: false });
    await q.retryBlocked(EVENT);
    expect(auth).not.toHaveBeenCalled();
    vi.stubGlobal('navigator', { onLine: true }); fetcher.mockResolvedValueOnce({ ok: false, status }); await q.replayNext();
    auth.mockClear(); vi.stubGlobal('navigator', { onLine: false });
    expect((await q.dismissBlocked(EVENT)).status).toBe('dismissed');
    expect((await q.status()).head).toBeNull(); expect(await q.list()).toHaveLength(1);
    expect(auth).not.toHaveBeenCalled();
  });
  it.each(['network', 'invalid-receipt', 'invalid-response', 408, 429, 500, 502])
  ('cannot dismiss ambiguous outcome %s; same-ID replay can recover', async outcome => {
    fetcher.mockImplementationOnce(async () => {
      if (outcome === 'network') throw new Error('response discarded');
      if (outcome === 'invalid-receipt') return { ok: true, status: 200, json: async () => ({}) };
      if (outcome === 'invalid-response') return undefined;
      return { ok: false, status: outcome };
    });
    const q = queue(); await q.enqueue(command()); await q.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT }));
    await q.replayNext(); const before = await q.read(EVENT);
    await expect(q.dismissBlocked(EVENT)).rejects.toHaveProperty('code');
    expect(await q.read(EVENT)).toEqual(before);
    if (before.status === 'blocked') await q.retryBlocked(EVENT);
    expect((await q.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it('bounds never-resolving auth with durable pending intent and no POST', async () => {
    const auth = deferred();
    const q = queue({ requestTimeoutMs: 10, getAuthenticatedUser: () => auth.promise });
    await q.enqueue(command());
    expect(await q.replayNext()).toEqual({ state: 'paused', reason: 'AUTH_UNAVAILABLE' });
    expect(await q.read(EVENT)).toMatchObject({ status: 'pending', command: command(), receipt: null });
    auth.resolve({ id: A }); await Promise.resolve(); expect(fetcher).not.toHaveBeenCalled();
  }, 1000);
  it('clamps request timeout to lease remaining after fresh auth', async () => {
    let now = 1000, calls = 0; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const q = queue({ leaseMs: 100, requestTimeoutMs: 80, getAuthenticatedUser: async () => {
      if (++calls === 2) now += 75; return { id: A };
    } });
    await q.enqueue(command());
    fetcher.mockImplementationOnce(() => new Promise(() => {}));
    const timers = vi.spyOn(globalThis, 'setTimeout');
    expect((await q.replayNext()).state).toBe('retryable');
    expect(timers.mock.calls.some(([, ms]) => ms > 0 && ms < 25)).toBe(true);
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    expect((await q.read(EVENT)).command).toEqual(command());
  });
  it('derives a valid default timeout from a shorter lease', async () => {
    const q = queue({ leaseMs: 100 }); await q.enqueue(command());
    fetcher.mockImplementationOnce(() => new Promise(() => {}));
    const timers = vi.spyOn(globalThis, 'setTimeout');
    expect((await q.replayNext()).state).toBe('retryable');
    expect(timers.mock.calls.filter(([, ms]) => ms === 15000)).toHaveLength(0);
    expect(timers.mock.calls.some(([, ms]) => ms > 0 && ms < 100)).toBe(true);
  }, 1000);
  it.each(['timeout', 'close', 'mismatch'])('keeps post-commit receipt unconfirmed on auth %s', async failure => {
    const auth = deferred(), started = deferred(); let calls = 0;
    const q = queue({ requestTimeoutMs: 200, getAuthenticatedUser: async () => {
      if (++calls === 4) { started.resolve(); return auth.promise; } return { id: A };
    } });
    await q.enqueue(command()); await q.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT }));
    const replay = q.replayNext(); await started.promise;
    // Until post-commit verification completes, no peer may skip to the tail.
    const peer = queue(); expect(await peer.replayNext()).toEqual({ state: 'busy' });
    expect((await peer.read(EVENT)).receipt).toBeNull();
    if (failure === 'close') await q.close();
    if (failure === 'mismatch') auth.resolve({ id: B });
    expect(await replay).toEqual(failure === 'close' ? { state: 'closed' }
      : { state: 'paused', reason: failure === 'timeout' ? 'AUTH_UNAVAILABLE' : 'PRINCIPAL_MISMATCH' });
    expect(await peer.read(EVENT)).toMatchObject({ status: 'pending', command: command(), receipt: null });
    auth.resolve({ id: A }); await Promise.resolve();
    expect((await peer.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  }, 1000);
  it('does not dispatch when fresh auth consumes the entire lease', async () => {
    let now = 1000, calls = 0; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const q = queue({ leaseMs: 100, getAuthenticatedUser: async () => {
      if (++calls === 2) now += 100; return { id: A };
    } });
    await q.enqueue(command());
    expect(await q.replayNext()).toEqual({ state: 'superseded' });
    expect(fetcher).not.toHaveBeenCalled(); expect((await q.read(EVENT)).status).toBe('pending');
  });
  it('close during initial unresolved auth settles without waiting for that promise', async () => {
    const auth = deferred(), started = deferred();
    const q = queue({ getAuthenticatedUser: () => { started.resolve(); return auth.promise; } });
    await q.enqueue(command()); const replay = q.replayNext(); await started.promise; await q.close();
    expect(await replay).toEqual({ state: 'closed' });
    auth.resolve({ id: A }); await Promise.resolve();
    expect(fetcher).not.toHaveBeenCalled(); expect((await queue().read(EVENT)).status).toBe('pending');
  }, 1000);
  it('closing a peer cannot cancel this queue auth wait', async () => {
    const auth = deferred(), started = deferred(); let calls = 0;
    const q = queue({ getAuthenticatedUser: async () => {
      if (++calls === 2) { started.resolve(); return auth.promise; } return { id: A };
    } });
    await q.enqueue(command()); const peer = queue(); await peer.list();
    const replay = q.replayNext(); await started.promise; await peer.close();
    auth.resolve({ id: A }); expect((await replay).state).toBe('acknowledged');
  });
  it('calls server auth and fetch outside all Dexie transactions and cleans every wait timer', async () => {
    const auth = vi.fn(async () => { expect(Dexie.currentTransaction).toBeFalsy(); return { id: A }; });
    fetcher.mockImplementation(async (_url, init) => {
      expect(Dexie.currentTransaction).toBeFalsy(); return ok(JSON.parse(init.body));
    });
    const q = queue({ getAuthenticatedUser: auth }); await q.enqueue(command());
    const timers = vi.spyOn(globalThis, 'setTimeout'), clear = vi.spyOn(globalThis, 'clearTimeout');
    expect((await q.replayNext()).state).toBe('acknowledged');
    expect(auth).toHaveBeenCalled();
    const waits = timers.mock.calls.flatMap(([, ms], i) => ms === 15000 ? [timers.mock.results[i].value] : []);
    expect(waits.length).toBeGreaterThan(1);
    for (const timer of waits) expect(clear).toHaveBeenCalledWith(timer);
  });
  it('preserves timestamp spelling as part of the immutable command', async () => {
    const q = queue(); await q.enqueue(command());
    await expect(q.enqueue(command({ expectedUpdatedAt: STAMP.replace('+00:00', 'Z') })))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await q.read(EVENT)).command.expectedUpdatedAt).toBe(STAMP);
  });
  it('imports and constructs safely in SSR without storage/network work', () => {
    const script = `globalThis.fetch = () => { throw Error('network'); };
      Object.defineProperty(globalThis, 'navigator', { value: { storage: {
        persist() { throw Error('unexpected prompt'); }, persisted() { throw Error('unexpected storage query'); }
      } } });
      const {createCompletionOutbox} = await import('./lib/local/completion-outbox.js');
      const q = createCompletionOutbox({principalId:'${A}',getActivePrincipal:()=>null,getAuthenticatedUser:async()=>null}); await q.close();`;
    expect(() => execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd() })).not.toThrow();
    const open = vi.spyOn(Dexie.prototype, 'open'); queue();
    expect(open).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires explicit principal/auth adapter and rejects arbitrary request configuration', () => {
    for (const principalId of [undefined, null, 'owner', '00000000-0000-0000-0000-000000000000']) {
      expect(() => queue({ principalId })).toThrow();
    }
    expect(() => queue({ getAuthenticatedUser: undefined })).toThrow();
    expect(() => queue({ getActivePrincipal: undefined })).toThrow();
    expect(() => queue({ url: 'https://example.invalid', headers: { Authorization: 'secret' } })).toThrow();
  });
  it('persists before network, survives reopen, and never merges complete/reopen', async () => {
    const q = queue(), input = command(); const first = await q.enqueue(input); input.done = false;
    await q.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT, done: false }));
    expect(fetcher).not.toHaveBeenCalled(); await q.close();
    const reopened = queue();
    expect((await reopened.list()).map(r => r.command.done)).toEqual([true, false]);
    expect((await reopened.read(EVENT)).seq).toBe(first.seq);
    expect(await reopened.status()).toMatchObject({ pending: 2, acknowledged: 0 });
    expect(await reopened.replayNext()).toMatchObject({ state: 'acknowledged', receipt: receipt() });
    expect(fetcher.mock.calls[0][0]).toBe('/api/life/completion');
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command()) });
    expect((await reopened.read(EVENT)).receipt.goals[0].updated_at).toBe(STAMP);
    await reopened.replayNext();
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).eventUuid)).toEqual([EVENT, NEXT]);
  });
  it('normalizes UUID case and link default and retains acknowledged dedupe', async () => {
    const q = queue({ principalId: A.toUpperCase() });
    const minimal = { source: 'event', sourceId: SOURCE, done: false, eventUuid: EVENT, expectedUpdatedAt: null }; const saved = await q.enqueue(minimal);
    expect(saved.command).toMatchObject({ ...minimal, expectedUpdatedAt: null, applyLinks: true });
    expect(saved.command.eventUuid).toBe(EVENT); await q.replayNext();
    const duplicate = await q.enqueue({ ...saved.command, eventUuid: saved.command.eventUuid.toUpperCase() });
    expect(duplicate.seq).toBe(saved.seq); expect(duplicate.status).toBe('acknowledged');
    expect(await q.list()).toHaveLength(1); expect(await q.replayNext()).toEqual({ state: 'idle' });
  });
  it('atomically deduplicates across instances and rejects changed payload without mutation', async () => {
    const q = queue(), other = queue();
    const [one, two] = await Promise.all([q.enqueue(command()), other.enqueue(command())]); expect(one.seq).toBe(two.seq);
    for (const patch of [{ done: false }, { applyLinks: false }, { expectedUpdatedAt: null }, { source: 'event' }]) {
      await expect(other.enqueue(command(patch))).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    }
    expect(await q.list()).toEqual([one]);
  });
  it.each([
    { source: 'goals' }, { sourceId: 'x' }, { done: 1 }, { eventUuid: null }, { eventUuid: undefined },
    { applyLinks: null }, { expectedUpdatedAt: undefined }, { expectedUpdatedAt: '2026-02-30T00:00:00Z' },
    { expectedUpdatedAt: '2026-09-14T00:00:00.1234567Z' }, { expectedUpdatedAt: '2026-09-14' },
    { expectedUpdatedAt: '2026-09-14T24:00:00Z' }, { userId: A }, { token: 'secret' },
    { headers: { Cookie: 'secret' } }, { url: '/elsewhere' },
  ])('rejects malformed command %j without storage/network success', async patch => {
    const q = queue(); await expect(q.enqueue(command(patch))).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    expect(await q.list()).toEqual([]); expect(fetcher).not.toHaveBeenCalled();
  });
  it('isolates principals despite event UUID collision and guards reads/status/enqueue', async () => {
    const a = queue(), b = queue({ principalId: B }); await a.enqueue(command()); identity = { id: B };
    expect(await b.list()).toEqual([]); await b.enqueue(command({ done: false }));
    for (const action of [() => a.list(), () => a.read(EVENT), () => a.status(), () => a.enqueue(command())]) {
      await expect(action()).rejects.toMatchObject({ code: 'PRINCIPAL_MISMATCH' });
    }
    expect(await a.replayNext()).toEqual({ state: 'paused', reason: 'PRINCIPAL_MISMATCH' });
    expect(fetcher).not.toHaveBeenCalled(); expect((await b.read(EVENT)).command.done).toBe(false);
    identity = { id: A }; expect((await a.read(EVENT)).command.done).toBe(true);
  });
  it.each([null, { id: B }])('never dispatches with missing/wrong identity %j', async user => {
    const q = queue(); await q.enqueue(command()); identity = user;
    expect((await q.replayNext()).state).toBe('paused'); expect(fetcher).not.toHaveBeenCalled();
  });
  it('pauses offline auth and checks again after claiming before dispatch', async () => {
    let calls = 0;
    const q = queue({ getAuthenticatedUser: async () => ({ id: ++calls === 2 ? B : A }) });
    await q.enqueue(command()); // local enqueue must not call auth; replay entry and pre-dispatch follow
    expect(await q.replayNext()).toEqual({ state: 'paused', reason: 'PRINCIPAL_MISMATCH' });
    expect(fetcher).not.toHaveBeenCalled();
    const offline = queue({ getAuthenticatedUser: async () => { throw new Error('offline'); } });
    expect(await offline.replayNext()).toEqual({ state: 'paused', reason: 'AUTH_UNAVAILABLE' });
  });
  it('suppresses receipt on account switch during response and retries identical body', async () => {
    const waiting = deferred(), started = deferred();
    fetcher.mockImplementationOnce(() => { started.resolve(); return waiting.promise; });
    const q = queue(); await q.enqueue(command()); const replay = q.replayNext(); await started.promise;
    identity = { id: B }; waiting.resolve(ok());
    expect(await replay).toEqual({ state: 'paused', reason: 'PRINCIPAL_MISMATCH' }); identity = { id: A };
    expect((await q.read(EVENT)).status).toBe('pending'); expect((await q.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
  });
  it('checks identity again before exposing a database read', async () => {
    const q = queue(); await q.enqueue(command());
    const getAll = IDBIndex.prototype.getAll;
    const read = vi.spyOn(IDBIndex.prototype, 'getAll').mockImplementation(function (...args) {
      const request = getAll.apply(this, args);
      request.addEventListener('success', () => { identity = { id: B }; });
      return request;
    });
    await expect(q.read(EVENT)).rejects.toMatchObject({ code: 'PRINCIPAL_MISMATCH' });
    expect(read).toHaveBeenCalled();
  });
  it.each(['network', 503, 500])('retains immutable payload after ambiguous failure %s', async failure => {
    fetcher.mockImplementationOnce(async () => {
      if (failure === 'network') throw new TypeError('lost response with secret details'); return { ok: false, status: failure };
    });
    const q = queue(); await q.enqueue(command()); await q.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT, done: false }));
    expect((await q.replayNext()).state).toBe('retryable'); expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await q.read(EVENT)).command).toEqual(command()); await q.close(); await queue().replayNext();
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it('times out a hung request without losing intent', async () => {
    fetcher.mockImplementationOnce(() => new Promise(() => {}));
    const q = queue({ requestTimeoutMs: 10 }); await q.enqueue(command());
    expect((await q.replayNext()).state).toBe('retryable'); expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await q.replayNext(); expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it.each([400, 403, 404, 409, 413, 422])('blocks HTTP %s until explicit same-command retry', async status => {
    fetcher.mockResolvedValueOnce({ ok: false, status });
    const q = queue(); await q.enqueue(command()); await q.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT, done: false }));
    expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: `HTTP_${status}` }); await q.close();
    const reopened = queue(); expect((await reopened.replayNext()).state).toBe('blocked'); expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(reopened.retryBlocked(NEXT)).rejects.toMatchObject({ code: 'NOT_BLOCKED_HEAD' });
    await reopened.retryBlocked(EVENT); await reopened.replayNext();
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it.each(['uuid', 'source', 'id', 'done', 'links', 'arrays', 'missing-source', 'timestamp', 'row-id', 'extra', 'json'])
  ('does not acknowledge malformed 2xx receipt: %s', async defect => {
    const r = receipt();
    if (defect === 'uuid') r.event_uuid = NEXT;
    if (defect === 'source') r.source = 'event';
    if (defect === 'id') r.source_id = NEXT;
    if (defect === 'done') r.done = false;
    if (defect === 'links') r.apply_links = false;
    if (defect === 'arrays') r.events = null;
    if (defect === 'missing-source') r.goals = [];
    if (defect === 'timestamp') r.goals[0].updated_at += '7';
    if (defect === 'row-id') r.goals[0].completion_event_uuid = NEXT;
    if (defect === 'extra') r.token = 'do not persist';
    fetcher.mockResolvedValueOnce({ ok: true, status: 200, json: async () => {
      if (defect === 'json') throw new SyntaxError('invalid JSON'); return r;
    } });
    const q = queue(); await q.enqueue(command());
    expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: 'INVALID_RECEIPT' });
    expect(await q.read(EVENT)).toMatchObject({ command: command(), status: 'blocked', receipt: null });
  });
  it.each([200, 409])('serializes instances and fences expired late HTTP %s', async lateStatus => {
    let now = 1000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const waiting = deferred(), started = deferred();
    fetcher.mockImplementationOnce(() => { started.resolve(); return waiting.promise; });
    const a = queue({ leaseMs: 100 }), b = queue({ leaseMs: 100 });
    await a.enqueue(command()); await a.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT, done: false }));
    const old = a.replayNext(); await started.promise; expect(await b.replayNext()).toEqual({ state: 'busy' }); now = 1101;
    expect((await b.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
    waiting.resolve(lateStatus === 200 ? ok() : { ok: false, status: 409 }); expect(await old).toEqual({ state: 'superseded' });
    expect((await b.read(EVENT)).status).toBe('acknowledged'); await b.replayNext();
    expect(JSON.parse(fetcher.mock.calls[2][1].body).eventUuid).toBe(NEXT);
  });
  it('acknowledges an unclaimed expired response under its unchanged fence', async () => {
    let now = 1000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    fetcher.mockImplementationOnce(async () => { now = 1101; return ok(); });
    const q = queue({ leaseMs: 100 }); await q.enqueue(command());
    expect((await q.replayNext()).state).toBe('acknowledged');
    expect((await q.read(EVENT)).receipt).toEqual(receipt());
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects storage failure instead of claiming queued success', async () => {
    const q = queue(), open = vi.spyOn(Dexie.prototype, 'open').mockRejectedValue(new Error('quota denied'));
    await expect(q.enqueue(command())).rejects.toThrow('quota denied'); expect(fetcher).not.toHaveBeenCalled();
    open.mockRestore(); expect(await queue().list()).toEqual([]);
  });
  it('close aborts/releases its claim, prevents late delivery, and keeps durable data', async () => {
    const waiting = deferred(), started = deferred();
    fetcher.mockImplementationOnce(() => { started.resolve(); return waiting.promise; });
    const q = queue(); await q.enqueue(command()); const replay = q.replayNext(); await started.promise; await q.close();
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true); expect(await replay).toEqual({ state: 'closed' });
    waiting.resolve(ok()); await expect(q.read(EVENT)).rejects.toMatchObject({ code: 'CLOSED' });
    expect((await queue().replayNext()).state).toBe('acknowledged');
  });

  it('pauses while explicitly offline even if the adapter returns a user', async () => {
    const q = queue(); await q.enqueue(command());
    vi.stubGlobal('navigator', { onLine: false });
    expect(await q.replayNext()).toEqual({ state: 'paused', reason: 'OFFLINE' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects a real IndexedDB write failure with no durable row or dispatch', async () => {
    const q = queue(); await q.list();
    const add = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => {
      throw new DOMException('disk full', 'QuotaExceededError');
    });
    await expect(q.enqueue(command())).rejects.toMatchObject({ name: 'QuotaExceededError' });
    add.mockRestore();
    expect(await q.list()).toEqual([]); expect(fetcher).not.toHaveBeenCalled();
  });
  it('does not claim success when receipt persistence fails; same body can recover', async () => {
    const q = queue(); await q.enqueue(command());
    let put;
    fetcher.mockImplementationOnce(async () => {
      put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
        throw new DOMException('disk full', 'QuotaExceededError');
      });
      return ok();
    });
    await expect(q.replayNext()).rejects.toMatchObject({ name: 'QuotaExceededError' });
    put.mockRestore(); await q.close();
    expect((await queue().replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it('checks identity after reading a delayed response body', async () => {
    const body = deferred(), started = deferred();
    fetcher.mockResolvedValueOnce({ ok: true, status: 200, json: () => { started.resolve(); return body.promise; } });
    const q = queue(); await q.enqueue(command());
    const replay = q.replayNext(); await started.promise;
    identity = { id: B }; body.resolve(receipt());
    expect(await replay).toEqual({ state: 'paused', reason: 'PRINCIPAL_MISMATCH' });
    identity = { id: A }; expect((await q.read(EVENT)).receipt).toBeNull();
  });
  it('close while pre-dispatch authentication is pending prevents dispatch and releases claim', async () => {
    const auth = deferred(), started = deferred(); let calls = 0;
    const q = queue({ getAuthenticatedUser: async () => {
      if (++calls === 2) { started.resolve(); return auth.promise; } return { id: A };
    } });
    await q.enqueue(command()); const replay = q.replayNext(); await started.promise;
    await q.close();
    expect(await replay).toEqual({ state: 'closed' }); expect(fetcher).not.toHaveBeenCalled();
    expect((await queue().replayNext()).state).toBe('acknowledged');
  });
  it('closing an idle peer cannot release another instance claim', async () => {
    const waiting = deferred(), started = deferred();
    fetcher.mockImplementationOnce(() => { started.resolve(); return waiting.promise; });
    const q = queue(), peer = queue(); await q.enqueue(command()); await peer.list();
    const replay = q.replayNext(); await started.promise; await peer.close();
    expect(await queue().replayNext()).toEqual({ state: 'busy' });
    waiting.resolve(ok()); expect((await replay).state).toBe('acknowledged');
  });
  it('defaults to fetch and clears its request timer on success', async () => {
    vi.stubGlobal('fetch', fetcher);
    const q = createCompletionOutbox({ principalId: A, getActivePrincipal: () => identity?.id ?? null, getAuthenticatedUser: async () => identity });
    instances.push(q); await q.enqueue(command());
    const timers = vi.spyOn(globalThis, 'setTimeout'), clear = vi.spyOn(globalThis, 'clearTimeout');
    await q.replayNext();
    const requestTimer = timers.mock.results[timers.mock.calls.findIndex(([, ms]) => ms === 15000)].value;
    expect(clear).toHaveBeenCalledWith(requestTimer); expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('paginates durable order and rejects invalid page bounds', async () => {
    const q = queue(), first = await q.enqueue(command()); await q.enqueue(command({ expectedUpdatedAt: null, eventUuid: NEXT }));
    expect((await q.list({ limit: 1 }))[0].seq).toBe(first.seq);
    expect((await q.list({ afterSeq: first.seq, limit: 1 }))[0].command.eventUuid).toBe(NEXT);
    await expect(q.list({ limit: 0 })).rejects.toThrow();
  });
});

describe('bounded R42 hardening regressions', () => {
  it.each(['eventUuid', 'expectedUpdatedAt'])('requires caller property %s before storage work', async field => {
    const q = queue(), input = command(); delete input[field]; const open = vi.spyOn(Dexie.prototype, 'open');
    await expect(q.enqueue(input)).rejects.toHaveProperty('code', 'INVALID_COMMAND');
    expect(open).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(['pending', 'in_flight', 'blocked'])('rejects new CAS behind %s but dedupes first and allows explicit null', async state => {
    const q = queue(), peer = queue(), waiting = deferred(), started = deferred();
    await q.enqueue(command()); let replay;
    if (state === 'blocked') { fetcher.mockResolvedValueOnce({ ok: false, status: 409 }); await q.replayNext(); }
    if (state === 'in_flight') {
      fetcher.mockImplementationOnce(() => { started.resolve(); return waiting.promise; });
      replay = q.replayNext(); await started.promise;
    }
    const before = await peer.read(EVENT); expect(await peer.enqueue(command())).toEqual(before);
    await expect(peer.enqueue(command({ done: false }))).rejects.toHaveProperty('code', 'IDEMPOTENCY_CONFLICT');
    await expect(peer.enqueue(command({ eventUuid: NEXT }))).rejects.toHaveProperty('code', 'DEPENDENT_PRECONDITION');
    expect(await peer.list()).toEqual([before]);
    const explicit = command({ eventUuid: NEXT, done: false, expectedUpdatedAt: null });
    expect((await peer.enqueue(explicit)).command).toEqual(explicit); expect(await peer.read(EVENT)).toEqual(before);
    if (replay) { waiting.resolve(ok()); await replay; }
  });
  it.each(['acknowledged', 'dismissed'])('allows fresh CAS after %s and dedupes old ID before dependency policy', async terminal => {
    const q = queue(); await q.enqueue(command());
    if (terminal === 'dismissed') fetcher.mockResolvedValueOnce({ ok: false, status: 409 });
    await q.replayNext(); if (terminal === 'dismissed') await q.dismissBlocked(EVENT);
    const fresh = command({ eventUuid: NEXT }); await q.enqueue(fresh);
    expect((await q.enqueue(command())).status).toBe(terminal); expect((await q.read(NEXT)).command).toEqual(fresh);
  });
  it.each([{ sourceId: NEXT }, { source: 'event' }])('allows another source/entity %j', async patch => {
    const q = queue(); await q.enqueue(command());
    expect((await q.enqueue(command({ ...patch, eventUuid: NEXT }))).status).toBe('pending');
  });
  it('atomically admits only one competing new CAS across instances', async () => {
    const q = queue(), peer = queue();
    const results = await Promise.allSettled([q.enqueue(command()), peer.enqueue(command({ eventUuid: NEXT }))]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected').reason.code).toBe('DEPENDENT_PRECONDITION');
    expect(await q.list()).toHaveLength(1);
  });
  it.each(['TypeError', 'AbortError', 'SyntaxError', 'shape'])('classifies successful body failure %s and retries same UUID', async defect => {
    fetcher.mockResolvedValueOnce({ ok: true, status: 200, json: async () => {
      if (defect === 'shape') return {};
      if (defect === 'AbortError') throw new DOMException('private details', 'AbortError');
      if (defect === 'TypeError') throw new TypeError('private network details');
      throw new SyntaxError('private malformed JSON');
    } });
    const q = queue(); await q.enqueue(command()); const transport = ['TypeError', 'AbortError'].includes(defect);
    expect(await q.replayNext()).toMatchObject({ state: transport ? 'retryable' : 'blocked',
      reason: transport ? 'NETWORK_ERROR' : 'INVALID_RECEIPT', serverCode: null });
    expect(await q.read(EVENT)).toMatchObject({ status: transport ? 'pending' : 'blocked', receipt: null, serverCode: null });
    if (!transport) await q.retryBlocked(EVENT);
    expect((await q.replayNext()).state).toBe('acknowledged');
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it.each([
    ['VERSION_CONFLICT', 409], ['IDEMPOTENCY_CONFLICT', 409], ['LINK_OWNERSHIP_CONFLICT', 409],
    ['INVALID_COMMAND', 400], ['BODY_TOO_LARGE', 413], ['NOT_FOUND', 404], ['UNAUTHORIZED', 401],
    ['INTERNAL_ERROR', 500], ['TEMPORARILY_UNAVAILABLE', 503],
  ])('retains only structured %s for HTTP %s on every status surface', async (serverCode, status) => {
    fetcher.mockResolvedValueOnce({ ok: false, status, json: async () => ({
      error: { code: serverCode, message: 'private text', details: { secret: 'private text' } }, secret: 'private text',
    }) });
    const q = queue(); await q.enqueue(command()); const result = await q.replayNext();
    expect(result).toMatchObject({ reason: `HTTP_${status}`, serverCode });
    if (status === 401) expect(result).toEqual({ state: 'paused', reason: 'HTTP_401', serverCode });
    await q.close(); const reopened = queue();
    expect(await reopened.read(EVENT)).toMatchObject({ lastError: `HTTP_${status}`, serverCode, receipt: null });
    expect((await reopened.list())[0].serverCode).toBe(serverCode); expect((await reopened.status()).head.serverCode).toBe(serverCode);
    const db = new Dexie(`osborn_pa_completion_outbox_v1:${A}`); db.version(1).stores({ commands: '++seq, &eventUuid, status' });
    try { expect(JSON.stringify(await db.commands.toArray())).not.toContain('private text'); } finally { db.close(); }
    if (result.state === 'blocked') {
      expect((await reopened.replayNext()).serverCode).toBe(serverCode);
      expect((await reopened.retryBlocked(EVENT)).serverCode).toBeNull();
    }
    expect(await reopened.replayNext()).toMatchObject({ state: 'acknowledged', serverCode: null });
    expect(await reopened.read(EVENT)).toMatchObject({ lastError: null, serverCode: null });
  });
  it.each([undefined, null, 409, {}, 'version_conflict', 'SECRET', 'VERSION_CONFLICT'.repeat(100)])
  ('rejects invalid server code %j', async code => {
    fetcher.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code } }) });
    const q = queue(); await q.enqueue(command());
    expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: 'HTTP_409', serverCode: null });
    expect((await q.read(EVENT)).serverCode).toBeNull(); expect((await q.dismissBlocked(EVENT)).status).toBe('dismissed');
  });
  it.each(['missing', 'syntax', 'network', 'receipt', 'hung'])('preserves definite HTTP rejection with %s error body', async defect => {
    const response = { ok: false, status: 409 };
    if (defect !== 'missing') response.json = async () => {
      if (defect === 'syntax') throw new SyntaxError('secret');
      if (defect === 'network') throw new TypeError('secret');
      if (defect === 'hung') return new Promise(() => {});
      return receipt();
    };
    fetcher.mockResolvedValueOnce(response); const q = queue({ requestTimeoutMs: 15 }); await q.enqueue(command());
    expect(await q.replayNext()).toMatchObject({ state: 'blocked', reason: 'HTTP_409', serverCode: null });
    expect(await q.read(EVENT)).toMatchObject({ status: 'blocked', receipt: null, lastError: 'HTTP_409', serverCode: null });
    if (defect === 'hung') expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  }, 1000);
  it.each([200, 401])('bounds a hung HTTP %s body and ignores it after same-ID recovery', async status => {
    const body = deferred();
    fetcher.mockResolvedValueOnce({ ok: status === 200, status, json: () => body.promise });
    const q = queue({ requestTimeoutMs: 15 }); await q.enqueue(command());
    expect(await q.replayNext()).toMatchObject({ state: status === 200 ? 'retryable' : 'paused',
      reason: status === 200 ? 'NETWORK_ERROR' : 'HTTP_401', serverCode: null });
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await q.read(EVENT)).toMatchObject({ status: 'pending', receipt: null, serverCode: null });
    expect((await q.replayNext()).state).toBe('acknowledged'); const saved = await q.read(EVENT);
    body.resolve(status === 200 ? receipt() : { error: { code: 'UNAUTHORIZED' } });
    await Promise.resolve(); expect(await q.read(EVENT)).toEqual(saved);
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  }, 1000);
  it('clears stale server code when retry is claimed and on a new network result', async () => {
    fetcher.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: { code: 'TEMPORARILY_UNAVAILABLE' } }) });
    const q = queue(); await q.enqueue(command()); await q.replayNext(); const waiting = deferred(), started = deferred();
    fetcher.mockImplementationOnce(() => { started.resolve(); return waiting.promise; });
    const retry = q.replayNext(); await started.promise;
    expect(await q.read(EVENT)).toMatchObject({ status: 'in_flight', lastError: null, serverCode: null });
    waiting.resolve({ ok: true, status: 200, json: async () => { throw new TypeError('lost'); } });
    expect(await retry).toMatchObject({ state: 'retryable', serverCode: null }); expect((await q.read(EVENT)).serverCode).toBeNull();
  });
  it.each([200, 409])('reclaims clock-rollback lease and fences late HTTP %s', async lateStatus => {
    let now = 1000; vi.spyOn(Date, 'now').mockImplementation(() => now); const waiting = deferred(), started = deferred();
    fetcher.mockImplementationOnce(() => { started.resolve(); return waiting.promise; });
    const q = queue({ leaseMs: 100 }), peer = queue({ leaseMs: 100 }); await q.enqueue(command());
    const replay = q.replayNext(); await started.promise; expect(await peer.replayNext()).toEqual({ state: 'busy' });
    now = 999; // remaining=101 > configured lease; no sleeping.
    expect((await peer.replayNext()).state).toBe('acknowledged');
    waiting.resolve(lateStatus === 200 ? ok() : { ok: false, status: 409 });
    expect(await replay).toEqual({ state: 'superseded' });
    expect(await peer.read(EVENT)).toMatchObject({ status: 'acknowledged', attempts: 2, lastError: null });
    expect(fetcher.mock.calls[1][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
});

describe('explicit storage persistence lifecycle (navigator doubles only)', () => {
  it('calls storage only explicitly, never at factory/open/enqueue', async () => {
    const storage = { persisted: vi.fn(async () => false), persist: vi.fn(async () => true) };
    vi.stubGlobal('navigator', { storage }); const q = queue(); await q.enqueue(command());
    expect(storage.persist).not.toHaveBeenCalled(); expect(storage.persisted).not.toHaveBeenCalled();
    expect(await q.persistenceStatus()).toBe('best-effort'); expect(storage.persist).not.toHaveBeenCalled();
    expect(await q.requestPersistence()).toBe('persistent');
    storage.persisted.mockResolvedValue(true); expect(await q.persistenceStatus()).toBe('persistent'); expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(['requestPersistence', 'persistenceStatus'])('handles unsupported/denied/throw in %s truthfully', async method => {
    const auth = vi.fn(), open = vi.spyOn(Dexie.prototype, 'open');
    const q = queue({ getAuthenticatedUser: auth }), name = method === 'requestPersistence' ? 'persist' : 'persisted';
    for (const storage of [undefined, {}, { [name]: true }]) {
      vi.stubGlobal('navigator', { storage }); expect(await q[method]()).toBe('unsupported');
    }
    for (const [value, expected] of [[false, 'best-effort'], [true, 'persistent'], [undefined, 'unknown'], ['true', 'unknown']]) {
      vi.stubGlobal('navigator', { storage: { [name]: async () => value } }); expect(await q[method]()).toBe(expected);
    }
    vi.stubGlobal('navigator', { storage: { [name]: async () => { throw new Error('private details'); } } });
    expect(await q[method]()).toBe('unknown');
    expect(open).not.toHaveBeenCalled(); expect(auth).not.toHaveBeenCalled();
  });
  it.each(['requestPersistence', 'persistenceStatus'])('fences %s before and after await', async method => {
    const waiting = deferred(), started = deferred(), api = vi.fn(() => { started.resolve(); return waiting.promise; });
    vi.stubGlobal('navigator', { storage: { persist: api, persisted: api } }); const q = queue();
    identity = { id: B }; await expect(q[method]()).rejects.toHaveProperty('code', 'PRINCIPAL_MISMATCH');
    identity = null; await expect(q[method]()).rejects.toHaveProperty('code', 'AUTH_REQUIRED'); expect(api).not.toHaveBeenCalled();
    identity = { id: A }; const result = q[method](); await started.promise; identity = { id: B }; waiting.resolve(true);
    await expect(result).rejects.toHaveProperty('code', 'PRINCIPAL_MISMATCH');
  });
  it.each(['requestPersistence', 'persistenceStatus'])('bounds hung %s and ignores late grant', async method => {
    const waiting = deferred(); vi.stubGlobal('navigator', { storage: { persist: () => waiting.promise, persisted: () => waiting.promise } });
    const q = queue({ requestTimeoutMs: 15 }); expect(await q[method]()).toBe('unknown'); waiting.resolve(true);
    vi.stubGlobal('navigator', { storage: { persisted: async () => false } }); expect(await q.persistenceStatus()).toBe('best-effort');
  }, 1000);
  it('close cancels concurrent persistence and replay waits without resolving adapters', async () => {
    const never = new Promise(() => {}), started = deferred(), persisted = deferred();
    vi.stubGlobal('navigator', { storage: { persist: () => { persisted.resolve(); return never; }, persisted: () => never } });
    const q = queue({ getAuthenticatedUser: () => { started.resolve(); return never; } });
    await q.enqueue(command()); const replay = q.replayNext(); await started.promise;
    const request = q.requestPersistence(), status = q.persistenceStatus();
    const requests = Promise.all([expect(request).rejects.toHaveProperty('code', 'CLOSED'), expect(status).rejects.toHaveProperty('code', 'CLOSED')]);
    await persisted.promise; await q.close(); expect(await replay).toEqual({ state: 'closed' }); await requests;
    expect(fetcher).not.toHaveBeenCalled();
  }, 1000);
});


describe('lease-expiry convergence', () => {
  it('converges after slow successful auth and POST without a successor claim', async () => {
    let now = 1000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const auth = vi.fn(async () => { now += 9000; return identity; });
    fetcher.mockImplementation(async (_url, init) => { now += 9000; return ok(JSON.parse(init.body)); });
    const q = queue({ getAuthenticatedUser: auth }); await q.enqueue(command());
    expect((await q.replayNext()).state).toBe('acknowledged');
    expect((await q.read(EVENT)).receipt).toEqual(receipt());
    expect(auth).toHaveBeenCalledTimes(4); expect(fetcher).toHaveBeenCalledTimes(1);
    expect(now).toBe(46000);
  });
  it('returns an idle head without a redundant second server auth', async () => {
    const auth = vi.fn().mockResolvedValueOnce(identity).mockRejectedValue(new Error('unnecessary auth'));
    const q = queue({ getAuthenticatedUser: auth });
    expect(await q.replayNext()).toEqual({ state: 'idle' });
    expect(auth).toHaveBeenCalledTimes(1); expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves a non-object local adapter failure without a secondary TypeError', async () => {
    const q = queue({ getActivePrincipal: () => { throw null; } });
    await expect(q.replayNext()).rejects.toBeNull();
  });
});
