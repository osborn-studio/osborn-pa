#!/usr/bin/env node
// Native Chromium + actual bundled core + native IDB. HTTP and auth are synthetic;
// this fixture is NOT Next/Auth/Postgres proof or business GUI acceptance.
import assert from 'node:assert/strict';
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
const fail503 = new Set(), loseResponse = new Set();
const id = (principal, key) => `${principal}:${key}`;
const stamp = '2026-09-17T01:02:03.123456+00:00';
const built = await build({ stdin: { contents: `export { createAppStateOutbox } from './apps/web/lib/local/app-state-outbox.js';`,
  resolveDir: root }, bundle: true, write: false, format: 'iife', globalName: 'AppStateCore', platform: 'browser' });
const bundle = built.outputFiles[0].text;
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://fixture.local');
    if (url.pathname === '/core.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(bundle); return; }
    if (url.pathname !== '/api/app-state') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Synthetic app-state core fixture</title><script src="/core.js"></script>'); return;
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
    if (req.method === 'GET') { requests.push({ method: 'GET', principal, key }); send(200, states.get(stateKey) ?? { key, value: null, state_revision: null, updated_at: null }, true); return; }
    assert.equal(req.method, 'PUT');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw), operation = req.headers['x-pa-operation-id']; assert.ok(operation);
    const expected = req.headers['if-match'] ?? null;
    assert.ok(expected ? req.headers['if-none-match'] === undefined : req.headers['if-none-match'] === '*');
    requests.push({ method: 'PUT', principal, key, operation, expected, createOnly: req.headers['if-none-match'] ?? null, body: raw });
    if (fail503.has(stateKey)) { send(503, { error: 'protocol_unavailable' }); return; }
    const receiptKey = `${principal}:${operation}`, signature = JSON.stringify({ key, expected, body });
    const prior = receipts.get(receiptKey);
    if (prior) {
      if (prior.signature !== signature) { send(409, { error: 'operation_changed' }); return; }
      if (loseResponse.has(receiptKey)) { res.destroy(); return; }
      send(200, { ...prior.data, replayed: true }, true); return;
    }
    const current = states.get(stateKey);
    if (expected ? `"${current?.state_revision}"` !== expected : Boolean(current)) {
      send(412, { error: 'state_conflict', operation_id: operation, replayed: false }); return;
    }
    const state = { key, value: body.value, state_revision: randomUUID(), updated_at: stamp };
    const data = { ...state, operation_id: operation, replayed: false };
    states.set(stateKey, state); receipts.set(receiptKey, { signature, data });
    commits.push({ principal, key, operation, revision: state.state_revision });
    // Chromium may retry a reset before headers transparently. Keep losing ALL
    // responses for this operation until the test explicitly removes the fault,
    // including historical receipt responses above. A retry never commits again.
    if (loseResponse.has(receiptKey)) { res.destroy(); return; }
    send(200, data, true);
  } catch { res.writeHead(500); res.end('{"error":"fixture_failed"}'); }
});
let context, profile;
const check = (condition, label) => assert.ok(condition, label);
async function openProfile(width) {
  // Missing browser or unavailable sandbox MUST fail; never silently skip.
  context = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width, height: 900 } });
  return context.pages()[0] ?? await context.newPage();
}
async function setup(page, origin, principal, options = {}) {
  await page.goto(origin);
  await page.evaluate(({ principal, options }) => {
    window.principal = principal;
    window.outbox = AppStateCore.createAppStateOutbox({ principalId: principal, getActivePrincipal: () => window.principal,
      // Explicit SYNTHETIC verified user fixture. Production must call auth.getUser().
      getAuthenticatedUser: async () => ({ id: window.principal }), ...options });
  }, { principal, options });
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
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const width of [1440, 390]) {
    profile = await mkdtemp(join(tmpdir(), `pa-app-state-${width}-`));
    let page = await openProfile(width);
    const principal = randomUUID(), operationId = randomUUID(), revision = randomUUID();
    states.set(id(principal, K), { key: K, value: [{ old: true }], state_revision: revision, updated_at: stamp });
    await setup(page, origin, principal); const old = await sentinels(page, true);
    const input = { key: K, operationId, expectedRevision: revision, observedGeneration: 0, value: [{ local: 'survives reload' }] };
    const admitted = await page.evaluate(input => outbox.enqueue(input), input); assert.equal(admitted.status, 'pending');
    fail503.add(id(principal, K));
    assert.equal((await page.evaluate(key => outbox.replayNext(key), K)).state, 'retryable');
    await setup(page, origin, principal); // Reload destroys JS, keeps native IDB.
    let snapshot = await page.evaluate(async key => { await outbox.refresh(key); return outbox.snapshot(key); }, K);
    assert.equal(snapshot.operations[0].status, 'pending'); assert.deepEqual(snapshot.operations[0].value, input.value);
    assert.deepEqual(snapshot.cloud.value, [{ old: true }]); assert.equal(snapshot.cloudFresh, false);
    await page.evaluate(() => outbox.close()); await context.close(); context = null;
    page = await openProfile(width); await setup(page, origin, principal);
    snapshot = await page.evaluate(key => outbox.snapshot(key), K);
    assert.deepEqual(snapshot.operations[0].value, input.value); assert.equal(snapshot.operations[0].operationId, operationId);
    assert.deepEqual(await sentinels(page), old);
    fail503.delete(id(principal, K));
    assert.equal((await page.evaluate(key => outbox.replayNext(key), K)).state, 'acknowledged');
    const attempts = requests.filter(r => r.operation === operationId); assert.equal(attempts.length, 2);
    assert.equal(attempts[0].body, attempts[1].body); assert.equal(attempts[0].expected, attempts[1].expected);

    // Same-origin pages race actual native IDB admission from the same snapshot.
    const peer = await context.newPage(), racePrincipal = randomUUID();
    await page.evaluate(() => outbox.close()); await setup(page, origin, racePrincipal); await setup(peer, origin, racePrincipal);
    const generations = await Promise.all([page, peer].map(p => p.evaluate(key => outbox.snapshot(key), K)));
    assert.deepEqual(generations.map(s => s.generation), [0, 0]);
    const raceInputs = [0, 1].map(n => ({ ...input, operationId: randomUUID(), expectedRevision: null, value: [{ tab: n }] }));
    const race = await Promise.all([page, peer].map((p, n) => p.evaluate(input => outbox.enqueue(input), raceInputs[n])));
    assert.deepEqual(race.map(r => r.status).sort(), ['conflict', 'pending']);
    snapshot = await page.evaluate(key => outbox.snapshot(key), K); assert.equal(snapshot.generation, 2);
    assert.equal(snapshot.operations[1].reason, 'LOCAL_GENERATION_CONFLICT');
    await peer.evaluate(() => outbox.close()); await peer.close(); await page.evaluate(() => outbox.close());

    // Explicit injection: native transaction abort AFTER add succeeds, BEFORE commit.
    await setup(page, origin, randomUUID());
    const aborted = await page.evaluate(async input => {
      await outbox.snapshot(input.key);
      const original = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args) {
        const request = original.apply(this, args);
        if (this.name === 'operations') request.addEventListener('success', () => this.transaction.abort());
        return request;
      };
      let error;
      try { await outbox.enqueue(input); } catch (e) { error = { code: e.code, input: e.input }; }
      finally { IDBObjectStore.prototype.add = original; }
      return { error, snapshot: await outbox.snapshot(input.key) };
    }, input);
    assert.equal(aborted.error.code, 'STORAGE_FAILED'); assert.deepEqual(aborted.error.input, input);
    assert.equal(aborted.snapshot.generation, 0); assert.deepEqual(aborted.snapshot.operations, []);
    await page.evaluate(() => outbox.close());

    // Explicit injection: native open throws; no false local saved result.
    await setup(page, origin, randomUUID());
    const openError = await page.evaluate(async input => {
      const original = IDBFactory.prototype.open;
      IDBFactory.prototype.open = () => { throw new DOMException('Synthetic open failure', 'UnknownError'); };
      try { await outbox.enqueue(input); return null; } catch (e) { return { code: e.code, input: e.input }; }
      finally { IDBFactory.prototype.open = original; }
    }, input);
    assert.equal(openError.code, 'STORAGE_FAILED'); assert.deepEqual(openError.input, input);
    await page.evaluate(() => outbox.close());

    // Explicit blocked/open fixture: a native v1 connection prevents Dexie's v10
    // upgrade. This intentionally creates a blocker, not an old-cache adoption test.
    const blockedPrincipal = randomUUID(); await setup(page, origin, blockedPrincipal, { leaseMs: 1000, requestTimeoutMs: 100 });
    const blocked = await page.evaluate(async input => {
      const blocker = await new Promise((resolve, reject) => {
        const request = indexedDB.open(`osborn_pa_app_state_outbox_v1:${window.principal}`, 1);
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      // Deliberately retain old connection on versionchange until timeout.
      let error;
      try { await outbox.enqueue(input); } catch (e) { error = { code: e.code, input: e.input }; }
      finally { blocker.close(); await outbox.close(); }
      return error;
    }, input);
    assert.equal(blocked.code, 'STORAGE_FAILED'); assert.deepEqual(blocked.input, input);

    // Synthetic HTTP commits then destroys response. A later mock writer changes
    // remote state; replay must return the historical receipt + latest GET.
    const lossPrincipal = randomUUID(), lostId = randomUUID(); await setup(page, origin, lossPrincipal);
    const lossInput = { key: M, operationId: lostId, expectedRevision: null, observedGeneration: 0, value: [{ first: true }] };
    const lossReceiptKey = `${lossPrincipal}:${lostId}`;
    await page.evaluate(input => outbox.enqueue(input), lossInput); loseResponse.add(lossReceiptKey);
    assert.equal((await page.evaluate(key => outbox.replayNext(key), M)).state, 'retryable');
    const pendingLoss = await page.evaluate(operation => outbox.read(operation), lostId);
    assert.equal(pendingLoss.status, 'pending'); assert.deepEqual(pendingLoss.value, lossInput.value);
    assert.equal(pendingLoss.expectedRevision, null); assert.equal(pendingLoss.operationId, lostId);
    const committed = states.get(id(lossPrincipal, M)); check(committed, 'fixture committed before response loss');
    assert.deepEqual(commits.filter(c => c.operation === lostId), [{ principal: lossPrincipal, key: M, operation: lostId, revision: committed.state_revision }]);
    loseResponse.delete(lossReceiptKey); // Only the test ends the persistent fault.
    const laterId = randomUUID();
    const later = await page.evaluate(async ({ principal, revision, operation }) => {
      const response = await fetch('/api/app-state?key=milestones', { method: 'PUT', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-PA-Expected-Principal': principal, 'X-PA-State-Protocol': 'cas-v2',
          'X-PA-Operation-ID': operation, 'If-Match': `"${revision}"` }, body: JSON.stringify({ value: [{ latest: true }] }) });
      if (response.status !== 200) throw Error('synthetic later write failed'); return response.json();
    }, { principal: lossPrincipal, revision: committed.state_revision, operation: laterId });
    await setup(page, origin, lossPrincipal);
    const replay = await page.evaluate(key => outbox.replayNext(key), M);
    assert.equal(replay.state, 'acknowledged'); assert.equal(replay.response.data.replayed, true);
    assert.equal(replay.response.data.state_revision, committed.state_revision); assert.equal(replay.cloud.state_revision, later.state_revision);
    assert.deepEqual(replay.cloud.value, [{ latest: true }]); assert.equal(replay.cloudFresh, true);
    assert.equal(states.get(id(lossPrincipal, M)).state_revision, later.state_revision);
    assert.equal((await page.evaluate(key => outbox.replayNext(key), M)).state, 'idle');
    const lostAttempts = requests.filter(r => r.operation === lostId); assert.ok(lostAttempts.length >= 2);
    for (const attempt of lostAttempts) assert.deepEqual(attempt, { method: 'PUT', principal: lossPrincipal, key: M,
      operation: lostId, expected: null, createOnly: '*', body: pendingLoss.body });
    assert.deepEqual(commits.filter(c => c.operation === lostId), [{ principal: lossPrincipal, key: M, operation: lostId, revision: committed.state_revision }]);
    assert.deepEqual(await sentinels(page), old);
    await page.evaluate(() => outbox.close()); await context.close(); context = null;
    await rm(profile, { recursive: true, force: true }); profile = null;
    console.log(`PASS ${width}px core fixture: native IDB reload/profile reopen, two-page stale race, injected abort/open/blocked failures, 503 retry, historical replay + newer GET, old sentinels unchanged`);
  }
  console.log('PASS synthetic HTTP/auth only; no Next/Auth/Postgres or business GUI acceptance claimed.');
} finally {
  try { await context?.close(); }
  finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    if (profile) await rm(profile, { recursive: true, force: true });
  }
}
