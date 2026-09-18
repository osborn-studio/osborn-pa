#!/usr/bin/env node
// Native Chromium + actual bundled core + native IDB. HTTP and auth are synthetic;
// this fixture is NOT Next/Auth/Postgres proof or business GUI acceptance.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const K = 'project-priority-v2', M = 'milestones';
const states = new Map(), receipts = new Map(), requests = [], commits = [];
const loseResponse = new Set(), failGET = new Set();
const id = (principal, key) => `${principal}:${key}`;
const stamp = '2026-09-17T01:02:03.123456+00:00';
const built = await build({ stdin: { contents: `export { createAppStateOutbox } from './apps/web/lib/local/app-state-outbox.js';`,
  resolveDir: root }, bundle: true, write: false, format: 'iife', globalName: 'AppStateCore', platform: 'browser' });
const bundle = built.outputFiles[0].text;
// Bundle the ACTUAL unmodified PR15 source, resolving its imports from its original
// directory. Missing baseline history is a failure; no substitute implementation.
const baseline = execFileSync('git', ['show',
  '3226dbf7f6f1ea7d7d5bb6993474ce5243ce9cf2:apps/web/lib/local/app-state-outbox.js'], { cwd: root, encoding: 'utf8' });
const oldBuilt = await build({ stdin: { contents: baseline, resolveDir: join(root, 'apps/web/lib/local'),
  sourcefile: 'app-state-outbox-pr15.js' }, bundle: true, write: false, format: 'iife', globalName: 'AppStatePR15', platform: 'browser' });
const oldBundle = oldBuilt.outputFiles[0].text;
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://fixture.local');
    if (url.pathname === '/auth/user') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ id: url.searchParams.get('principal') })); return;
    }
    if (url.pathname === '/pr15.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(oldBundle); return; }
    if (url.pathname === '/core.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(bundle); return; }
    if (url.pathname !== '/api/app-state') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Synthetic app-state core fixture</title><script src="/core.js"></script><script src="/pr15.js"></script>'); return;
    }
    const principal = req.headers['x-pa-expected-principal'], key = url.searchParams.get('key');
    const send = (status, data, success = false) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        ...(success ? { 'X-PA-Principal': principal, 'X-PA-State-Protocol': 'cas-v2',
          ...(data.state_revision ? { ETag: `"${data.state_revision}"` } : {}),
          ...(data.operation_id ? { 'X-PA-Operation-ID': data.operation_id } : {}) } : {}) });
      res.end(JSON.stringify(data));
    };
    assert.equal(req.headers['x-pa-state-protocol'], 'cas-v2'); assert.ok(principal); assert.ok([K, M].includes(key));
    assert.equal(req.headers.authorization, undefined);
    const stateKey = id(principal, key);
    if (req.method === 'GET') { requests.push({ method: 'GET', principal, key }); if (failGET.has(stateKey)) { send(503, { error: 'synthetic_unavailable' }); return; } send(200, states.get(stateKey) ?? { key, value: null, state_revision: null, updated_at: null }, true); return; }
    assert.equal(req.method, 'PUT');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw), operation = req.headers['x-pa-operation-id']; assert.ok(operation);
    const expected = req.headers['if-match'] ?? null;
    assert.ok(expected ? req.headers['if-none-match'] === undefined : req.headers['if-none-match'] === '*');
    requests.push({ method: 'PUT', principal, key, operation, expected, createOnly: req.headers['if-none-match'] ?? null, body: raw });
    const receiptKey = `${principal}:${operation}`, signature = JSON.stringify({ key, expected, body });
    const prior = receipts.get(receiptKey);
    if (prior) {
      if (prior.signature !== signature) { send(409, { error: 'operation_changed' }); return; }
      if (loseResponse.has(receiptKey)) { res.destroy(); return; }
      send(prior.status, { ...prior.data, replayed: true }, prior.status === 200); return;
    }
    const current = states.get(stateKey);
    if (expected ? `"${current?.state_revision}"` !== expected : Boolean(current)) {
      const data = { error: 'state_conflict', operation_id: operation, replayed: false };
      receipts.set(receiptKey, { signature, data, status: 412 });
      send(412, data); return;
    }
    const state = { key, value: body.value, state_revision: randomUUID(), updated_at: stamp };
    const data = { ...state, operation_id: operation, replayed: false };
    states.set(stateKey, state); receipts.set(receiptKey, { signature, data, status: 200 });
    commits.push({ principal, key, operation, revision: state.state_revision });
    // Chromium may retry a reset before headers transparently. Keep losing ALL
    // responses for this operation until the test explicitly removes the fault,
    // including historical receipt responses above. A retry never commits again.
    if (loseResponse.has(receiptKey)) { res.destroy(); return; }
    send(200, data, true);
  } catch { res.writeHead(500); res.end('{"error":"fixture_failed"}'); }
});
let context, profile;
async function openProfile(width) {
  // Missing browser or unavailable sandbox MUST fail; never silently skip.
  context = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width, height: 900 } });
  return context.pages()[0] ?? await context.newPage();
}
async function setup(page, origin, principal, legacy = false) {
  await page.evaluate(() => window.outbox?.close());
  await page.goto(origin);
  await page.evaluate(({ principal, legacy }) => {
    window.principal = principal;
    window.outbox = (legacy ? AppStatePR15 : AppStateCore).createAppStateOutbox({ principalId: principal, getActivePrincipal: () => window.principal,
      // Explicit SYNTHETIC verified user fixture. Production must call auth.getUser().
      getAuthenticatedUser: async () => (await fetch(`/auth/user?principal=${window.principal}`, { cache: 'no-store' })).json() });
  }, { principal, legacy });
}
async function sentinels(page, seed = false) {
  return page.evaluate(async seed => {
    const open = (name, version, upgrade) => new Promise((resolve, reject) => {
      const request = indexedDB.open(name, version); request.onupgradeneeded = () => upgrade?.(request.result);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    if (seed) { localStorage.setItem('project-priority-v2', '[{"syntheticOld":true}]'); localStorage.setItem('milestones', 'synthetic-old-milestones'); }
    const db = await open('synthetic_old_global_app_state', 1, db => db.createObjectStore('legacy'));
    if (seed) await new Promise((resolve, reject) => {
      const tx = db.transaction('legacy', 'readwrite'); tx.objectStore('legacy').put({ syntheticOld: true }, 'sentinel');
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
    const value = await new Promise((resolve, reject) => {
      const request = db.transaction('legacy').objectStore('legacy').get('sentinel');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    }); db.close();
    return { priority: localStorage.getItem('project-priority-v2'), milestones: localStorage.getItem('milestones'), value };
  }, seed);
}
const call = (page, method, ...args) => page.evaluate(async ({ method, args }) => {
  try { return { value: await outbox[method](...args) }; }
  catch (error) { return { error: { code: error.code, input: error.input } }; }
}, { method, args });
async function ok(page, method, ...args) {
  const result = await call(page, method, ...args); assert.equal(result.error, undefined, `${method} failed`); return result.value;
}
const choice = (preview, mode = 'cloud') => ({ key: preview.key, previewId: preview.previewId,
  resolutionId: randomUUID(), choice: mode,
  ...(mode === 'local' ? { replacementOperationId: randomUUID(), value: [{ chosen: ['synthetic', 1, null] }] } : {}) });
async function enqueue(page, key, patch = {}) {
  const snapshot = await ok(page, 'snapshot', key);
  return ok(page, 'enqueue', { key, operationId: randomUUID(), expectedRevision: snapshot.cloud?.state_revision ?? null,
    observedGeneration: snapshot.generation, value: [{ candidate: randomUUID() }], ...patch });
}
async function conflict(page, key, stable = false) {
  if (!stable) await ok(page, 'refresh', key);
  const head = await enqueue(page, key, stable ? { expectedRevision: null } : { observedGeneration: 0 });
  if (stable) assert.equal((await ok(page, 'replayNext', key)).state, 'conflict');
  else assert.equal(head.reason, 'LOCAL_GENERATION_CONFLICT');
  await enqueue(page, key);
}
// Native read only inspection proves raw schema/status/request preservation; old
// replay itself is always exercised through the unchanged bundled PR15 API.
async function raw(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(`osborn_pa_app_state_outbox_v1:${window.principal}`);
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(['operations', 'metadata']);
        const operations = tx.objectStore('operations').getAll(), metadata = tx.objectStore('metadata').getAll();
        tx.oncomplete = () => resolve({ version: db.version, stores: [...db.objectStoreNames],
          operations: operations.result, metadata: metadata.result });
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  });
}
function retained(before, after, decision) {
  assert.equal(after.version, 10); // Dexie v1 uses native version 10; no upgrade.
  assert.deepEqual(after.stores, ['metadata', 'operations']);
  for (const row of before.operations.filter(row => row.key === decision.key)) {
    const { resolution, ...original } = after.operations.find(op => op.operationId === row.operationId);
    assert.deepEqual(original, row); // includes sequence, original bytes, body, status, attempts and leases
    assert.deepEqual(resolution, { resolutionId: decision.resolutionId, priorStatus: row.status });
  }
}
function remote(principal, key, value = [{ remote: true }]) {
  const state = { key, value, state_revision: randomUUID(), updated_at: stamp };
  states.set(id(principal, key), state); return state;
}
async function oldStopped(page, key) {
  const puts = requests.filter(r => r.method === 'PUT').length;
  assert.equal((await ok(page, 'replayNext', key)).state, 'conflict');
  assert.equal(requests.filter(r => r.method === 'PUT').length, puts, 'unchanged PR15 must send zero PUTs');
}

try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const width of [1440, 390]) {
    profile = await mkdtemp(join(tmpdir(), `pa-app-state-resolution-${width}-`));
    let page = await openProfile(width);
    await page.goto(origin); const sentinelsBefore = await sentinels(page, true);
    const oldPage = await context.newPage();
    for (const key of [K, M]) for (const mode of ['cloud', 'local']) {
      const principal = randomUUID(), other = key === K ? M : K;
      remote(principal, key);
      await setup(oldPage, origin, principal, true);
      assert.equal((await ok(oldPage, 'snapshot', key)).generation, 0); // old open BEFORE resolution
      await setup(page, origin, principal);
      await conflict(page, key, mode === 'local');
      await enqueue(page, other); const otherBefore = await ok(page, 'snapshot', other);
      const before = await raw(page);
      assert.equal(before.version, 10);
      let preview = await ok(page, 'prepareResolution', key);
      // Even unchanged old refresh invalidates a token without stripping metadata.
      const stale = choice(preview, mode); await ok(oldPage, 'refresh', key);
      assert.deepEqual((await call(page, 'resolveConflict', stale)).error, { code: 'RESOLUTION_STALE', input: stale });
      preview = await ok(page, 'prepareResolution', key);
      const input = choice(preview, mode);
      const puts = requests.filter(r => r.method === 'PUT').length;
      const saved = await ok(page, 'resolveConflict', input);
      assert.equal(saved.resultingGeneration, preview.generation + 1);
      assert.deepEqual(saved.cloud, preview.cloud);
      assert.deepEqual(saved.operations, preview.operations);
      assert.equal(requests.filter(r => r.method === 'PUT').length, puts, 'resolution is local only');
      retained(before, await raw(page), saved);
      await oldStopped(oldPage, key); // connection held open across resolution
      await setup(oldPage, origin, principal, true); // unchanged old reopen AFTER resolution
      await oldStopped(oldPage, key);
      assert.equal((await ok(oldPage, 'read', preview.operations[0].operationId)).status, 'conflict');
      assert.equal((await ok(page, 'read', preview.operations[0].operationId)).status, 'resolved');
      // Old enqueue and refresh must preserve decision history, markers and barrier.
      const oldCandidate = await enqueue(oldPage, key, { expectedRevision: saved.cloud.state_revision });
      await ok(oldPage, 'refresh', key);
      assert.deepEqual(await ok(page, 'readResolution', key, input.resolutionId), saved);
      retained(before, await raw(page), saved);
      await oldStopped(oldPage, key);
      if (mode === 'local') {
        const replacement = await ok(page, 'read', input.replacementOperationId);
        assert.equal(replacement.expectedRevision, saved.cloud.state_revision);
        assert.equal((await ok(page, 'replayNext', key)).state, 'acknowledged');
        await oldStopped(oldPage, key); // including AFTER new replacement ACK
        assert.equal((await ok(page, 'replayNext', key)).state, 'conflict'); // old dependent, original condition
        assert.equal((await ok(page, 'read', oldCandidate.operationId)).expectedRevision, saved.cloud.state_revision);
      } else {
        assert.equal((await ok(page, 'replayNext', key)).state, 'acknowledged'); // new replay passes markers
        await enqueue(page, key, { observedGeneration: 0 });
      }
      // A later decision never changes the first conflict barrier or first decision.
      const second = await ok(page, 'prepareResolution', key);
      await ok(page, 'resolveConflict', choice(second));
      assert.equal((await ok(page, 'replayNext', key)).state, 'idle');
      await oldStopped(oldPage, key);
      retained(before, await raw(page), saved);
      assert.deepEqual(await ok(page, 'snapshot', other), otherBefore);
      // Simulate lost decision delivery: retained input recovers original decision,
      // even after ACK, later decisions, close/reopen and a stale original token.
      await setup(page, origin, principal);
      assert.deepEqual(await ok(page, 'resolveConflict', input), saved);
      assert.deepEqual(await ok(page, 'readResolution', key, input.resolutionId), saved);
      const changed = { ...input, previewId: randomUUID() };
      const unchanged = await raw(page);
      assert.deepEqual((await call(page, 'resolveConflict', changed)).error, { code: 'RESOLUTION_CHANGED', input: changed });
      assert.deepEqual(await raw(page), unchanged);
    }
    await oldPage.evaluate(() => outbox.close()); await oldPage.close();

    // Two real pages race different decisions against a persisted, shared preview.
    const principal = randomUUID(); remote(principal, K);
    await setup(page, origin, principal); await conflict(page, K);
    let preview = await ok(page, 'prepareResolution', K);
    const peer = await context.newPage(); await setup(peer, origin, principal);
    const inputs = [choice(preview, 'cloud'), choice(preview, 'local')];
    const race = await Promise.all([page, peer].map((p, i) => call(p, 'resolveConflict', inputs[i])));
    assert.equal(race.filter(r => r.value).length, 1);
    const loser = race.findIndex(r => r.error), winner = 1 - loser;
    assert.deepEqual(race[loser].error, { code: 'RESOLUTION_STALE', input: inputs[loser] });
    assert.equal((await ok(page, 'snapshot', K)).generation, preview.generation + 1);
    await peer.evaluate(() => outbox.close()); await peer.close(); await page.evaluate(() => outbox.close());
    await context.close(); context = null;
    page = await openProfile(width); await setup(page, origin, principal);
    assert.deepEqual(await ok(page, 'resolveConflict', inputs[winner]), race[winner].value);
    assert.deepEqual(await sentinels(page), sentinelsBefore);

    // Persisted preview survives reload; all native abort locations roll back the
    // entire transaction (including a successful add), then exact input can retry.
    const abortPrincipal = randomUUID(); remote(abortPrincipal, M);
    await setup(page, origin, abortPrincipal); await conflict(page, M);
    preview = await ok(page, 'prepareResolution', M);
    await setup(page, origin, abortPrincipal);
    const abortInput = choice(preview, 'local'), abortBefore = await raw(page);
    for (const target of ['operations', 'metadata', 'replacement']) {
      const error = await page.evaluate(async ({ input, target }) => {
        const method = target === 'replacement' ? 'add' : 'put';
        const original = IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method] = function (...args) {
          const request = original.apply(this, args);
          if (this.name === (target === 'replacement' ? 'operations' : target)) {
            request.addEventListener('success', () => this.transaction.abort());
          }
          return request;
        };
        try { await outbox.resolveConflict(input); return null; }
        catch (e) { return { code: e.code, input: e.input }; }
        finally { IDBObjectStore.prototype[method] = original; }
      }, { input: abortInput, target });
      assert.deepEqual(error, { code: 'STORAGE_FAILED', input: abortInput });
      assert.deepEqual(await raw(page), abortBefore);
    }
    assert.equal(await ok(page, 'read', abortInput.replacementOperationId), null);
    assert.equal(await ok(page, 'readResolution', M, abortInput.resolutionId), null);
    const originalDecision = await ok(page, 'resolveConflict', abortInput);
    // Continuous response loss accounts for Chromium's transparent socket retries.
    const receiptKey = `${abortPrincipal}:${abortInput.replacementOperationId}`;
    loseResponse.add(receiptKey);
    assert.equal((await ok(page, 'replayNext', M)).state, 'retryable');
    assert.equal((await call(page, 'prepareResolution', M)).error.code, 'RESOLUTION_UNCERTAIN');
    const pending = await ok(page, 'read', abortInput.replacementOperationId);
    const committed = states.get(id(abortPrincipal, M));
    assert.equal(commits.filter(c => c.operation === abortInput.replacementOperationId).length, 1);
    loseResponse.delete(receiptKey);
    remote(abortPrincipal, M, [{ newer: true }]);
    await setup(page, origin, abortPrincipal);
    const replay = await ok(page, 'replayNext', M);
    assert.equal(replay.state, 'acknowledged'); assert.equal(replay.response.data.replayed, true);
    assert.equal(replay.response.data.state_revision, committed.state_revision);
    assert.deepEqual(replay.cloud.value, [{ newer: true }]);
    assert.equal(commits.filter(c => c.operation === abortInput.replacementOperationId).length, 1);
    for (const request of requests.filter(r => r.operation === abortInput.replacementOperationId)) {
      assert.equal(request.body, pending.body); assert.equal(request.expected, `"${preview.cloud.state_revision}"`);
    }
    assert.deepEqual(await ok(page, 'resolveConflict', abortInput), originalDecision);

    // Failure of a fresh GET never grants permission from cached cloud. A held
    // actual HTTP GET loses freshness when another candidate is admitted.
    const stalePrincipal = randomUUID(); remote(stalePrincipal, K);
    await setup(page, origin, stalePrincipal); await conflict(page, K);
    preview = await ok(page, 'prepareResolution', K);
    failGET.add(id(stalePrincipal, K));
    assert.equal((await call(page, 'prepareResolution', K)).error.code, 'HTTP_503');
    assert.equal((await call(page, 'resolveConflict', choice(preview))).error.code, 'RESOLUTION_STALE');
    failGET.delete(id(stalePrincipal, K));
    let release, started;
    const held = new Promise(resolve => { release = resolve; });
    const reached = new Promise(resolve => { started = resolve; });
    await page.route('**/api/app-state?*', async route => { started(); await held; await route.continue(); });
    const preparing = call(page, 'prepareResolution', K); await reached;
    await enqueue(page, K); release();
    assert.equal((await preparing).error.code, 'RESOLUTION_STALE');
    await page.unroute('**/api/app-state?*');
    preview = await ok(page, 'prepareResolution', K);
    const peer2 = await context.newPage(); await setup(peer2, origin, stalePrincipal);
    const newerPreview = await ok(peer2, 'prepareResolution', K);
    assert.equal((await call(page, 'resolveConflict', choice(preview))).error.code, 'RESOLUTION_STALE');
    const remoteInput = choice(newerPreview, 'local');
    // A remote change AFTER preview is not silently fetched/rebased on commit.
    remote(stalePrincipal, K, [{ intervening: true }]);
    await ok(page, 'resolveConflict', remoteInput);
    assert.equal((await ok(page, 'replayNext', K)).state, 'conflict');
    const conflicted = await ok(page, 'read', remoteInput.replacementOperationId);
    assert.equal(conflicted.expectedRevision, newerPreview.cloud.state_revision);
    assert.equal(conflicted.operationId, remoteInput.replacementOperationId);
    assert.deepEqual(conflicted.value, remoteInput.value);
    assert.equal((await ok(page, 'replayNext', K)).state, 'conflict');
    assert.equal(requests.filter(r => r.operation === remoteInput.replacementOperationId).length, 1);
    await peer2.evaluate(() => outbox.close()); await peer2.close();
    assert.deepEqual(await sentinels(page), sentinelsBefore);
    await page.evaluate(() => outbox.close()); await context.close(); context = null;
    await rm(profile, { recursive: true, force: true }); profile = null;
    console.log(`PASS ${width}px resolution core: unchanged PR15 v1 conflict barrier, both keys/choices, history, native race/abort, reopen recovery, fresh GET/stale preview, retained 412, continuous response loss`);
  }
  console.log('PASS synthetic HTTP/auth only; no GUI, production, Next/Auth/Postgres or cloud CI acceptance claimed.');
} finally {
  try { await context?.close(); }
  finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    if (profile) await rm(profile, { recursive: true, force: true });
  }
}
