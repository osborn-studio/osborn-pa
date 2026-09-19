// Real Dexie transactions, synthetic HTTP/auth; native browser proof is separate.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createAppStateOutbox } from '../lib/local/app-state-outbox.js';
const P = '11111111-1111-4111-8111-111111111111';
const Q = '22222222-2222-4222-8222-222222222222';
const K = 'project-priority-v2', M = 'milestones';
const uid = () => crypto.randomUUID();
const name = p => `osborn_pa_app_state_outbox_v1:${p}`;
const schema = { operations: '++sequence, &operationId, key', metadata: '&key' };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
let instances, fetcher, cloud, auth;
const response = (data, status = 200, principal = P) => ({ status,
  headers: new Headers({ 'X-PA-Principal': principal, 'X-PA-State-Protocol': 'cas-v2',
    ...(data.state_revision ? { ETag: `"${data.state_revision}"` } : {}),
    ...(data.operation_id ? { 'X-PA-Operation-ID': data.operation_id } : {}) }), json: async () => data });
function queue(options = {}) {
  const q = createAppStateOutbox({ principalId: P, getActivePrincipal: () => P,
    getAuthenticatedUser: () => auth(), fetcher: (...args) => fetcher(...args), ...options });
  instances.push(q); return q;
}
async function stored(work, p = P) {
  const db = new Dexie(name(p)); db.version(1).stores(schema);
  try { return await work(db); } finally { db.close(); }
}
async function candidate(q, key = K, patch = {}) {
  return q.enqueue({ key, operationId: uid(), expectedRevision: null,
    observedGeneration: (await q.snapshot(key)).generation, value: [{ candidate: uid() }], ...patch });
}
async function conflict(q, key = K, stable = false) {
  if (!stable) await q.refresh(key);
  const head = await candidate(q, key, stable ? {} : { observedGeneration: 0 });
  if (stable) {
    fetcher.mockResolvedValueOnce(response({ error: 'state_conflict', operation_id: head.operationId, replayed: false }, 412));
    expect((await q.replayNext(key)).state).toBe('conflict');
  }
  await candidate(q, key);
  return q.snapshot(key);
}
const decision = (preview, patch = {}) => ({ key: preview.key, previewId: preview.previewId, resolutionId: uid(), choice: 'cloud', ...patch });
beforeEach(() => {
  instances = []; auth = vi.fn(async () => ({ id: P }));
  cloud = { value: [{ remote: true }], state_revision: uid(), updated_at: '2026-09-18T00:00:00Z' };
  fetcher = vi.fn(async (url, init) => {
    const key = new URL(url, 'http://synthetic').searchParams.get('key');
    if (init.method === 'GET') return response({ key, ...cloud });
    cloud = { value: JSON.parse(init.body).value, state_revision: uid(), updated_at: cloud.updated_at };
    return response({ key, ...cloud, operation_id: init.headers['X-PA-Operation-ID'], replayed: false });
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(instances.map(q => q.close()));
  await Promise.all([P, Q].map(p => Dexie.delete(name(p))));
});
it.each([K, M])('cloud decision for %s retains full history and skips all dependent lists', async key => {
  const q = queue(); const before = await conflict(q, key);
  const other = key === K ? M : K; await candidate(q, other);
  const untouched = await q.snapshot(other);
  const preview = await q.prepareResolution(key);
  expect(preview.operations).toEqual(before.operations);
  const input = decision(preview); const writes = fetcher.mock.calls.filter(([, i]) => i.method === 'PUT').length;
  const saved = await q.resolveConflict(input);
  expect(saved).toMatchObject({ input, key, principalId: P, choice: 'cloud', replacementOperationId: null,
    cloud: preview.cloud, operations: before.operations, resultingGeneration: preview.generation + 1 });
  const after = await q.snapshot(key);
  expect(after.generation).toBe(preview.generation + 1);
  expect(after.operations).toEqual(before.operations.map(op => ({ ...op, status: 'resolved',
    resolution: { resolutionId: input.resolutionId, priorStatus: op.status } })));
  expect((await q.replayNext(key)).state).toBe('idle');
  expect(fetcher.mock.calls.filter(([, i]) => i.method === 'PUT')).toHaveLength(writes);
  expect(await q.snapshot(other)).toEqual(untouched);
  saved.operations[0].value = []; preview.cloud.value = []; after.operations[0].resolution.priorStatus = 'changed';
  expect((await q.readResolution(key, input.resolutionId)).operations).toEqual(before.operations);
});
it.each([K, M])('local decision for %s binds new identity to displayed revision, survives ACK and reopen', async key => {
  let q = queue(); await conflict(q, key, true);
  const preview = await q.prepareResolution(key);
  const input = decision(preview, { choice: 'local', replacementOperationId: uid(), value: [{ chosen: ['all', 2, null] }] });
  const saved = await q.resolveConflict(input);
  expect(await q.read(input.replacementOperationId)).toMatchObject({ principalId: P, key, expectedRevision: preview.cloud.state_revision,
    observedGeneration: preview.generation + 1, status: 'pending', attempts: 0, value: input.value });
  expect((await q.replayNext(key)).state).toBe('acknowledged');
  await q.close(); q = queue();
  expect(await q.resolveConflict(input)).toEqual(saved);
  expect(await q.readResolution(key, input.resolutionId)).toEqual(saved);
  const before = await q.snapshot(key);
  await expect(q.resolveConflict({ ...input, value: [] })).rejects.toMatchObject({ code: 'RESOLUTION_CHANGED' });
  expect(await q.snapshot(key)).toEqual(before);
});
it('preview survives reopening, caller edited display cannot change bound cloud or candidates', async () => {
  let q = queue(); await conflict(q); const preview = await q.prepareResolution(K);
  const displayed = structuredClone(preview); await q.close(); q = queue();
  preview.cloud.state_revision = uid(); preview.operations.length = 0; preview.generation = 99;
  const input = decision(preview, { choice: 'local', replacementOperationId: uid(), value: [] });
  for (const extra of [{ cloud: preview.cloud }, { expectedRevision: preview.cloud.state_revision }, { operations: [] }, { principalId: Q }]) {
    await expect(q.resolveConflict({ ...input, ...extra })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  }
  const saved = await q.resolveConflict(input);
  expect(saved.cloud).toEqual(displayed.cloud); expect(saved.operations).toEqual(displayed.operations);
});
it('absent cloud replacement is create-only and a later remote write produces retained 412', async () => {
  const q = queue(); await conflict(q); cloud = { value: null, state_revision: null, updated_at: null };
  const preview = await q.prepareResolution(K);
  const input = decision(preview, { choice: 'local', replacementOperationId: uid(), value: [] });
  await q.resolveConflict(input);
  fetcher.mockResolvedValueOnce(response({ error: 'state_conflict', operation_id: input.replacementOperationId, replayed: false }, 412));
  expect((await q.replayNext(K)).state).toBe('conflict');
  expect((await q.read(input.replacementOperationId)).expectedRevision).toBe(null);
  const put = fetcher.mock.calls.find(([, i]) => i.method === 'PUT')[1]; expect(put.headers['If-None-Match']).toBe('*');
});
it.each(['enqueue', 'refresh', 'failed refresh', 'peer prepare', 'claim'])('%s invalidates preview without discarding candidates', async change => {
  const q = queue(); await conflict(q); const preview = await q.prepareResolution(K); const input = decision(preview);
  if (change === 'enqueue') await candidate(q);
  if (change === 'refresh') await q.refresh(K);
  if (change === 'failed refresh') { fetcher.mockRejectedValueOnce(Error('private')); await expect(q.refresh(K)).rejects.toMatchObject({ code: 'NETWORK_ERROR' }); }
  if (change === 'peer prepare') await queue().prepareResolution(K);
  // A peer claim can occur after another decision admitted a replacement.
  let replay, wait;
  if (change === 'claim') {
    await q.resolveConflict(decision(preview, { choice: 'local', replacementOperationId: uid(), value: [] }));
    const start = deferred(), originalFetch = fetcher.getMockImplementation(); wait = deferred();
    fetcher.mockImplementationOnce(async (...args) => { start.resolve(); await wait.promise; return originalFetch(...args); });
    replay = q.replayNext(K); await start.promise;
    expect((await q.snapshot(K)).operations.at(-1).status).toBe('in_flight');
  }
  const before = await q.snapshot(K);
  await expect(q.resolveConflict(input)).rejects.toMatchObject({ code: 'RESOLUTION_STALE', input });
  expect(await q.snapshot(K)).toEqual(before); expect(await q.readResolution(K, input.resolutionId)).toBe(null);
  if (replay) { wait.resolve(); await replay; }
});
it('rejects GET failure and generation change during fresh preview read; never permits cached preview', async () => {
  const q = queue(); await conflict(q);
  fetcher.mockResolvedValueOnce(response({ error: 'offline' }, 503));
  await expect(q.prepareResolution(K)).rejects.toMatchObject({ code: 'HTTP_503' });
  const wait = deferred(), start = deferred();
  fetcher.mockImplementationOnce(() => { start.resolve(); return wait.promise; });
  const pending = q.prepareResolution(K); await start.promise; await candidate(q);
  wait.resolve(response({ key: K, ...cloud }));
  await expect(pending).rejects.toMatchObject({ code: 'RESOLUTION_STALE' });
});
it.each([
  ['pending', 0, null, null], ['pending', 1, 'HTTP_503', 503], ['in_flight', 1, null, null],
  ['blocked', 1, 'INVALID_RECEIPT', 200], ['blocked', 1, 'OPERATION_CHANGED', 409],
  ['conflict', 1, 'LOCAL_GENERATION_CONFLICT', null], ['conflict', 1, 'STATE_CONFLICT', 409], ['unknown', 0, null, null],
])('uncertain head %s/%s/%s rejects entire resolution', async (status, attempts, reason, responseStatus) => {
  const q = queue(); const row = await candidate(q);
  await stored(db => db.operations.update(row.sequence, { status, attempts, reason, responseStatus }));
  await expect(q.prepareResolution(K)).rejects.toMatchObject({ code: 'RESOLUTION_UNCERTAIN' });
  expect((await q.read(row.operationId)).status).toBe(status);
});
it.each(['in_flight', 'blocked', 'pending', 'unknown'])('uncertain later %s candidate rejects even behind eligible conflict', async status => {
  const q = queue(); const before = await conflict(q);
  await stored(db => db.operations.update(before.operations[1].sequence, { status, attempts: 1 }));
  await expect(q.prepareResolution(K)).rejects.toMatchObject({ code: 'RESOLUTION_UNCERTAIN' });
});
it('replacement operation ID collision anywhere in account rolls back all changes', async () => {
  const q = queue(); await conflict(q); const other = await candidate(q, M);
  const preview = await q.prepareResolution(K); const before = await q.snapshot(K);
  const input = decision(preview, { choice: 'local', replacementOperationId: other.operationId, value: [] });
  await expect(q.resolveConflict(input)).rejects.toMatchObject({ code: 'OPERATION_CHANGED', input });
  expect(await q.snapshot(K)).toEqual(before); expect(await q.readResolution(K, input.resolutionId)).toBe(null);
});
it('two-tab different decisions from one preview commit exactly once; loser retains input', async () => {
  const one = queue(), two = queue(); await conflict(one); const preview = await one.prepareResolution(K);
  const inputs = [decision(preview), decision(preview, { choice: 'local', replacementOperationId: uid(), value: [] })];
  const results = await Promise.allSettled([one.resolveConflict(inputs[0]), two.resolveConflict(inputs[1])]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  const loser = results.findIndex(r => r.status === 'rejected');
  expect(results[loser].reason).toMatchObject({ code: 'RESOLUTION_STALE', input: inputs[loser] });
  expect((await one.snapshot(K)).generation).toBe(preview.generation + 1);
});
it('same decision concurrency and lost delivery recover the immutable original', async () => {
  const q = queue(); await conflict(q); const preview = await q.prepareResolution(K); const input = decision(preview);
  const results = await Promise.all([q.resolveConflict(input), queue().resolveConflict(input)]);
  expect(results[0]).toEqual(results[1]);
  // Discard both deliveries, close, then retry the retained caller input.
  await q.close(); expect(await queue().resolveConflict(input)).toEqual(results[0]);
});
it('decision namespace is principal plus key, forged preview is never permission', async () => {
  const q = queue(); await conflict(q); const preview = await q.prepareResolution(K); const input = decision(preview);
  await expect(q.resolveConflict({ ...input, previewId: uid() })).rejects.toMatchObject({ code: 'RESOLUTION_STALE' });
  await expect(q.resolveConflict({ ...input, key: M })).rejects.toMatchObject({ code: 'RESOLUTION_STALE' });
  const foreign = queue({ principalId: Q, getActivePrincipal: () => Q, getAuthenticatedUser: async () => ({ id: Q }) });
  await expect(foreign.resolveConflict(input)).rejects.toMatchObject({ code: 'RESOLUTION_STALE' });
  await q.resolveConflict(input);
  expect(await foreign.readResolution(K, input.resolutionId)).toBe(null); expect(await q.readResolution(M, input.resolutionId)).toBe(null);
  await conflict(q, M); const other = await q.prepareResolution(M);
  expect((await q.resolveConflict(decision(other, { resolutionId: input.resolutionId }))).key).toBe(M);
});
it('snapshots caller decision before live auth await', async () => {
  const q = queue(); await conflict(q); const preview = await q.prepareResolution(K);
  const input = decision(preview, { choice: 'local', replacementOperationId: uid(), value: [{ nested: [1] }] });
  const original = structuredClone(input); const wait = deferred(); auth.mockImplementationOnce(() => wait.promise);
  const pending = q.resolveConflict(input); input.value[0].nested.push(2); input.key = M; input.replacementOperationId = uid();
  wait.resolve({ id: P }); expect((await pending).input).toEqual(original);
});
it.each(['close', 'auth', 'principal'])('%s during resolution auth prevents mutation and private delivery', async mode => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); await conflict(q);
  const preview = await q.prepareResolution(K), input = decision(preview), before = await q.snapshot(K);
  const wait = deferred(), start = deferred(); auth.mockImplementationOnce(() => { start.resolve(); return wait.promise; });
  const pending = q.resolveConflict(input); pending.catch(() => {}); await start.promise;
  if (mode === 'close') await q.close(); if (mode === 'principal') active = Q;
  wait.resolve(mode === 'auth' ? null : { id: P });
  await expect(pending).rejects.toMatchObject({ code: mode === 'close' ? 'CLOSED' : mode === 'auth' ? 'AUTH_REQUIRED' : 'PRINCIPAL_MISMATCH' });
  expect(await queue().snapshot(K)).toEqual(before);
});
it.each(['operations', 'metadata', 'replacement'])('IDB request abort at %s rolls back rows, decision, generation, replacement', async target => {
  const q = queue(); await conflict(q); const preview = await q.prepareResolution(K), before = await q.snapshot(K);
  const input = decision(preview, { choice: 'local', replacementOperationId: uid(), value: [{ chosen: true }] });
  const method = target === 'replacement' ? 'add' : 'put'; const original = IDBObjectStore.prototype[method];
  const spy = vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (...args) {
    const req = original.apply(this, args);
    if (this.name === (target === 'replacement' ? 'operations' : target)) req.addEventListener('success', () => this.transaction.abort());
    return req;
  });
  await expect(q.resolveConflict(input)).rejects.toMatchObject({ code: 'STORAGE_FAILED', message: 'STORAGE_FAILED', input });
  spy.mockRestore(); expect(await q.snapshot(K)).toEqual(before);
  expect(await q.read(input.replacementOperationId)).toBe(null); expect(await q.readResolution(K, input.resolutionId)).toBe(null);
  expect((await q.resolveConflict(input)).input).toEqual(input);
});
it.each([{ choice: 'cloud', value: [] }, { choice: 'cloud', replacementOperationId: uid() },
  { choice: 'local', value: [] }, { choice: 'local', replacementOperationId: uid(), value: [{ x: undefined }] },
  { choice: 'local', replacementOperationId: uid(), value: [1] }, { choice: 'merge' }, { resolutionId: 'bad' }])('invalid decision %j rejects before auth', async patch => {
  const q = queue(); const count = auth.mock.calls.length;
  await expect(q.resolveConflict({ key: K, previewId: uid(), resolutionId: uid(), choice: 'cloud', ...patch })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(auth).toHaveBeenCalledTimes(count);
});
it('valid stable 412 dependent candidates are included with their historical status and attempts', async () => {
  const q = queue(); await conflict(q, K, true);
  const before = await q.snapshot(K);
  await stored(db => db.operations.update(before.operations[1].sequence,
    { status: 'conflict', attempts: 3, responseStatus: 412, reason: 'STATE_CONFLICT' }));
  const preview = await q.prepareResolution(K);
  const saved = await q.resolveConflict(decision(preview));
  expect(saved.operations.map(op => [op.status, op.attempts, op.responseStatus])).toEqual([['conflict', 1, 412], ['conflict', 3, 412]]);
  expect((await q.snapshot(K)).operations.map(op => [op.status, op.attempts, op.responseStatus])).toEqual([['resolved', 1, 412], ['resolved', 3, 412]]);
});
it('exact complete raw candidate binding detects a changed row even without generation bump', async () => {
  const q = queue(); await conflict(q); const preview = await q.prepareResolution(K);
  await stored(db => db.operations.update(preview.operations[1].sequence, { attempts: 1 }));
  const before = await q.snapshot(K);
  await expect(q.resolveConflict(decision(preview))).rejects.toMatchObject({ code: 'RESOLUTION_STALE' });
  expect(await q.snapshot(K)).toEqual(before);
});
it('successful preview requires fresh auth after GET; auth failure cannot publish a cached preview', async () => {
  const q = queue(); await conflict(q); const preview = await q.prepareResolution(K);
  auth.mockResolvedValueOnce({ id: P }).mockRejectedValueOnce(Error('private'));
  await expect(q.prepareResolution(K)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', message: 'AUTH_UNAVAILABLE' });
  await expect(q.resolveConflict(decision(preview))).rejects.toMatchObject({ code: 'RESOLUTION_STALE' });
});
it('late prepare after a newer peer prepare never replaces the peer token', async () => {
  const one = queue(), two = queue(); await conflict(one);
  const start = deferred(), wait = deferred();
  fetcher.mockImplementationOnce(() => { start.resolve(); return wait.promise; });
  const older = one.prepareResolution(K); await start.promise;
  const newer = await two.prepareResolution(K); wait.resolve(response({ key: K, ...cloud }));
  await expect(older).rejects.toMatchObject({ code: 'RESOLUTION_STALE' });
  expect((await one.resolveConflict(decision(newer))).previewId).toBe(newer.previewId);
});
it.each(['get', 'put', 'complete'])('revocation at decision transaction %s prevents private delivery', async boundary => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); await conflict(q);
  const preview = await q.prepareResolution(K); const before = await q.snapshot(K); const input = decision(preview);
  const method = boundary === 'complete' ? 'put' : boundary;
  const original = IDBObjectStore.prototype[method];
  const spy = vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (...args) {
    const req = original.apply(this, args);
    if (this.name === 'metadata') {
      if (boundary === 'complete') this.transaction.addEventListener('complete', () => { active = Q; });
      else req.addEventListener('success', () => { active = Q; });
    }
    return req;
  });
  const error = await q.resolveConflict(input).catch(e => e); spy.mockRestore();
  expect(error.code).toBe('PRINCIPAL_MISMATCH'); expect(error.input).toBeUndefined();
  const next = queue();
  if (boundary === 'complete') expect((await next.resolveConflict(input)).input).toEqual(input);
  else { expect(await next.snapshot(K)).toEqual(before); expect(await next.readResolution(K, input.resolutionId)).toBe(null); }
});
it('closed private history reads reject, even when the decision exists', async () => {
  const q = queue(); await conflict(q); const input = decision(await q.prepareResolution(K)); await q.resolveConflict(input); await q.close();
  await expect(q.readResolution(K, input.resolutionId)).rejects.toMatchObject({ code: 'CLOSED' });
});
it('storage open failure returns only safe error plus detached recoverable decision', async () => {
  const q = queue(); const input = { key: K, previewId: uid(), resolutionId: uid(), choice: 'local', replacementOperationId: uid(), value: [{ private: true }] };
  vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(() => { throw Error('private diagnostic'); });
  const error = await q.resolveConflict(input).catch(e => e);
  expect(error).toMatchObject({ code: 'STORAGE_FAILED', message: 'STORAGE_FAILED', input });
  input.value[0].private = false; expect(error.input.value[0].private).toBe(true);
});
it('resolution and preview never run auth or HTTP inside IDB transactions', async () => {
  const q = queue(); await conflict(q);
  const oldFetch = fetcher.getMockImplementation();
  fetcher.mockImplementation((...args) => { expect(Dexie.currentTransaction).toBe(null); return oldFetch(...args); });
  auth.mockImplementation(async () => { expect(Dexie.currentTransaction).toBe(null); return { id: P }; });
  await q.resolveConflict(decision(await q.prepareResolution(K)));
});
it.each([K, M])('v1 raw history for %s gains markers only, including across subsequent decisions', async key => {
  const q = queue(); await conflict(q, key);
  const original = await stored(db => db.operations.toArray());
  const first = decision(await q.prepareResolution(key), { choice: 'local', replacementOperationId: uid(), value: [] });
  await q.resolveConflict(first);
  expect(await stored(async db => { await db.open(); return db.backendDB().version; })).toBe(10);
  const assertRetained = async () => {
    const raw = await stored(db => db.operations.toArray());
    for (const row of original) {
      const { resolution, ...retained } = raw.find(op => op.operationId === row.operationId);
      expect(retained).toEqual(row);
      expect(resolution).toEqual({ resolutionId: first.resolutionId, priorStatus: row.status });
    }
  };
  await assertRetained();
  expect((await q.replayNext(key)).state).toBe('acknowledged');
  await candidate(q, key, { observedGeneration: 0 });
  await q.resolveConflict(decision(await q.prepareResolution(key)));
  await assertRetained();
  expect((await q.replayNext(key)).state).toBe('idle');
});
it('recovery verifies live auth even with a durable matching decision; no private input on failure', async () => {
  const q = queue(); await conflict(q); const input = decision(await q.prepareResolution(K));
  const saved = await q.resolveConflict(input), before = await q.snapshot(K);
  auth.mockRejectedValueOnce(Error('private auth error'));
  const unavailable = await q.resolveConflict(input).catch(e => e);
  expect(unavailable.code).toBe('AUTH_UNAVAILABLE'); expect(unavailable.input).toBeUndefined();
  auth.mockResolvedValueOnce({ id: Q });
  const foreign = await q.resolveConflict(input).catch(e => e);
  expect(foreign.code).toBe('PRINCIPAL_MISMATCH'); expect(foreign.input).toBeUndefined();
  expect(await q.snapshot(K)).toEqual(before); expect(await q.resolveConflict(input)).toEqual(saved);
});
it('revocation during fresh preview GET cannot publish or privately deliver a preview', async () => {
  const q = queue(); await conflict(q); const before = await q.snapshot(K);
  const started = deferred(), wait = deferred();
  fetcher.mockImplementationOnce(() => { started.resolve(); return wait.promise; });
  const preparing = q.prepareResolution(K); preparing.catch(() => {}); await started.promise;
  await q.close(); wait.resolve(response({ key: K, ...cloud }));
  const error = await preparing.catch(e => e);
  expect(error.code).toBe('CLOSED'); expect(error.input).toBeUndefined();
  expect(await queue().snapshot(K)).toEqual(before);
  expect(await stored(db => db.metadata.get(K))).not.toHaveProperty('resolutionPreview');
});
it('account mismatch inside readResolution transaction suppresses existing private history', async () => {
  let active = P; const q = queue({ getActivePrincipal: () => active }); await conflict(q);
  const input = decision(await q.prepareResolution(K)); await q.resolveConflict(input);
  const original = IDBObjectStore.prototype.get;
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (...args) {
    const request = original.apply(this, args);
    if (this.name === 'metadata') request.addEventListener('success', () => { active = Q; });
    return request;
  });
  const error = await q.readResolution(K, input.resolutionId).catch(e => e);
  expect(error.code).toBe('PRINCIPAL_MISMATCH'); expect(error.input).toBeUndefined();
});
it.each([K, M])('a local decision for %s performs auth but no network and exposes unchanged source via enqueue recovery', async key => {
  const q = queue(); await conflict(q, key);
  const original = JSON.parse((await stored(db => db.operations.toArray()))[0].original);
  const preview = await q.prepareResolution(key);
  const reads = fetcher.mock.calls.length;
  await q.resolveConflict(decision(preview, { choice: 'local', replacementOperationId: uid(), value: [] }));
  expect(fetcher).toHaveBeenCalledTimes(reads);
  const after = await q.snapshot(key);
  expect(await q.enqueue(original)).toEqual(after.operations[0]);
  expect(await q.snapshot(key)).toEqual(after);
});
