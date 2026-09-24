import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAppStateOutbox } from '../lib/local/app-state-outbox.js';
import { createDurableAppStateController } from '../lib/durable-app-state-controller.js';
const P = '11111111-1111-4111-8111-111111111111', K = 'milestones';
const R = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let q, c, fetcher, cloud, live;
const response = (data, status = 200) => ({ status, headers: new Headers({
  'X-PA-Principal': P, 'X-PA-State-Protocol': 'cas-v2', ...(data.state_revision ? { ETag: `"${data.state_revision}"` } : {}),
}), json: async () => data });
beforeEach(() => {
  live = true; cloud = { key: K, value: [], state_revision: R, updated_at: '2026-09-18T00:00:00Z' };
  fetcher = vi.fn(async () => response(cloud));
  q = createAppStateOutbox({ principalId: P, getActivePrincipal: () => live ? P : null, getAuthenticatedUser: async () => ({ id: P }), fetcher });
  c = createDurableAppStateController({ outbox: q, key: K, isCurrent: () => live, schedule: false, channelFactory: null });
});
afterEach(async () => { c.dispose(); await q.close(); vi.restoreAllMocks(); await Dexie.delete(`osborn_pa_app_state_outbox_v1:${P}`); });
it('loads a present empty list without any user intent or PUT', async () => {
  await c.start(); expect(c.getSnapshot()).toMatchObject({ value: [], ready: true, status: 'current' });
  expect((await q.snapshot(K)).operations).toEqual([]); expect(fetcher.mock.calls.every(([, o]) => o.method === 'GET')).toBe(true);
});
it('captures value and displayed generation before awaiting and retains stale candidates', async () => {
  await c.start(); const shown = c.getSnapshot(); const value = [{ name: 'Original' }];
  const save = c.submit(value, shown); value[0].name = 'changed'; await save;
  await c.submit([{ name: 'Second' }], shown);
  const rows = (await q.snapshot(K)).operations;
  expect(rows.map(r => r.value[0].name)).toEqual(['Original', 'Second']);
  expect(rows[1]).toMatchObject({ status: 'conflict', observedGeneration: shown.generation, expectedRevision: R });
});
it('retains pending projection over newer and failed GET and reopen', async () => {
  await c.start(); await c.submit([{ name: 'Local' }], c.getSnapshot());
  cloud = { ...cloud, value: [{ name: 'Remote' }], state_revision: crypto.randomUUID() };
  await c.refresh(); expect(c.getSnapshot().value[0].name).toBe('Local');
  fetcher.mockRejectedValue(new Error('private')); await c.refresh(); expect(c.getSnapshot().value[0].name).toBe('Local');
  c.dispose(); c = createDurableAppStateController({ outbox: q, key: K, isCurrent: () => live, schedule: false, channelFactory: null });
  await c.start(); expect(c.getSnapshot().value[0].name).toBe('Local'); expect(c.getSnapshot().ready).toBe(false);
});
it('transaction abort never reports saved and retry reuses exact input', async () => {
  await c.start(); const original = q.enqueue; let savedInput;
  q.enqueue = async input => { savedInput = structuredClone(input); throw Object.assign(new Error('STORAGE_FAILED'), { code: 'STORAGE_FAILED' }); };
  expect(await c.submit([{ name: 'Recoverable' }], c.getSnapshot())).toBe(false);
  expect(c.getSnapshot()).toMatchObject({ status: 'storage-failed', recovery: savedInput });
  q.enqueue = original; expect(await c.retryLocal()).toBe(true);
  expect((await q.snapshot(K)).operations[0].operationId).toBe(savedInput.operationId);
});
it('native transaction abort rolls back operation and generation and preserves stable retry', async () => {
  await c.start(); const before = await q.snapshot(K);
  const original = IDBObjectStore.prototype.add;
  let abort = true;
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
    const request = original.apply(this, args);
    if (this.name === 'operations' && abort) { abort = false; this.transaction.abort(); }
    return request;
  });
  expect(await c.submit([{ name:'Transaction retained input' }], c.getSnapshot())).toBe(false);
  const input = c.getSnapshot().recovery;
  expect(await q.snapshot(K)).toEqual(before);
  expect(await c.retryLocal()).toBe(true); expect((await q.snapshot(K)).operations[0].operationId).toBe(input.operationId);
});
it('initial failed cloud read never enables cached state for new writes', async () => {
  await c.start(); c.dispose(); fetcher.mockRejectedValue(new Error('offline'));
  c = createDurableAppStateController({ outbox:q, key:K, isCurrent:() => live, schedule:false, channelFactory:null });
  await c.start(); expect(c.getSnapshot().ready).toBe(false);
  expect(await c.submit([{ name:'not admitted' }], c.getSnapshot())).toBe(false); expect((await q.snapshot(K)).operations).toEqual([]);
});
it('full dependency preview, explicit local decision and history survive reopen; original revision still conflicts', async () => {
  await c.start(); const shown = c.getSnapshot();
  // A peer changes generation before this tab's immutable submit.
  await q.enqueue({ key:K, operationId:crypto.randomUUID(), expectedRevision:R, observedGeneration:shown.generation-1, value:[{ name:'First' }] });
  await c.submit([{ name:'Second' }], shown);
  await c.prepareResolution(); const preview = c.getSnapshot().preview;
  expect(preview.operations).toHaveLength(2); expect(preview.cloud).toEqual(cloud);
  expect(await c.resolve('local', preview.operations[0].operationId)).toBe(true);
  const decision = c.getSnapshot().history[0]; expect(decision.operations).toHaveLength(2); expect(decision.choice).toBe('local');
  cloud = { ...cloud, state_revision:crypto.randomUUID(), value:[{ name:'Remote after preview' }] };
  fetcher.mockImplementation(async (_url, init) => init.method === 'PUT'
    ? response({ error:'state_conflict', operation_id:init.headers['X-PA-Operation-ID'], replayed:false }, 412) : response(cloud));
  await c.replay(); expect(c.getSnapshot().status).toBe('conflict');
  c.dispose(); c = createDurableAppStateController({ outbox:q, key:K, isCurrent:() => live, schedule:false, channelFactory:null });
  await c.start(); await c.history();
  expect(c.getSnapshot().history[0]).toMatchObject({ resolutionId:decision.resolutionId, replacement:{ status:'conflict', expectedRevision:R } });
});
it('lost decision result retries exact input and disallows changing choice', async () => {
  await c.start(); await q.enqueue({ key:K, operationId:crypto.randomUUID(), expectedRevision:R, observedGeneration:0, value:[] });
  await c.prepareResolution(); const resolve = q.resolveConflict; let originalInput;
  q.resolveConflict = async input => { originalInput = structuredClone(input); await resolve(input); throw Object.assign(new Error('lost result'), { code:'STORAGE_FAILED' }); };
  expect(await c.resolve('cloud')).toBe(false); expect(c.getSnapshot().resolutionError).toBe('DECISION_UNCERTAIN');
  const preview = c.getSnapshot().preview; await c.prepareResolution(); expect(c.getSnapshot().preview).toBe(preview);
  q.resolveConflict = vi.fn(resolve);
  expect(await c.resolve('local', preview.operations[0].operationId)).toBe(true);
  expect(q.resolveConflict.mock.calls[0][0]).toEqual(originalInput); expect(c.getSnapshot().history[0].choice).toBe('cloud');
});
it('stale decisions preserve input until a fresh displayed preview and second confirmation', async () => {
  await c.start(); await q.enqueue({ key:K, operationId:crypto.randomUUID(), expectedRevision:R, observedGeneration:0, value:[] });
  await c.prepareResolution(); const preview = c.getSnapshot().preview; await q.refresh(K);
  expect(await c.resolve('cloud')).toBe(false); expect(c.getSnapshot().resolutionError).toBe('RESOLUTION_STALE');
  const input = c.getSnapshot().decisionInput; expect(input.previewId).toBe(preview.previewId);
  await c.prepareResolution(); expect(c.getSnapshot().preview.previewId).not.toBe(input.previewId);
  expect((await q.snapshot(K)).operations[0].status).toBe('conflict');
  expect(await c.resolve('cloud')).toBe(true);
});
it('competing controllers cannot both commit different decisions from a shared preview', async () => {
  await c.start(); await q.enqueue({ key:K, operationId:crypto.randomUUID(), expectedRevision:R, observedGeneration:0, value:[] });
  await c.prepareResolution(); const preview = c.getSnapshot().preview;
  const competitor = { key:K, previewId:preview.previewId, resolutionId:crypto.randomUUID(), choice:'local', replacementOperationId:crypto.randomUUID(), value:[{ name:'competing' }] };
  await q.resolveConflict(competitor);
  expect(await c.resolve('cloud')).toBe(false); expect(c.getSnapshot().resolutionError).toBe('RESOLUTION_STALE');
  await c.history(); expect(c.getSnapshot().history).toHaveLength(1); expect(c.getSnapshot().history[0].choice).toBe('local');
});
it('notifications contain only a constant, reread DB without echo and stop after disposal', async () => {
  c.dispose(); const channel = { postMessage:vi.fn(), close:vi.fn() };
  c = createDurableAppStateController({ outbox:q, key:K, isCurrent:() => live, schedule:false, channelFactory:() => channel });
  await c.start(); await c.submit([{ name:'Private' }], c.getSnapshot());
  expect(channel.postMessage.mock.calls).toEqual([['refresh']]);
  const receive = channel.onmessage, snapshot = vi.spyOn(q,'snapshot');
  receive({ data:'refresh' }); await vi.waitFor(() => expect(snapshot).toHaveBeenCalled());
  expect(channel.postMessage).toHaveBeenCalledOnce(); c.dispose(); snapshot.mockClear();
  receive({ data:'refresh' }); expect(snapshot).not.toHaveBeenCalled(); expect(channel.close).toHaveBeenCalledOnce();
});
it('late cloud completion cannot override a newer local commit status or value', async () => {
  await c.start(); let finish, started;
  const start = new Promise(r => { started = r; });
  fetcher.mockImplementationOnce(() => { started(); return new Promise(r => { finish = r; }); });
  const refresh = c.refresh(); await start;
  await c.submit([{ name:'newer input' }], c.getSnapshot()); finish(response(cloud)); await refresh;
  expect(c.getSnapshot()).toMatchObject({ value:[{ name:'newer input' }], status:'pending' });
});
it('abandoned native lease recovers after 30 seconds without consuming the network retry budget or replacing the ID', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  let db;
  try {
    await c.start(); await c.submit([{ name: 'Reload survivor' }], c.getSnapshot());
    const operation = (await q.snapshot(K)).operations[0];
    // Simulate a crashed writer's committed lease, not a force-clear by the controller.
    db = new Dexie(`osborn_pa_app_state_outbox_v1:${P}`);
    db.version(1).stores({ operations:'++sequence, &operationId, key', metadata:'&key' });
    await db.operations.update(operation.sequence, { status:'in_flight', attempts:1, owner:'crashed-fixture', fence:1, leaseUntil:Date.now()+30_000 });
    c.dispose();
    fetcher.mockImplementation(async (_url, init) => {
      if (init.method === 'PUT') {
        cloud = { ...cloud, value:JSON.parse(init.body).value, state_revision:crypto.randomUUID() };
        const result = response({ ...cloud, operation_id:init.headers['X-PA-Operation-ID'], replayed:false });
        result.headers.set('X-PA-Operation-ID', init.headers['X-PA-Operation-ID']);
        return result;
      }
      return response(cloud);
    });
    c = createDurableAppStateController({ outbox:q, key:K, isCurrent:() => live, channelFactory:null });
    const replay = vi.spyOn(q, 'replayNext');
    await c.start(); await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(replay).toHaveResolvedWith(expect.objectContaining({ state:'busy' })));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(fetcher.mock.calls.filter(([, o]) => o.method === 'PUT')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(6_000);
    await vi.waitFor(() => expect(c.getSnapshot().status).toBe('acknowledged'));
    const puts = fetcher.mock.calls.filter(([, o]) => o.method === 'PUT');
    expect(puts).toHaveLength(1); expect(puts[0][1].headers['X-PA-Operation-ID']).toBe(operation.operationId);
    expect((await q.snapshot(K)).operations).toHaveLength(1);
    c.dispose(); expect(vi.getTimerCount()).toBe(0);
  } finally { db?.close(); c.dispose(); vi.useRealTimers(); }
});
it('post-commit snapshot failure preserves a proven local operation instead of displaying current-cloud success', async () => {
  await c.start();
  const snapshot = q.snapshot;
  q.snapshot = async () => { throw Object.assign(new Error('local read failure'), { code:'STORAGE_FAILED' }); };
  expect(await c.submit([{ name:'committed before read failed' }], c.getSnapshot())).toBe(true);
  const state = c.getSnapshot();
  expect(state.status).toBe('pending'); expect(state.recovery).toBe(null);
  expect(state.operations).toHaveLength(1);
  expect(state.operations[0].operationId).toBe(state.lastCommittedOperationId);
  q.snapshot = snapshot; expect((await q.snapshot(K)).operations[0].value).toEqual(state.value);
});
it('network failure stops after five same-ID attempts, exposes pause and disposes the retry timer', async () => {
  vi.useFakeTimers({ toFake:['setTimeout','clearTimeout','Date'] });
  try {
    await c.start(); await c.submit([{ name:'bounded retry' }], c.getSnapshot());
    const operation = c.getSnapshot().operations[0]; c.dispose();
    fetcher.mockImplementation(async (_url, init) => {
      if (init.method === 'PUT') throw new Error('synthetic unavailable');
      return response(cloud);
    });
    c = createDurableAppStateController({ outbox:q, key:K, isCurrent:() => live, channelFactory:null });
    await c.start();
    for (let attempt = 1; attempt <= 5; attempt++) {
      await vi.advanceTimersByTimeAsync(attempt === 1 ? 0 : 1000 * 2 ** (attempt - 2));
      await vi.waitFor(() => expect(c.getSnapshot().operations[0]).toMatchObject({ status:'pending', attempts:attempt }));
    }
    expect(c.getSnapshot()).toMatchObject({ status:'reconciling', retryExhausted:true });
    await vi.advanceTimersByTimeAsync(120_000);
    const puts = fetcher.mock.calls.filter(([, o]) => o.method === 'PUT');
    expect(puts).toHaveLength(5); expect(new Set(puts.map(([, o]) => o.headers['X-PA-Operation-ID']))).toEqual(new Set([operation.operationId]));
    c.retry(); await vi.waitFor(() => expect(c.getSnapshot().operations[0].attempts).toBe(6));
    c.dispose(); await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher.mock.calls.filter(([, o]) => o.method === 'PUT')).toHaveLength(6);
    expect(vi.getTimerCount()).toBe(0);
  } finally { c.dispose(); vi.useRealTimers(); }
});
it('an uncertain local decision retains its explicitly selected candidate for dialog reopen', async () => {
  await c.start();
  await q.enqueue({ key:K, operationId:crypto.randomUUID(), expectedRevision:R, observedGeneration:0, value:[{ name:'first' }] });
  await c.submit([{ name:'chosen second' }], c.getSnapshot()); await c.prepareResolution();
  const preview = c.getSnapshot().preview, chosen = preview.operations[1];
  const original = q.resolveConflict;
  q.resolveConflict = async () => { throw Object.assign(new Error('local unavailable'), { code:'STORAGE_FAILED' }); };
  expect(await c.resolve('local', chosen.operationId)).toBe(false);
  expect(c.getSnapshot()).toMatchObject({ decisionCandidateId:chosen.operationId, resolutionError:'DECISION_UNCERTAIN', decisionInput:{ choice:'local', value:chosen.value } });
  const input = structuredClone(c.getSnapshot().decisionInput);
  q.resolveConflict = vi.fn(original); expect(await c.resolve('cloud')).toBe(true);
  expect(q.resolveConflict).toHaveBeenCalledWith(input); expect(c.getSnapshot().history[0].replacement.value).toEqual(chosen.value);
});
