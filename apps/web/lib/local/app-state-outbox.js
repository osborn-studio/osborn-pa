import { isAppStateUpgradeRequired } from '../app-state-upgrade.js';
import Dexie from 'dexie';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = value => typeof value === 'string' && value.length === 36 && UUID.test(value);
const keys = new Set(['project-priority-v2', 'milestones']);
const failure = code => Object.assign(new Error(code), { code });
const clone = value => JSON.parse(JSON.stringify(value));
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const fields = (value, names) => plain(value) && Reflect.ownKeys(value).every(key => names.includes(key)
  && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const duration = n => Number.isSafeInteger(n) && n > 0 && n <= 86_400_000;
const checkKey = key => { if (!keys.has(key)) throw failure('INVALID_INPUT'); };

// Build a canonical JSON snapshot without invoking getters/toJSON or accepting
// properties that JSON would drop. Sorted record keys also tolerate JSONB order.
function jsonSnapshot(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value;
  if ((!plain(value) && !Array.isArray(value)) || ancestors.has(value)) throw failure('INVALID_INPUT');
  ancestors.add(value);
  const array = Array.isArray(value);
  const own = Reflect.ownKeys(value);
  if (array && (own.length !== value.length + 1 || Object.getPrototypeOf(value) !== Array.prototype)) throw failure('INVALID_INPUT');
  const result = array ? [] : {};
  for (const key of array ? Array.from({ length: value.length }, (_, i) => String(i)) : own.sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) throw failure('INVALID_INPUT');
    Object.defineProperty(result, key, { value: jsonSnapshot(descriptor.value, ancestors), enumerable: true, writable: true, configurable: true });
  }
  ancestors.delete(value);
  return result;
}
function records(value) {
  if (!Array.isArray(value)) throw failure('INVALID_INPUT');
  const result = jsonSnapshot(value);
  if (!result.every(plain)) throw failure('INVALID_INPUT');
  return result;
}
function inputSnapshot(input) {
  if (!fields(input, ['key', 'operationId', 'expectedRevision', 'observedGeneration', 'value'])
    || !uuid(input.operationId) || !(input.expectedRevision === null || uuid(input.expectedRevision))
    || !Number.isSafeInteger(input.observedGeneration) || input.observedGeneration < 0) throw failure('INVALID_INPUT');
  checkKey(input.key);
  return { key: input.key, operationId: input.operationId, expectedRevision: input.expectedRevision,
    observedGeneration: input.observedGeneration, value: records(input.value) };
}
function resolutionSnapshot(input) {
  if (!fields(input, ['key', 'previewId', 'resolutionId', 'choice', 'replacementOperationId', 'value'])
    || !uuid(input.previewId) || !uuid(input.resolutionId)) throw failure('INVALID_INPUT');
  checkKey(input.key);
  const result = { key: input.key, previewId: input.previewId, resolutionId: input.resolutionId, choice: input.choice };
  if (input.choice === 'cloud') {
    if ('value' in input || 'replacementOperationId' in input) throw failure('INVALID_INPUT');
  } else if (input.choice === 'local' && uuid(input.replacementOperationId)) {
    result.replacementOperationId = input.replacementOperationId;
    result.value = records(input.value);
  } else throw failure('INVALID_INPUT');
  return result;
}
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
function stateDTO(data, response, key, principalId) {
  if (response.status !== 200 || response.headers?.get('X-PA-Principal') !== principalId
    || response.headers.get('X-PA-State-Protocol') !== 'cas-v2' || !plain(data) || data.key !== key) throw failure('INVALID_RECEIPT');
  const absent = data.value === null && data.state_revision === null && data.updated_at === null;
  if (absent) {
    if (response.headers.get('ETag') !== null) throw failure('INVALID_RECEIPT');
  } else if (!uuid(data.state_revision) || !timestamp(data.updated_at)
    || response.headers.get('ETag') !== `"${data.state_revision}"`) throw failure('INVALID_RECEIPT');
  return { key, value: absent ? null : records(data.value), state_revision: data.state_revision, updated_at: data.updated_at };
}
function receiptDTO(data, response, claim, principalId) {
  const state = stateDTO(data, response, claim.key, principalId);
  if (state.value === null || state.state_revision === claim.expectedRevision
    || data.operation_id !== claim.operationId || response.headers.get('X-PA-Operation-ID') !== claim.operationId
    || typeof data.replayed !== 'boolean' || JSON.stringify(state.value) !== JSON.stringify(claim.value)) throw failure('INVALID_RECEIPT');
  return { ...state, operation_id: data.operation_id, replayed: data.replayed };
}
const initialMeta = key => ({ key, generation: 0, refreshEpoch: 0, cloud: null });
const view = row => row ? clone({ principalId: row.principalId, key: row.key, operationId: row.operationId,
  expectedRevision: row.expectedRevision, observedGeneration: row.observedGeneration, value: row.value,
  body: row.body, protocol: row.protocol, sequence: row.sequence, status: row.resolution ? 'resolved' : row.status,
  attempts: row.attempts, reason: row.reason, responseStatus: row.responseStatus, receipt: row.receipt,
  ...(row.resolution ? { resolution: row.resolution } : {}) }) : null;
// Markers are additive: raw conflicts remain a permanent stop for PR15 replay.
const unresolved = row => !row.resolution && row.status !== 'acknowledged';
function eligible(rows, principalId, key) {
  const safeConflict = row => row.status === 'conflict' && (
    (row.reason === 'LOCAL_GENERATION_CONFLICT' && row.attempts === 0)
    || (row.reason === 'STATE_CONFLICT' && row.responseStatus === 412 && Number.isSafeInteger(row.attempts) && row.attempts > 0));
  if (!rows.length || !safeConflict(rows[0]) || !rows.every((row, index) =>
    row.principalId === principalId && row.key === key && row.protocol === 'cas-v2'
    && (safeConflict(row) || (index > 0 && row.status === 'pending' && row.attempts === 0)))) {
    throw failure('RESOLUTION_UNCERTAIN');
  }
}
const previewView = preview => clone({ previewId: preview.previewId, key: preview.key,
  generation: preview.generation, cloud: preview.cloud, operations: preview.operations });
const storageDomainCodes = new Set(['OPERATION_CHANGED', 'GENERATION_EXHAUSTED',
  'RESOLUTION_CHANGED', 'RESOLUTION_STALE', 'RESOLUTION_UNCERTAIN']);
const pausedCodes = new Set(['AUTH_REQUIRED', 'AUTH_UNAVAILABLE', 'PRINCIPAL_MISMATCH', 'CLOSED']);

/**
 * Inactive core: no GUI subscriptions, scheduling, migration, or auto-replay.
 * getAuthenticatedUser MUST call actual auth.getUser() and return its verified
 * user (not getSession). Caller MUST synchronously close on every account/lifecycle
 * transition, including A -> B -> A. See ../../docs/app-state-outbox.md.
 */
export function createAppStateOutbox(options) {
  if (!fields(options, ['principalId', 'getActivePrincipal', 'getAuthenticatedUser', 'fetcher', 'leaseMs', 'requestTimeoutMs'])
    || !uuid(options.principalId) || typeof options.getActivePrincipal !== 'function'
    || typeof options.getAuthenticatedUser !== 'function'
    || ('fetcher' in options && typeof options.fetcher !== 'function')) throw failure('INVALID_OPTIONS');
  const { principalId, getActivePrincipal, getAuthenticatedUser,
    fetcher = (...args) => globalThis.fetch(...args), leaseMs = 30_000,
    requestTimeoutMs = Math.min(15_000, Math.floor(leaseMs / 2)) } = options;
  if (!duration(leaseMs) || !duration(requestTimeoutMs) || requestTimeoutMs >= leaseMs) throw failure('INVALID_OPTIONS');
  let db, owner, closed = false, closing;
  const controllers = new Set();
  function fence() {
    if (closed) throw failure('CLOSED');
    let active;
    try { active = getActivePrincipal(); } catch { throw failure('AUTH_REQUIRED'); }
    if (active !== principalId) throw failure(active == null ? 'AUTH_REQUIRED' : 'PRINCIPAL_MISMATCH');
  }
  async function checked(work) {
    fence(); const result = await work(); fence(); return result;
  }
  // The timeout covers headers AND body. Late adapter work checks alive() before
  // any next step; local cancellation never aborts the shared auth client.
  async function bounded(work, ms = requestTimeoutMs) {
    fence();
    const controller = new AbortController(); controllers.add(controller);
    let timer, onAbort, finished = false;
    const alive = () => { fence(); if (finished || controller.signal.aborted) throw failure('TIMEOUT'); };
    try {
      return await checked(() => Promise.race([
        new Promise((_, reject) => {
          onAbort = () => reject(failure(closed ? 'CLOSED' : 'TIMEOUT'));
          controller.signal.addEventListener('abort', onAbort, { once: true });
          timer = setTimeout(() => controller.abort(), ms);
        }),
        Promise.resolve().then(() => { alive(); return work(controller.signal, alive); }),
      ]));
    } finally {
      finished = true; clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort); controllers.delete(controller);
    }
  }
  async function verified() {
    let user;
    try { user = await bounded(() => getAuthenticatedUser()); }
    catch { fence(); throw failure('AUTH_UNAVAILABLE'); }
    fence();
    let verifiedId;
    try { verifiedId = user?.id; } catch { throw failure('AUTH_REQUIRED'); }
    if (!uuid(verifiedId)) throw failure('AUTH_REQUIRED');
    if (verifiedId !== principalId) throw failure('PRINCIPAL_MISMATCH');
  }
  async function database() {
    fence();
    if (!db) {
      db = new Dexie(`osborn_pa_app_state_outbox_v1:${principalId}`);
      // Unchanged v1 schema. Compatibility relies on retained conflicts, not versions.
      db.version(1).stores({ operations: '++sequence, &operationId, key', metadata: '&key' });
      db.on('versionchange', () => {
        const current = db;
        void close(); current.close();
        return false; // Suppress Dexie's default diagnostic containing the account ID.
      });
      db.on('blocked', () => {}); // The bounded open fails safely; never log private names.
      owner = globalThis.crypto.randomUUID();
    }
    const current = db;
    if (!current.isOpen()) {
      try {
        await bounded(async (_signal, alive) => {
          await current.open();
          try { alive(); } catch (error) { current.close(); throw error; }
        });
      } catch (error) { current.close(); if (db === current) db = undefined; throw error; }
    }
    fence(); return current;
  }
  // Transactions contain IDB only. checked() fences each read/write, and the
  // outside check waits for COMMIT, so a resolved add() is never called saved.
  async function storage(mode, work) {
    fence();
    try {
      const current = await checked(database);
      return await checked(() => current.transaction(mode, current.operations, current.metadata, async () => work(current)));
    } catch (error) {
      fence();
      if (storageDomainCodes.has(error?.code)) throw error;
      throw failure('STORAGE_FAILED');
    }
  }
  const meta = async (current, key) => (await checked(() => current.metadata.get(key))) ?? initialMeta(key);
  async function bump(current, metadata) {
    if (!Number.isSafeInteger(metadata.generation + 1)) throw failure('GENERATION_EXHAUSTED');
    metadata.generation++;
    await checked(() => current.metadata.put(metadata));
  }
  async function enqueue(input) {
    let candidate;
    try { candidate = inputSnapshot(input); } catch { throw failure('INVALID_INPUT'); }
    fence();
    const original = JSON.stringify(candidate), body = JSON.stringify({ value: candidate.value });
    try {
      return await checked(() => storage('rw', async current => {
        const existing = await checked(() => current.operations.where('operationId').equals(candidate.operationId).first());
        if (existing) {
          if (existing.original !== original || existing.protocol !== 'cas-v2' || existing.principalId !== principalId) throw failure('OPERATION_CHANGED');
          return view(existing);
        }
        const metadata = await meta(current, candidate.key); fence();
        const stale = candidate.observedGeneration !== metadata.generation;
        const row = { ...candidate, principalId, original, body, protocol: 'cas-v2',
          status: stale ? 'conflict' : 'pending', reason: stale ? 'LOCAL_GENERATION_CONFLICT' : null,
          attempts: 0, responseStatus: null, receipt: null, owner: null, fence: 0, leaseUntil: 0 };
        row.sequence = await checked(() => current.operations.add(row));
        await bump(current, metadata); fence(); return view(row);
      }));
    } catch (error) {
      fence();
      if (error?.code === 'STORAGE_FAILED') error.input = clone(candidate);
      throw error;
    }
  }
  async function snapshot(key) {
    checkKey(key);
    return checked(() => storage('r', async current => {
      const metadata = await meta(current, key); fence();
      const rows = await checked(() => current.operations.where('key').equals(key).sortBy('sequence'));
      return { generation: metadata.generation, cloud: clone(metadata.cloud), cloudFresh: false, operations: rows.map(view) };
    }));
  }
  async function read(operationId) {
    if (!uuid(operationId)) throw failure('INVALID_INPUT');
    return checked(() => storage('r', async current => view(await checked(() => current.operations.where('operationId').equals(operationId).first()))));
  }
  const headers = () => ({ 'X-PA-Expected-Principal': principalId, 'X-PA-State-Protocol': 'cas-v2' });
  // Preserve HTTP status even if a malformed/hung error body cannot be parsed.
  async function request(key, init, ms = requestTimeoutMs) {
    let response = null;
    try {
      return await bounded(async (signal, alive) => {
        response = await fetcher(`/api/app-state?key=${encodeURIComponent(key)}`, {
          credentials: 'same-origin', redirect: 'error', cache: 'no-store', ...init, signal,
        });
        alive();
        let data;
        if (typeof response?.json !== 'function') return { response, data: null, error: 'INVALID_RECEIPT' };
        try { data = await response.json(); } catch (error) {
          alive();
          const network = error instanceof TypeError || ['TypeError', 'AbortError'].includes(error?.name);
          return { response, data: null, error: network ? 'NETWORK_ERROR' : 'INVALID_RECEIPT' };
        }
        alive(); return { response, data, error: null };
      }, ms);
    } catch (error) {
      fence();
      return { response, data: null, error: error?.code === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK_ERROR' };
    }
  }
  function httpFailure(result) {
    const status = result.response?.status;
    if (status === 401 || (status === 409 && result.data?.error === 'principal_changed')) return 'AUTH_REQUIRED';
    return Number.isInteger(status) && status >= 100 && status <= 599 ? `HTTP_${status}` : result.error ?? 'INVALID_RECEIPT';
  }
  async function freshRead(key, preparing) {
    checkKey(key); fence();
    const capture = await checked(() => storage('rw', async current => {
      const metadata = await meta(current, key); fence();
      if (!Number.isSafeInteger(metadata.refreshEpoch + 1)) throw failure('GENERATION_EXHAUSTED');
      metadata.refreshEpoch++; await checked(() => current.metadata.put(metadata));
      return { generation: metadata.generation, epoch: metadata.refreshEpoch };
    }));
    await checked(verified);
    const result = await checked(() => request(key, { method: 'GET', headers: headers() }));
    if (result.response?.status !== 200) throw failure(httpFailure(result));
    if (result.error) throw failure(result.error);
    let cloud;
    try { cloud = stateDTO(result.data, result.response, key, principalId); }
    catch { throw failure('INVALID_RECEIPT'); }
    if (preparing) await checked(verified);
    return checked(() => storage('rw', async current => {
      const metadata = await meta(current, key); fence();
      if (metadata.generation !== capture.generation || metadata.refreshEpoch !== capture.epoch) {
        if (preparing) throw failure('RESOLUTION_STALE');
        return { generation: metadata.generation, cloud: clone(metadata.cloud), cloudFresh: false, error: 'STALE_REFRESH' };
      }
      if (JSON.stringify(metadata.cloud) !== JSON.stringify(cloud)) {
        metadata.cloud = cloud; await bump(current, metadata); fence();
      }
      if (preparing) {
        const rows = (await checked(() => current.operations.where('key').equals(key).sortBy('sequence'))).filter(unresolved);
        eligible(rows, principalId, key);
        const preview = { previewId: globalThis.crypto.randomUUID(), key, principalId,
          generation: metadata.generation, epoch: metadata.refreshEpoch, cloud: clone(cloud),
          operations: rows.map(view), binding: JSON.stringify(rows) };
        metadata.resolutionPreview = preview;
        await checked(() => current.metadata.put(metadata));
        return previewView(preview);
      }
      return { generation: metadata.generation, cloud: clone(cloud), cloudFresh: true, error: null };
    }));
  }
  async function refresh(key) { return freshRead(key, false); }
  async function prepareResolution(key) { return freshRead(key, true); }
  async function readResolution(key, resolutionId) {
    checkKey(key); if (!uuid(resolutionId)) throw failure('INVALID_INPUT');
    return checked(() => storage('r', async current => {
      const metadata = await meta(current, key);
      return clone(metadata.resolutions?.find(item => item.resolutionId === resolutionId) ?? null);
    }));
  }
  async function resolveConflict(input) {
    let candidate;
    try { candidate = resolutionSnapshot(input); } catch { throw failure('INVALID_INPUT'); }
    fence();
    const original = JSON.stringify(candidate);
    try {
      await checked(verified);
      return await checked(() => storage('rw', async current => {
        const metadata = await meta(current, candidate.key);
        // Recovery precedes all freshness checks, including replacement progress.
        const prior = metadata.resolutions?.find(item => item.resolutionId === candidate.resolutionId);
        if (prior) {
          if (JSON.stringify(prior.input) !== original) throw failure('RESOLUTION_CHANGED');
          return clone(prior);
        }
        const preview = metadata.resolutionPreview;
        if (!preview || preview.previewId !== candidate.previewId || preview.key !== candidate.key
          || preview.principalId !== principalId || preview.epoch !== metadata.refreshEpoch
          || preview.generation !== metadata.generation
          || JSON.stringify(preview.cloud) !== JSON.stringify(metadata.cloud)) throw failure('RESOLUTION_STALE');
        const rows = (await checked(() => current.operations.where('key').equals(candidate.key).sortBy('sequence'))).filter(unresolved);
        if (JSON.stringify(rows) !== preview.binding) throw failure('RESOLUTION_STALE');
        eligible(rows, principalId, candidate.key);
        if (candidate.choice === 'local' && await checked(() => current.operations.where('operationId').equals(candidate.replacementOperationId).first())) {
          throw failure('OPERATION_CHANGED');
        }
        if (!Number.isSafeInteger(metadata.generation + 1)) throw failure('GENERATION_EXHAUSTED');
        const decision = { principalId, key: candidate.key, resolutionId: candidate.resolutionId,
          previewId: candidate.previewId, input: clone(candidate), operations: rows.map(view),
          cloud: clone(preview.cloud), choice: candidate.choice,
          replacementOperationId: candidate.replacementOperationId ?? null, resultingGeneration: metadata.generation + 1 };
        // Preserve raw conflict/pending statuses and every original request field.
        // The first retained conflict is also the unchanged PR15 replay barrier.
        for (const row of rows) {
          row.resolution = { resolutionId: candidate.resolutionId, priorStatus: row.status };
          await checked(() => current.operations.put(row));
        }
        if (candidate.choice === 'local') {
          const replacement = { key: candidate.key, operationId: candidate.replacementOperationId,
            expectedRevision: preview.cloud.state_revision, observedGeneration: decision.resultingGeneration, value: clone(candidate.value) };
          await checked(() => current.operations.add({ ...replacement, principalId,
            original: JSON.stringify(replacement), body: JSON.stringify({ value: replacement.value }), protocol: 'cas-v2',
            status: 'pending', reason: null, attempts: 0, responseStatus: null, receipt: null,
            owner: null, fence: 0, leaseUntil: 0 }));
        }
        metadata.resolutions = [...(metadata.resolutions ?? []), decision];
        metadata.resolutionPreview = null;
        await bump(current, metadata);
        return clone(decision);
      }));
    } catch (error) {
      fence();
      if (error?.code === 'STORAGE_FAILED' || storageDomainCodes.has(error?.code)) error.input = clone(candidate);
      throw error;
    }
  }
  const owns = (row, claim) => row?.status === 'in_flight' && row.owner === owner && row.fence === claim.fence;
  async function claimNext(key) {
    return storage('rw', async current => {
      const rows = await checked(() => current.operations.where('key').equals(key).sortBy('sequence'));
      const row = rows.find(unresolved);
      if (!row) return { state: 'idle' };
      if (['conflict', 'blocked'].includes(row.status)) return { state: row.status, operation: view(row), reason: row.reason };
      if (row.status === 'in_flight' && row.leaseUntil > Date.now()) return { state: 'busy' };
      const metadata = await meta(current, key); fence();
      Object.assign(row, { status: 'in_flight', owner, fence: row.fence + 1, leaseUntil: Date.now() + leaseMs,
        attempts: row.attempts + 1, reason: null });
      await checked(() => current.operations.put(row)); await bump(current, metadata); fence();
      return { state: 'claimed', claim: row };
    });
  }
  async function settle(claim, patch) {
    return storage('rw', async current => {
      const row = await checked(() => current.operations.get(claim.sequence));
      if (!owns(row, claim)) return null;
      const metadata = await meta(current, row.key); fence();
      Object.assign(row, patch, { owner: null, leaseUntil: 0 });
      await checked(() => current.operations.put(row)); await bump(current, metadata); fence(); return view(row);
    });
  }
  // Revocation cleanup can write ONLY owned leases; it never returns private data.
  // It deliberately bypasses capability checks, but retains owner/fence CAS.
  async function release(claim, current = db) {
    if (!current?.isOpen()) return;
    await current.transaction('rw', current.operations, current.metadata, async () => {
      const rows = claim ? [await current.operations.get(claim.sequence)] : await current.operations.toArray();
      for (const row of rows) {
        if (!row || row.owner !== owner || row.status !== 'in_flight' || (claim && row.fence !== claim.fence)) continue;
        const metadata = (await current.metadata.get(row.key)) ?? initialMeta(row.key);
        if (!Number.isSafeInteger(metadata.generation + 1)) throw failure('GENERATION_EXHAUSTED');
        await current.operations.update(row.sequence, { status: 'pending', owner: null, leaseUntil: 0, fence: row.fence + 1 });
        await current.metadata.put({ ...metadata, generation: metadata.generation + 1 });
      }
    });
  }
  async function cleanup(claim, current = db) {
    let timer;
    try { await Promise.race([release(claim, current), new Promise(resolve => { timer = setTimeout(resolve, Math.min(requestTimeoutMs, 1000)); })]); }
    catch { /* Lease expiry is the bounded crash/failure fallback. */ }
    finally { clearTimeout(timer); }
  }
  const resultView = (state, extra = {}) => ({ state, reason: null, operation: null, response: null,
    cloud: null, cloudFresh: false, cloudError: null, ...extra });
  async function replayNext(key) {
    checkKey(key); let claim;
    try {
      await checked(verified);
      const claimed = await checked(() => claimNext(key));
      if (claimed.state !== 'claimed') return resultView(claimed.state, { operation: claimed.operation ?? null, reason: claimed.reason ?? null });
      claim = claimed.claim;
      await checked(verified);
      const remaining = claim.leaseUntil - Date.now();
      if (remaining <= 1) {
        await cleanup(claim); fence(); return resultView('retryable', { reason: 'LEASE_EXPIRED' });
      }
      const result = await checked(() => request(key, { method: 'PUT', body: claim.body,
        headers: { ...headers(), 'Content-Type': 'application/json', 'X-PA-Operation-ID': claim.operationId,
          ...(claim.expectedRevision === null ? { 'If-None-Match': '*' } : { 'If-Match': `"${claim.expectedRevision}"` }) },
      }, Math.min(requestTimeoutMs, remaining - 1)));
      const status = result.response?.status;
      let state, reason, receipt = null;
      if (status === 200 && !result.error) {
        try { receipt = receiptDTO(result.data, result.response, claim, principalId); state = 'acknowledged'; reason = null; }
        catch { state = 'blocked'; reason = 'INVALID_RECEIPT'; }
      } else if (status > 200 && status < 300) {
        state = 'blocked'; reason = 'INVALID_RECEIPT';
      } else if (status === 401 || (status === 409 && result.data?.error === 'principal_changed')) {
        state = 'paused'; reason = 'AUTH_REQUIRED';
      } else if (status === 408 || status === 429 || status >= 500 || !result.response
        || (status === 200 && ['TIMEOUT', 'NETWORK_ERROR'].includes(result.error))) {
        state = 'retryable'; reason = status && status !== 200 ? httpFailure(result) : result.error;
      } else if (status === 412 && result.data?.error === 'state_conflict' && result.data.operation_id === claim.operationId && typeof result.data.replayed === 'boolean') {
        state = 'conflict'; reason = 'STATE_CONFLICT';
      } else if (!result.error && isAppStateUpgradeRequired(status, result.data)
        && result.response.headers?.get('X-PA-Principal') === principalId) {
        state = 'blocked'; reason = 'UPGRADE_REQUIRED';
      } else if (status === 409 && result.data?.error === 'operation_changed') {
        state = 'blocked'; reason = 'OPERATION_CHANGED';
      } else { state = 'blocked'; reason = status >= 200 && status < 300 ? 'INVALID_RECEIPT' : httpFailure(result); }
      // The synchronous capability hint can lag live auth. Verify again after
      // headers/body and before committing ANY result, outside the transaction.
      // A failed verification releases only our lease; the remote write may
      // already have committed, so recovery must reuse this exact operation ID.
      await checked(verified);
      const operation = await checked(() => settle(claim, { status: ['paused', 'retryable'].includes(state) ? 'pending' : state,
        reason, receipt, responseStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null }));
      if (!operation) return resultView('superseded');
      if (state === 'paused') return resultView(state, { reason });
      const response = { status: operation.responseStatus, data: receipt };
      if (state !== 'acknowledged') return resultView(state, { reason, operation, response });
      let fresh;
      try { fresh = await checked(() => refresh(key)); }
      catch (error) {
        fence(); if (pausedCodes.has(error?.code)) throw error;
        return resultView('acknowledged', { operation, response, cloudError: error.code });
      }
      fence(); return resultView('acknowledged', { operation, response, cloud: fresh.cloud,
        cloudFresh: fresh.cloudFresh, cloudError: fresh.error });
    } catch (error) {
      if (claim) await cleanup(claim);
      // No private data in paused/closed delivery, including auth adapter failures.
      let code = error?.code;
      try { fence(); } catch (revoked) { code = revoked.code; }
      if (pausedCodes.has(code)) return resultView(code === 'CLOSED' ? 'closed' : 'paused', { reason: code });
      throw error;
    }
  }
  function close() {
    if (closing) return closing;
    closed = true; for (const controller of controllers) controller.abort();
    const current = db;
    closing = (async () => { try { await cleanup(null, current); } finally { current?.close(); } })();
    return closing;
  }
  return { snapshot, enqueue, refresh, replayNext, read, prepareResolution, resolveConflict, readResolution, close };
}
