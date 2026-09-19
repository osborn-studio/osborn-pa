// Real Dexie transactions over fake-indexeddb; synthetic auth/HTTP, not server proof.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAppStateOutbox } from '../lib/local/app-state-outbox.js';

const P = '11111111-1111-4111-8111-111111111111';
const Q = '22222222-2222-4222-8222-222222222222';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const R = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const S = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const K = 'project-priority-v2';
const stamp = '2026-09-17T01:02:03.123456+00:00';
const dbName = p => `osborn_pa_app_state_outbox_v1:${p}`;
const command = (patch = {}) => ({ key: K, operationId: A, expectedRevision: null,
  observedGeneration: 0, value: [{ title: 'candidate', nested: [1, true, null] }], ...patch });
const row = (patch = {}) => ({ key: K, value: [{ title: 'candidate', nested: [1, true, null] }],
  state_revision: R, updated_at: stamp, ...patch });
function response(data, status = 200, headers = {}) {
  return { status, headers: new Headers({ 'X-PA-Principal': P, 'X-PA-State-Protocol': 'cas-v2',
    ...(data?.state_revision ? { ETag: `"${data.state_revision}"` } : {}),
    ...(data?.operation_id ? { 'X-PA-Operation-ID': data.operation_id } : {}), ...headers }),
  json: async () => data };
}
const ack = (patch = {}) => response(row({ operation_id: A, replayed: false, ...patch }));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
let instances, fetcher;
function queue(options = {}) {
  const q = createAppStateOutbox({ principalId: P, getActivePrincipal: () => P,
    getAuthenticatedUser: async () => ({ id: P }), fetcher, ...options });
  instances.push(q); return q;
}
async function stored(work) {
  const db = new Dexie(dbName(P));
  db.version(1).stores({ operations: '++sequence, &operationId, key', metadata: '&key' });
  try { return await work(db); } finally { db.close(); }
}
beforeEach(() => { instances = []; fetcher = vi.fn(async (_url, init) => init.method === 'PUT' ? ack() : response(row())); });
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  await Promise.all(instances.map(q => q.close()));
  await Promise.all([P, Q].map(p => Dexie.delete(dbName(p))));
});

it('import and construction are lazy and never touch old storage', async () => {
  const open = vi.spyOn(indexedDB, 'open');
  const enumerate = vi.spyOn(indexedDB, 'databases');
  const timer = vi.spyOn(globalThis, 'setTimeout');
  vi.stubGlobal('localStorage', new Proxy({}, { get() { throw Error('old cache touched'); } }));
  const { createAppStateOutbox: freshFactory } = await import('../lib/local/app-state-outbox.js?lazy-proof');
  const q = freshFactory({ principalId: P, getActivePrincipal: () => P, getAuthenticatedUser: async () => ({ id: P }), fetcher });
  instances.push(q);
  expect(open).not.toHaveBeenCalled(); expect(enumerate).not.toHaveBeenCalled();
  expect(timer).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  await q.enqueue(command());
  expect(open.mock.calls.every(([name]) => name === dbName(P))).toBe(true);
});
it.each([K, 'milestones'])('persists detached immutable intent for %s before first await', async key => {
  const q = queue(); const input = command({ key }); const pending = q.enqueue(input);
  input.value[0].title = 'mutated'; input.expectedRevision = R;
  const saved = await pending; expect(saved.value[0].title).toBe('candidate');
  expect(saved.expectedRevision).toBe(null); saved.value[0].title = 'view mutation';
  const snapshot = await q.snapshot(key);
  expect(snapshot).toMatchObject({ generation: 1, cloud: null, cloudFresh: false });
  expect(snapshot.operations[0].value[0].title).toBe('candidate');
  await q.close(); expect((await queue().read(A)).value[0].title).toBe('candidate');
});
it.each([undefined, NaN, Infinity, () => 1, -0, 1n, new Date(), Symbol('x')])('rejects lossy JSON member %s', async bad => {
  await expect(queue().enqueue(command({ value: [{ bad }] }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
});
it('rejects cycles, holes, accessors, hidden fields, symbols and invalid input tokens', async () => {
  const cyclic = {}; cyclic.self = cyclic;
  const getter = vi.fn(() => 1); const accessor = {}; Object.defineProperty(accessor, 'x', { get: getter, enumerable: true });
  const hidden = {}; Object.defineProperty(hidden, 'x', { value: 1 });
  for (const value of [[cyclic], [{ bad: new Array(1) }], [accessor], [hidden], [{ [Symbol('x')]: 1 }], [1], null]) {
    await expect(queue().enqueue(command({ value }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  }
  expect(getter).not.toHaveBeenCalled();
  for (const patch of [{ key: 'old' }, { operationId: A.toUpperCase() }, { expectedRevision: undefined },
    { expectedRevision: R.toUpperCase() }, { observedGeneration: -1 }, { observedGeneration: 0.5 }]) {
    await expect(queue().enqueue(command(patch))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  }
});
it.each([{ principalId: A.toUpperCase() }, { leaseMs: Infinity }, { requestTimeoutMs: NaN },
  { leaseMs: 100, requestTimeoutMs: 100 }, { leaseMs: 0 }, { leaseMs: 86400001 }])('rejects invalid options %j', options => {
  expect(() => queue(options)).toThrow('INVALID_OPTIONS');
});
it('same ID original input is idempotent after generation changes; changed input cannot mutate', async () => {
  const q = queue(); const first = await q.enqueue(command()); await q.refresh(K);
  expect(await q.enqueue(command())).toEqual(first);
  await expect(q.enqueue(command({ observedGeneration: 1 }))).rejects.toMatchObject({ code: 'OPERATION_CHANGED' });
  await expect(q.enqueue(command({ value: [] }))).rejects.toMatchObject({ code: 'OPERATION_CHANGED' });
  expect((await q.snapshot(K)).operations).toHaveLength(1);
});
it('real transactions serialize stale tabs and preserve loser as a durable conflict', async () => {
  const one = queue(), two = queue();
  const results = await Promise.all([one.enqueue(command()), two.enqueue(command({ operationId: B }))]);
  expect(results.map(r => r.status).sort()).toEqual(['conflict', 'pending']);
  const snapshot = await one.snapshot(K); expect(snapshot.generation).toBe(2);
  expect(snapshot.operations[1]).toMatchObject({ status: 'conflict', reason: 'LOCAL_GENERATION_CONFLICT' });
  await one.close(); await two.close(); expect((await queue().snapshot(K)).operations).toHaveLength(2);
});
it('isolates principals in dedicated databases', async () => {
  await queue().enqueue(command());
  const other = queue({ principalId: Q, getActivePrincipal: () => Q, getAuthenticatedUser: async () => ({ id: Q }) });
  expect(await other.read(A)).toBe(null); expect((await other.snapshot(K)).generation).toBe(0);
});
it('old GET and reopening never replace pending projection or claim cached freshness', async () => {
  const q = queue(); await q.enqueue(command()); await q.close();
  fetcher.mockResolvedValue(response(row({ value: [{ title: 'old' }] })));
  const reopened = queue(); expect((await reopened.refresh(K)).cloudFresh).toBe(true);
  const s = await reopened.snapshot(K); expect(s.cloud.value[0].title).toBe('old');
  expect(s.operations[0].value[0].title).toBe('candidate'); expect(s.cloudFresh).toBe(false);
});
it('discards GET when local generation changes or a later refresh has started', async () => {
  const q = queue(); const delayed = deferred(), started = deferred();
  fetcher.mockImplementationOnce(() => { started.resolve(); return delayed.promise; });
  const read = q.refresh(K); await started.promise; await q.enqueue(command()); delayed.resolve(response(row()));
  expect(await read).toMatchObject({ cloudFresh: false, error: 'STALE_REFRESH' });
  expect((await q.snapshot(K)).cloud).toBe(null);
  const d = deferred(), start = deferred(); fetcher.mockImplementationOnce(() => { start.resolve(); return d.promise; });
  const older = q.refresh(K); await start.promise; await q.refresh(K);
  d.resolve(response(row({ state_revision: S }))); expect((await older).error).toBe('STALE_REFRESH');
  expect((await q.snapshot(K)).cloud.state_revision).toBe(R);
});
it('sends original strict precondition after 503 and timeout, never substitutes GET revision', async () => {
  const q = queue({ leaseMs: 500, requestTimeoutMs: 30 });
  await q.enqueue(command({ expectedRevision: S }));
  fetcher.mockResolvedValueOnce(response({ error: 'protocol_unavailable' }, 503));
  expect((await q.replayNext(K)).state).toBe('retryable'); await q.refresh(K);
  fetcher.mockImplementationOnce(() => new Promise(() => {}));
  expect((await q.replayNext(K)).state).toBe('retryable');
  expect((await q.replayNext(K)).state).toBe('acknowledged');
  const writes = fetcher.mock.calls.filter(([, init]) => init.method === 'PUT');
  expect(writes).toHaveLength(3);
  for (const [url, init] of writes) {
    expect(url).toBe(`/api/app-state?key=${K}`); expect(init.body).toBe(JSON.stringify({ value: (await q.read(A)).value }));
    expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
    expect(init.headers).toMatchObject({ 'If-Match': `"${S}"`, 'X-PA-Operation-ID': A, 'X-PA-State-Protocol': 'cas-v2', 'X-PA-Expected-Principal': P });
    expect(init.headers.Authorization).toBeUndefined();
  }
});
it('historical replay receipt stays separate from newer GET; failed refresh never resends ACK', async () => {
  const q = queue(); await q.enqueue(command());
  fetcher.mockResolvedValueOnce(ack({ replayed: true })).mockResolvedValueOnce(response(row({ value: [{ latest: true }], state_revision: S })));
  const result = await q.replayNext(K);
  expect(result).toMatchObject({ state: 'acknowledged', response: { status: 200, data: { state_revision: R } }, cloudFresh: true, cloud: { state_revision: S } });
  expect((await q.read(A)).receipt.state_revision).toBe(R);
  await q.enqueue(command({ operationId: B, observedGeneration: (await q.snapshot(K)).generation, expectedRevision: S }));
  fetcher.mockResolvedValueOnce(ack({ operation_id: B })).mockRejectedValueOnce(new Error('private diagnostic'));
  expect(await q.replayNext(K)).toMatchObject({ state: 'acknowledged', cloudFresh: false, cloudError: 'NETWORK_ERROR' });
  const count = fetcher.mock.calls.length; expect((await q.replayNext(K)).state).toBe('idle'); expect(fetcher).toHaveBeenCalledTimes(count);
});
it.each([[412, { error: 'state_conflict', operation_id: A, replayed: false }, 'conflict', 'STATE_CONFLICT'],
  [409, { error: 'operation_changed' }, 'blocked', 'OPERATION_CHANGED'],
  [200, { garbage: 'private' }, 'blocked', 'INVALID_RECEIPT']])('preserves intent and stops same-key FIFO after %s', async (status, data, state, reason) => {
  const q = queue(); await q.enqueue(command()); await q.enqueue(command({ operationId: B, observedGeneration: 1 }));
  fetcher.mockResolvedValueOnce(response(data, status)); expect(await q.replayNext(K)).toMatchObject({ state, reason });
  expect((await q.read(A)).value).toEqual(command().value);
  const n = fetcher.mock.calls.length; expect((await q.replayNext(K)).state).toBe(state); expect(fetcher).toHaveBeenCalledTimes(n);
  await q.enqueue(command({ key: 'milestones', operationId: S }));
  fetcher.mockResolvedValueOnce(ack({ key: 'milestones', operation_id: S })).mockResolvedValueOnce(response(row({ key: 'milestones' })));
  expect((await q.replayNext('milestones')).state).toBe('acknowledged');
});
it('fresh auth before claim and before send; a live failure releases lease without private delivery', async () => {
  const auth = vi.fn().mockResolvedValueOnce({ id: P }).mockResolvedValueOnce({ id: Q });
  const q = queue({ getAuthenticatedUser: auth }); await q.enqueue(command());
  expect(await q.replayNext(K)).toMatchObject({ state: 'paused', operation: null });
  expect(fetcher).not.toHaveBeenCalled(); expect((await q.read(A)).status).toBe('pending');
});
it.each(['auth', 'fetch', 'json'])('fences account change at %s await and close revokes permanently', async boundary => {
  let active = P; const d = deferred(), started = deferred();
  const q = queue({ getActivePrincipal: () => active, getAuthenticatedUser: async () => {
    if (boundary === 'auth') { started.resolve(); await d.promise; } return { id: P };
  } });
  fetcher.mockImplementation(async () => {
    if (boundary === 'fetch') { started.resolve(); await d.promise; }
    const res = response(row()); if (boundary === 'json') res.json = async () => { started.resolve(); await d.promise; return row(); };
    return res;
  });
  const read = q.refresh(K); const rejected = expect(read).rejects.toMatchObject({ code: 'PRINCIPAL_MISMATCH' });
  await started.promise; active = Q; d.resolve(); await rejected;
  await q.close(); active = P; await expect(q.snapshot(K)).rejects.toMatchObject({ code: 'CLOSED' });
});
it('storage rejection carries recoverable snapshotted input and no false save', async () => {
  const q = queue(); await q.snapshot(K);
  const original = IDBObjectStore.prototype.add;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
    if (this.name === 'operations') throw new Error('private storage diagnostic');
    return original.apply(this, args);
  });
  await expect(q.enqueue(command())).rejects.toMatchObject({ code: 'STORAGE_FAILED', input: command(), message: 'STORAGE_FAILED' });
  spy.mockRestore(); expect((await q.snapshot(K)).operations).toHaveLength(0); expect((await q.snapshot(K)).generation).toBe(0);
});

it('aborted IDB transaction rolls back candidate AND generation', async () => {
  const q = queue(); await q.snapshot(K);
  const original = IDBObjectStore.prototype.add;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
    const request = original.apply(this, args);
    if (this.name === 'operations') request.addEventListener('success', () => this.transaction.abort());
    return request;
  });
  await expect(q.enqueue(command())).rejects.toMatchObject({ code: 'STORAGE_FAILED', input: command() });
  spy.mockRestore(); expect(await q.read(A)).toBe(null); expect((await q.snapshot(K)).generation).toBe(0);
});
it('IDB open failure is safe, recoverable and never saved', async () => {
  const spy = vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('private diagnostic'); });
  await expect(queue().enqueue(command())).rejects.toMatchObject({ code: 'STORAGE_FAILED', input: command() });
  spy.mockRestore(); expect((await queue().snapshot(K)).operations).toEqual([]);
});
it('identity change inside an IDB read aborts admission and suppresses private snapshot', async () => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); await q.snapshot(K);
  const original = IDBObjectStore.prototype.get;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (...args) {
    const request = original.apply(this, args);
    if (this.name === 'metadata') request.addEventListener('success', () => { active = Q; });
    return request;
  });
  await expect(q.enqueue(command())).rejects.toMatchObject({ code: 'PRINCIPAL_MISMATCH' });
  spy.mockRestore(); active = P; expect(await q.read(A)).toBe(null);
});
it('identity change after IDB add aborts the transaction, not merely private delivery', async () => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); await q.snapshot(K);
  const original = IDBObjectStore.prototype.add;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
    const request = original.apply(this, args);
    if (this.name === 'operations') request.addEventListener('success', () => { active = Q; });
    return request;
  });
  await expect(q.enqueue(command())).rejects.toMatchObject({ code: 'PRINCIPAL_MISMATCH' });
  spy.mockRestore(); active = P; expect(await q.read(A)).toBe(null); expect((await q.snapshot(K)).generation).toBe(0);
});
it('finite lease blocks a peer, expires, and fences old late settlement after takeover', async () => {
  const first = queue({ leaseMs: 1000, requestTimeoutMs: 500 }), second = queue();
  await first.enqueue(command()); const d = deferred(), start = deferred();
  fetcher.mockImplementationOnce(() => { start.resolve(); return d.promise; });
  const replay = first.replayNext(K); await start.promise;
  expect((await second.replayNext(K)).state).toBe('busy');
  const before = await second.snapshot(K); const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 1001);
  expect((await second.replayNext(K)).state).toBe('acknowledged');
  const after = await second.snapshot(K); expect(after.generation).toBeGreaterThan(before.generation);
  d.resolve(ack({ state_revision: S })); expect((await replay).state).toBe('superseded');
  expect(await second.snapshot(K)).toEqual(after); expect((await second.read(A)).receipt.state_revision).toBe(R);
});
it('lease-only bookkeeping does not alter snapshot generation', async () => {
  const q = queue(); await q.enqueue(command()); const before = await q.snapshot(K);
  await stored(db => db.operations.where('operationId').equals(A).modify({ fence: 55, leaseUntil: 123 }));
  expect(await q.snapshot(K)).toEqual(before);
});
it.each(['fetch', 'json'])('close during %s immediately revokes and safely releases lease; late work is ignored', async boundary => {
  const q = queue(); await q.enqueue(command()); const d = deferred(), start = deferred(); const parsed = vi.fn();
  fetcher.mockImplementationOnce(async () => {
    if (boundary === 'fetch') { start.resolve(); await d.promise; }
    const res = ack(); res.json = async () => {
      parsed(); if (boundary === 'json') { start.resolve(); await d.promise; } return row({ operation_id: A, replayed: false });
    }; return res;
  });
  const replay = q.replayNext(K); await start.promise; const closing = q.close();
  await expect(q.read(A)).rejects.toMatchObject({ code: 'CLOSED' });
  await closing; expect(await replay).toMatchObject({ state: 'closed', operation: null, response: null });
  d.resolve(); await new Promise(resolve => setTimeout(resolve, 0));
  if (boundary === 'fetch') expect(parsed).not.toHaveBeenCalled();
  const reopened = queue(); expect((await reopened.read(A)).status).toBe('pending');
  expect((await reopened.replayNext(K)).state).toBe('acknowledged');
});
it('auth has a bounded deadline and cannot send after timeout', async () => {
  const d = deferred(); const q = queue({ leaseMs: 200, requestTimeoutMs: 20, getAuthenticatedUser: () => d.promise });
  await q.enqueue(command()); expect(await q.replayNext(K)).toMatchObject({ state: 'paused', reason: 'AUTH_UNAVAILABLE', operation: null });
  d.resolve({ id: P }); await Promise.resolve(); expect(fetcher).not.toHaveBeenCalled();
});
it('refresh checks live getUser and never accepts a session object as a verified user', async () => {
  const auth = vi.fn(async () => ({ session: { user: { id: P } } })); const q = queue({ getAuthenticatedUser: auth });
  await expect(q.refresh(K)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' }); expect(fetcher).not.toHaveBeenCalled();
});
it.each([401, 408, 429, 500, 503])('malformed HTTP %s body retains status and no private diagnostics', async status => {
  const q = queue(); await q.enqueue(command());
  fetcher.mockResolvedValueOnce({ status, json: async () => { throw new Error('private diagnostic'); } });
  const result = await q.replayNext(K); expect(result.state).toBe(status === 401 ? 'paused' : 'retryable');
  expect((await q.read(A)).responseStatus).toBe(status); expect(JSON.stringify(result)).not.toContain('private diagnostic');
  expect((await q.read(A)).status).toBe('pending');
});
it('error body timeout preserves known 503; late body cannot change state', async () => {
  const q = queue({ leaseMs: 200, requestTimeoutMs: 20 }); await q.enqueue(command()); const d = deferred();
  fetcher.mockResolvedValueOnce({ status: 503, json: () => d.promise });
  expect(await q.replayNext(K)).toMatchObject({ state: 'retryable', reason: 'HTTP_503', response: { status: 503, data: null } });
  d.resolve({ error: 'private diagnostic' }); expect((await q.read(A)).reason).toBe('HTTP_503');
});
it('principal_changed keeps original pending and returns no private data', async () => {
  const q = queue(); await q.enqueue(command()); fetcher.mockResolvedValueOnce(response({ error: 'principal_changed' }, 409));
  expect(await q.replayNext(K)).toMatchObject({ state: 'paused', operation: null, response: null }); expect((await q.read(A)).status).toBe('pending');
});
it('ack persists when post-ack auth fails, with no private delivery or resending', async () => {
  const auth = vi.fn().mockResolvedValueOnce({ id: P }).mockResolvedValueOnce({ id: P })
    .mockResolvedValueOnce({ id: P }).mockResolvedValueOnce(null).mockResolvedValue({ id: P });
  const q = queue({ getAuthenticatedUser: auth }); await q.enqueue(command());
  expect(await q.replayNext(K)).toMatchObject({ state: 'paused', operation: null, response: null });
  expect((await q.read(A)).status).toBe('acknowledged'); expect((await q.replayNext(K)).state).toBe('idle'); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('explicit later original revision remains a server conflict after earlier intent is acknowledged', async () => {
  const q = queue(); await q.enqueue(command()); await q.enqueue(command({ operationId: B, observedGeneration: 1, expectedRevision: S }));
  expect((await q.replayNext(K)).state).toBe('acknowledged');
  fetcher.mockResolvedValueOnce(response({ error: 'state_conflict', operation_id: B, replayed: true }, 412));
  expect((await q.replayNext(K)).state).toBe('conflict');
  expect(fetcher.mock.calls.at(-1)[1].headers['If-Match']).toBe(`"${S}"`);
  expect((await q.snapshot(K)).operations.map(o => o.status)).toEqual(['acknowledged', 'conflict']);
});
it('valid absent-row GET allows only null value/revision/timestamp and no ETag', async () => {
  const q = queue(); fetcher.mockResolvedValueOnce(response(row({ value: null, state_revision: null, updated_at: null })));
  expect(await q.refresh(K)).toMatchObject({ cloudFresh: true, cloud: { value: null, state_revision: null, updated_at: null } });
  await q.enqueue(command({ observedGeneration: (await q.snapshot(K)).generation }));
  await q.replayNext(K); expect(fetcher.mock.calls[1][1].headers['If-None-Match']).toBe('*');
});
it.each([
  ['wrong principal', {}, { 'X-PA-Principal': Q }], ['legacy', {}, { 'X-PA-State-Protocol': 'cas-v1' }],
  ['weak ETag', {}, { ETag: `W/"${R}"` }], ['wrong ETag', {}, { ETag: `"${S}"` }],
  ['wrong key', { key: 'milestones' }, {}], ['null revision', { state_revision: null }, {}],
  ['invalid date', { updated_at: 'bad' }, {}], ['null timestamp', { updated_at: null }, {}],
  ['wrong value shape', { value: [1] }, {}], ['partial absent row', { value: null }, {}],
])('strict GET rejects %s and preserves intents', async (_label, patch, headers) => {
  const q = queue(); await q.enqueue(command()); fetcher.mockResolvedValueOnce(response(row(patch), 200, headers));
  await expect(q.refresh(K)).rejects.toMatchObject({ code: 'INVALID_RECEIPT' });
  expect((await q.snapshot(K)).cloud).toBe(null); expect((await q.read(A)).status).toBe('pending');
});
it.each([
  ['missing operation', { operation_id: undefined }, {}], ['wrong operation', { operation_id: B }, {}],
  ['missing replayed', { replayed: undefined }, {}], ['wrong replayed', { replayed: 1 }, {}],
  ['different value', { value: [] }, {}], ['wrong operation header', {}, { 'X-PA-Operation-ID': B }],
  ['weak ETag', {}, { ETag: `W/"${R}"` }], ['wrong principal', {}, { 'X-PA-Principal': Q }],
])('strict receipt rejects %s without deleting original input', async (_label, patch, headers) => {
  const q = queue(); await q.enqueue(command()); fetcher.mockResolvedValueOnce(response(row({ operation_id: A, replayed: false, ...patch }), 200, headers));
  expect(await q.replayNext(K)).toMatchObject({ state: 'blocked', reason: 'INVALID_RECEIPT' });
  expect((await q.read(A)).value).toEqual(command().value); expect((await q.snapshot(K)).cloud).toBe(null);
});
it('a stale lease holder cannot settle while the newer holder is still in flight', async () => {
  const one = queue({ leaseMs: 1000, requestTimeoutMs: 500 }), two = queue(); await one.enqueue(command());
  const d1 = deferred(), start1 = deferred(), d2 = deferred(), start2 = deferred();
  fetcher.mockImplementationOnce(() => { start1.resolve(); return d1.promise; })
    .mockImplementationOnce(() => { start2.resolve(); return d2.promise; });
  const first = one.replayNext(K); await start1.promise;
  const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 1001);
  const second = two.replayNext(K); await start2.promise;
  const current = await two.snapshot(K); d1.resolve(ack({ state_revision: S }));
  expect((await first).state).toBe('superseded'); expect(await two.snapshot(K)).toEqual(current);
  expect((await two.read(A)).status).toBe('in_flight');
  d2.resolve(ack()); expect((await second).state).toBe('acknowledged'); expect((await two.read(A)).receipt.state_revision).toBe(R);
});
it.each(['fetch', 'json'])('replay account mismatch at %s releases owned lease without private data', async boundary => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); await q.enqueue(command());
  const d = deferred(), start = deferred(); fetcher.mockImplementationOnce(async () => {
    if (boundary === 'fetch') { start.resolve(); await d.promise; }
    const res = ack(); if (boundary === 'json') res.json = async () => { start.resolve(); await d.promise; return row({ operation_id: A, replayed: false }); };
    return res;
  });
  const replay = q.replayNext(K); await start.promise; active = Q; d.resolve();
  expect(await replay).toMatchObject({ state: 'paused', reason: 'PRINCIPAL_MISMATCH', operation: null, response: null });
  const fresh = queue(); expect((await fresh.read(A)).status).toBe('pending'); await q.close();
});
it('identity switch at commit suppresses delivery even if the durable commit already succeeded', async () => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); await q.snapshot(K);
  const original = IDBObjectStore.prototype.add;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
    if (this.name === 'operations') this.transaction.addEventListener('complete', () => { active = Q; });
    return original.apply(this, args);
  });
  await expect(q.enqueue(command())).rejects.toMatchObject({ code: 'PRINCIPAL_MISMATCH' });
  spy.mockRestore(); await q.close();
  const fresh = queue(); expect((await fresh.read(A)).status).toBe('pending');
  expect((await fresh.enqueue(command())).operationId).toBe(A); expect((await fresh.snapshot(K)).operations).toHaveLength(1);
});
it('never performs auth or HTTP inside an IDB transaction', async () => {
  const auth = vi.fn(async () => { expect(Dexie.currentTransaction).toBe(null); return { id: P }; });
  fetcher.mockImplementation(async (_url, init) => { expect(Dexie.currentTransaction).toBe(null); return init.method === 'PUT' ? ack() : response(row()); });
  const q = queue({ getAuthenticatedUser: auth }); await q.enqueue(command());
  expect((await q.replayNext(K)).state).toBe('acknowledged'); expect(auth).toHaveBeenCalledTimes(4);
});
it('rejects unsupported success and unchanged revision receipt', async () => {
  const q = queue(); await q.enqueue(command({ expectedRevision: R })); fetcher.mockResolvedValueOnce(ack());
  expect(await q.replayNext(K)).toMatchObject({ state: 'blocked', reason: 'INVALID_RECEIPT' });
  await q.enqueue(command({ key: 'milestones', operationId: B }));
  fetcher.mockResolvedValueOnce(response(row({ key: 'milestones', operation_id: B, replayed: false }), 201));
  expect(await q.replayNext('milestones')).toMatchObject({ state: 'blocked', reason: 'INVALID_RECEIPT' });
});
it('body-stream network failure is retryable under the same ID; malformed JSON success is blocked', async () => {
  const q = queue(); await q.enqueue(command());
  fetcher.mockResolvedValueOnce({ ...ack(), json: async () => { throw new TypeError('synthetic stream lost'); } });
  expect(await q.replayNext(K)).toMatchObject({ state: 'retryable', reason: 'NETWORK_ERROR', response: { status: 200 } });
  expect((await q.read(A)).status).toBe('pending');
  fetcher.mockResolvedValueOnce({ ...ack(), json: async () => { throw new SyntaxError('synthetic malformed JSON'); } });
  expect(await q.replayNext(K)).toMatchObject({ state: 'blocked', reason: 'INVALID_RECEIPT' });
  expect(fetcher.mock.calls.map(([, init]) => init.headers['X-PA-Operation-ID'])).toEqual([A, A]);
});
it('unsupported success remains blocked even if its body hangs until deadline', async () => {
  const q = queue({ leaseMs: 200, requestTimeoutMs: 20 }); await q.enqueue(command());
  fetcher.mockResolvedValueOnce({ status: 201, json: () => new Promise(() => {}) });
  expect(await q.replayNext(K)).toMatchObject({ state: 'blocked', reason: 'INVALID_RECEIPT', response: { status: 201 } });
});

it.each(['TypeError', 'AbortError'])('actual Response body %s preserves original intent and recovers historical receipt', async name => {
  const q = queue(); const input = command({ expectedRevision: S }); const admitted = await q.enqueue(input);
  const stream = new ReadableStream({ start(controller) {
    controller.error(name === 'TypeError' ? new TypeError('private stream disconnect') : new DOMException('private abort', 'AbortError'));
  } });
  fetcher.mockResolvedValueOnce(new Response(stream, { status: 200, headers: ack().headers }));
  expect(await q.replayNext(K)).toMatchObject({ state: 'retryable', reason: 'NETWORK_ERROR', response: { status: 200, data: null } });
  expect(await q.read(A)).toMatchObject({ ...admitted, status: 'pending', attempts: 1, reason: 'NETWORK_ERROR', responseStatus: 200 });
  expect((await q.snapshot(K)).generation).toBe(3);
  await q.close(); const reopened = queue();
  // Synthetic remote has already committed R and advanced to a later state S.
  fetcher.mockResolvedValueOnce(ack({ replayed: true })).mockResolvedValueOnce(response(row({ value: [{ latest: true }], state_revision: S })));
  expect(await reopened.replayNext(K)).toMatchObject({ state: 'acknowledged', response: { data: { state_revision: R, replayed: true } },
    cloud: { state_revision: S, value: [{ latest: true }] }, cloudFresh: true });
  const writes = fetcher.mock.calls.filter(([, init]) => init.method === 'PUT').map(([, init]) => init);
  expect(writes).toHaveLength(2);
  for (const write of writes) expect(write).toMatchObject({ body: admitted.body, headers: { 'X-PA-Operation-ID': A, 'If-Match': `"${S}"` } });
  expect((await reopened.replayNext(K)).state).toBe('idle'); expect(fetcher).toHaveBeenCalledTimes(3);
});

it.each([401, 408, 429, 503, 400, 409, 412].flatMap(status => ['TypeError', 'AbortError', 'SyntaxError', 'timeout'].map(kind => [status, kind])))
('known HTTP %s keeps its classification with %s body failure', async (status, kind) => {
  const q = queue({ leaseMs: 1000, requestTimeoutMs: 40 }); const admitted = await q.enqueue(command());
  fetcher.mockResolvedValueOnce({ status, json: () => {
    if (kind === 'timeout') return new Promise(() => {});
    throw Object.assign(new Error('private body diagnostic'), { name: kind });
  } });
  const state = status === 401 ? 'paused' : [408, 429, 503].includes(status) ? 'retryable' : 'blocked';
  const result = await q.replayNext(K);
  expect(result.state).toBe(state); expect(JSON.stringify(result)).not.toContain('private body diagnostic');
  expect(await q.read(A)).toMatchObject({ ...admitted, status: state === 'blocked' ? 'blocked' : 'pending', attempts: 1,
    reason: status === 401 ? 'AUTH_REQUIRED' : `HTTP_${status}`, responseStatus: status });
  expect((await q.snapshot(K)).generation).toBe(3);
});

it.each(['mismatch', 'null', 'reject', 'timeout'])('third auth lookup %s prevents terminal settlement and private delivery', async kind => {
  const auth = vi.fn().mockResolvedValueOnce({ id: P }).mockResolvedValueOnce({ id: P }).mockImplementationOnce(() => {
    if (kind === 'reject') throw new Error('private auth diagnostic');
    if (kind === 'timeout') return new Promise(() => {});
    return Promise.resolve(kind === 'null' ? null : { id: Q });
  });
  const q = queue({ getAuthenticatedUser: auth, leaseMs: 1000, requestTimeoutMs: 40 });
  const admitted = await q.enqueue(command());
  expect(await q.replayNext(K)).toMatchObject({ state: 'paused', operation: null, response: null, cloud: null, cloudFresh: false });
  expect(auth).toHaveBeenCalledTimes(3); expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await q.read(A)).toEqual({ ...admitted, attempts: 1 });
  expect((await q.snapshot(K)).generation).toBe(3);
  await q.close(); const fresh = queue();
  fetcher.mockResolvedValueOnce(ack({ replayed: true })).mockResolvedValueOnce(response(row({ state_revision: S, value: [{ latest: true }] })));
  expect(await fresh.replayNext(K)).toMatchObject({ state: 'acknowledged', response: { data: { state_revision: R, replayed: true } }, cloud: { state_revision: S } });
  const writes = fetcher.mock.calls.filter(([, init]) => init.method === 'PUT');
  expect(writes).toHaveLength(2); expect(writes[1][1].body).toBe(admitted.body); expect(writes[1][1].headers).toEqual(writes[0][1].headers);
});

it.each(['ack', 'conflict', 'blocked'])('live user changes during JSON despite active hint A: no %s terminal commit', async outcome => {
  let live = P; const auth = vi.fn(async () => ({ id: live }));
  const q = queue({ getAuthenticatedUser: auth }); const admitted = await q.enqueue(command());
  const res = outcome === 'ack' ? ack() : outcome === 'conflict'
    ? response({ error: 'state_conflict', operation_id: A, replayed: false }, 412)
    : response({ error: 'operation_changed' }, 409);
  const json = res.json; res.json = async () => { const data = await json(); live = Q; return data; };
  fetcher.mockResolvedValueOnce(res);
  expect(await q.replayNext(K)).toMatchObject({ state: 'paused', reason: 'PRINCIPAL_MISMATCH', operation: null, response: null, cloud: null });
  expect(auth).toHaveBeenCalledTimes(3); expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await q.read(A)).toEqual({ ...admitted, attempts: 1 });
  expect((await q.snapshot(K)).generation).toBe(3);
});

it.each(['abort', 'identity'])('native IDB request injection during terminal settlement: %s preserves pending input', async boundary => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); const admitted = await q.enqueue(command());
  const original = IDBObjectStore.prototype.put;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (...args) {
    const request = original.apply(this, args);
    if (this.name === 'operations' && args[0].status === 'acknowledged') request.addEventListener('success', () => {
      if (boundary === 'abort') this.transaction.abort(); else active = Q;
    });
    return request;
  });
  if (boundary === 'abort') await expect(q.replayNext(K)).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
  else expect(await q.replayNext(K)).toMatchObject({ state: 'paused', operation: null, response: null, cloud: null });
  spy.mockRestore(); await q.close(); const reopened = queue();
  expect(await reopened.read(A)).toEqual({ ...admitted, attempts: 1 });
  expect((await reopened.snapshot(K)).generation).toBe(3); expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher.mockResolvedValueOnce(ack({ replayed: true }));
  expect((await reopened.replayNext(K)).state).toBe('acknowledged');
});

it('close during third live auth lookup suppresses late verification and terminal commit', async () => {
  const start = deferred(), d = deferred();
  const auth = vi.fn().mockResolvedValueOnce({ id: P }).mockResolvedValueOnce({ id: P })
    .mockImplementationOnce(() => { start.resolve(); return d.promise; });
  const q = queue({ getAuthenticatedUser: auth }); const admitted = await q.enqueue(command());
  const replay = q.replayNext(K); await start.promise; await q.close();
  expect(await replay).toMatchObject({ state: 'closed', operation: null, response: null, cloud: null });
  d.resolve({ id: P }); await new Promise(resolve => setTimeout(resolve, 0));
  expect(fetcher).toHaveBeenCalledTimes(1);
  const reopened = queue(); expect(await reopened.read(A)).toEqual({ ...admitted, attempts: 1 });
  expect((await reopened.snapshot(K)).generation).toBe(3);
});

it('blocks exact upgrade rejection without changing intent or replaying a blocked head', async () => {
  fetcher.mockResolvedValue(response({ error:'upgrade_required', required_protocol:'cas-v2' }, 409));
  const q = queue(), original = await q.enqueue(command());
  const result = await q.replayNext(K);
  expect(result).toMatchObject({ state:'blocked', reason:'UPGRADE_REQUIRED' });
  const blocked = await q.read(A);
  for (const field of ['operationId','expectedRevision','body','value','protocol','observedGeneration']) expect(blocked[field]).toEqual(original[field]);
  expect(blocked.receipt).toBeNull(); expect(blocked.resolution).toBeUndefined();
  await q.replayNext(K); await q.replayNext(K); expect(fetcher).toHaveBeenCalledOnce();
  await expect(q.prepareResolution(K)).rejects.toBeTruthy();
});
it.each([
  [409, {}, {}, 'HTTP_409'],
  [409, {error:'upgrade_required'}, {}, 'HTTP_409'],
  [409, {error:'upgrade_required',required_protocol:'cas-v2',extra:true}, {}, 'HTTP_409'],
  [409, {error:'upgrade_required',required_protocol:'cas-v2'}, {'X-PA-Principal':Q}, 'HTTP_409'],
  [500, {error:'upgrade_required',required_protocol:'cas-v2'}, {}, 'HTTP_500'],
])('upgrade classification keeps generic HTTP %s conservative', async (status,body,headers,reason)=>{
  fetcher.mockResolvedValue(response(body,status,headers));const q=queue();await q.enqueue(command());
  expect((await q.replayNext(K)).reason).toBe(reason);expect((await q.read(A)).receipt).toBeNull();
});
it('late exact upgrade JSON after deadline cannot reclassify a generic blocked operation', async()=>{
  const body=deferred();const res=response(null,409);res.json=()=>body.promise;fetcher.mockResolvedValue(res);
  const q=queue({requestTimeoutMs:20});await q.enqueue(command());
  expect(await q.replayNext(K)).toMatchObject({state:'blocked',reason:'HTTP_409'});
  const before=await q.read(A);body.resolve({error:'upgrade_required',required_protocol:'cas-v2'});
  await new Promise(resolve=>setTimeout(resolve,0));expect(await q.read(A)).toEqual(before);
  await q.replayNext(K);expect(fetcher).toHaveBeenCalledOnce();
});
it('live account mismatch during exact upgrade body does not commit a terminal result', async()=>{
  let current=P;const body=deferred(),entered=deferred();const res=response(null,409);
  res.json=()=>{entered.resolve();return body.promise;};fetcher.mockResolvedValue(res);
  const q=queue({getAuthenticatedUser:async()=>({id:current})});await q.enqueue(command());
  const pending=q.replayNext(K);await entered.promise;current=Q;body.resolve({error:'upgrade_required',required_protocol:'cas-v2'});
  expect(await pending).toMatchObject({state:'paused',reason:'PRINCIPAL_MISMATCH'});
  expect((await q.read(A)).status).toBe('pending');expect((await q.read(A)).reason).not.toBe('UPGRADE_REQUIRED');
});
