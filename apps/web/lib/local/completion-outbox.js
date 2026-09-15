import Dexie from 'dexie';
import { validateCompletionV2Command, validateCompletionV2Receipt } from '../life/completion-v2-contract.js';

// Legacy v1 browser-safe command/receipt boundary. Keep in step with
// life-completion-command.js; never import that service-role module here.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRINCIPAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUUID = value => typeof value === 'string' && UUID.test(value);
const sameUUID = (a, b) => isUUID(a) && isUUID(b) && a.toLowerCase() === b.toLowerCase();
const onlyKeys = (value, keys) => value !== null && typeof value === 'object'
  && Object.getPrototypeOf(value) === Object.prototype
  && Reflect.ownKeys(value).every(key => keys.includes(key)
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const failure = code => Object.assign(new Error(code), { code });
const positiveDuration = value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;

// Validate calendar components, but never round-trip the lock token through Date.
function timestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [, y, m, d, h, min, sec, , oh = '0', om = '0'] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    && Number(h) < 24 && Number(min) < 60 && Number(sec) < 60 && Number(oh) < 16 && Number(om) < 60;
}

function normalize(input) {
  if (!onlyKeys(input, ['source', 'sourceId', 'done', 'eventUuid', 'expectedUpdatedAt', 'applyLinks'])
    || !['goal', 'event'].includes(input.source) || !isUUID(input.sourceId) || typeof input.done !== 'boolean'
    || !isUUID(input.eventUuid) || !Object.hasOwn(input, 'expectedUpdatedAt')
    || ('applyLinks' in input && typeof input.applyLinks !== 'boolean')
    || ('expectedUpdatedAt' in input && input.expectedUpdatedAt !== null && !timestamp(input.expectedUpdatedAt))) {
    throw failure('INVALID_COMMAND');
  }
  return { source: input.source, sourceId: input.sourceId.toLowerCase(), done: input.done,
    eventUuid: input.eventUuid.toLowerCase(),
    expectedUpdatedAt: input.expectedUpdatedAt, applyLinks: input.applyLinks ?? true };
}

function validReceipt(data, command) {
  const rowKeys = ['id', 'done', 'status', 'updated_at', 'completion_event_uuid'];
  const nullableText = value => value === null || typeof value === 'string';
  const validRow = (row, goal) => onlyKeys(row, goal ? [...rowKeys, 'done_at', 'previous_work_status', 'reopened_from'] : rowKeys)
    && isUUID(row.id) && row.done === command.done && typeof row.status === 'string'
    && timestamp(row.updated_at) && sameUUID(row.completion_event_uuid, command.eventUuid)
    && (!goal || ((row.done_at === null || timestamp(row.done_at))
      && nullableText(row.previous_work_status) && nullableText(row.reopened_from)));
  return onlyKeys(data, ['version', 'event_uuid', 'source', 'source_id', 'done', 'apply_links', 'goals', 'events'])
    && data.version === 1 && sameUUID(data.event_uuid, command.eventUuid) && data.source === command.source
    && sameUUID(data.source_id, command.sourceId) && data.done === command.done && data.apply_links === command.applyLinks
    && Array.isArray(data.goals) && Array.isArray(data.events)
    && data.goals.every(row => validRow(row, true)) && data.events.every(row => validRow(row, false))
    && data[command.source === 'goal' ? 'goals' : 'events'].some(row => sameUUID(row.id, command.sourceId));
}

// Only an absent field means legacy v1. Explicit undefined/null/unknown never downgrade.
const storedProtocol = row => Object.hasOwn(row, 'protocolVersion') ? row.protocolVersion : 1;
const supportedProtocol = version => version === 1 || version === 2;
const nonterminal = row => ['pending', 'in_flight', 'blocked'].includes(row.status);
const sameSource = (a, b) => a.source === b.source && sameUUID(a.sourceId, b.sourceId);
function validProtocolReceipt(data, command, version) {
  if (version === 1) return validReceipt(data, command);
  if (version !== 2) return false;
  try { validateCompletionV2Receipt(data, command); return true; }
  catch { return false; }
}

const view = row => row ? ({ seq: row.seq, protocolVersion: storedProtocol(row), command: JSON.parse(row.body), status: row.status,
  attempts: row.attempts, lastError: row.lastError, serverCode: serverCode(row.serverCode), dismissedAt: row.dismissedAt ?? null,
  receipt: row.status === 'acknowledged' && row.receipt ? JSON.parse(row.receipt) : null }) : null;
const dismissible = new Set([400, 403, 404, 409, 413, 422].map(status => `HTTP_${status}`));
const serverCodes = new Set(['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT', 'LINK_OWNERSHIP_CONFLICT',
  'PREDECESSOR_UNKNOWN', 'PREDECESSOR_MISMATCH',
  'INVALID_COMMAND', 'BODY_TOO_LARGE', 'NOT_FOUND', 'UNAUTHORIZED', 'INTERNAL_ERROR', 'TEMPORARILY_UNAVAILABLE']);
const serverCode = value => typeof value === 'string' && serverCodes.has(value) ? value : null;

/**
 * Permanently bind to a server-approved principal. getActivePrincipal synchronously
 * snapshots the active UI's last approved UUID (or null); it is NOT server auth.
 * getAuthenticatedUser MUST call
 * the actual auth.getUser(), returning its verified user or null (never a session).
 * See docs/refactor/completion-outbox.md for lifecycle and blocked-command policy.
 */
export function createCompletionOutbox(options) {
  if (!onlyKeys(options, ['principalId', 'getActivePrincipal', 'getAuthenticatedUser', 'fetcher', 'leaseMs', 'requestTimeoutMs', 'protocolVersion'])
    || typeof options.principalId !== 'string' || !PRINCIPAL.test(options.principalId)
    || typeof options.getActivePrincipal !== 'function'
    || typeof options.getAuthenticatedUser !== 'function'
    || ('fetcher' in options && typeof options.fetcher !== 'function')
    || ('protocolVersion' in options && !supportedProtocol(options.protocolVersion))) throw failure('INVALID_OPTIONS');
  const { getActivePrincipal, getAuthenticatedUser, fetcher = (...args) => globalThis.fetch(...args),
    protocolVersion = 1, leaseMs = 30_000, requestTimeoutMs = Math.min(15_000, Math.floor(leaseMs / 2)) } = options;
  if (!positiveDuration(leaseMs) || !positiveDuration(requestTimeoutMs) || requestTimeoutMs >= leaseMs) {
    throw failure('INVALID_OPTIONS');
  }
  const principalId = options.principalId.toLowerCase();
  // No IndexedDB construction, open, network, or timer until an explicit operation.
  let db, owner, closed = false, running = false, closing;
  const controllers = new Set();
  const assertOpen = () => { if (closed) throw failure('CLOSED'); };
  function assertPrincipal() {
    assertOpen();
    const active = getActivePrincipal();
    if (typeof active !== 'string' || !PRINCIPAL.test(active)) throw failure('AUTH_REQUIRED');
    if (active.toLowerCase() !== principalId) throw failure('PRINCIPAL_MISMATCH');
  }
  // Synchronous principal checks around DB awaits also work inside Dexie transactions.
  // Only IndexedDB work belongs there; fresh auth and fetch always run outside them.
  async function checked(work) {
    assertPrincipal();
    const result = await work();
    assertPrincipal();
    return result;
  }
  async function assertVerifiedPrincipal() {
    assertPrincipal();
    if (globalThis.navigator?.onLine === false) throw failure('OFFLINE');
    let user;
    try { user = await bounded(() => getAuthenticatedUser(), requestTimeoutMs); }
    catch { assertPrincipal(); throw failure('AUTH_UNAVAILABLE'); }
    assertPrincipal();
    if (globalThis.navigator?.onLine === false) throw failure('OFFLINE');
    if (!user || typeof user.id !== 'string' || !PRINCIPAL.test(user.id)) throw failure('AUTH_REQUIRED');
    if (user.id.toLowerCase() !== principalId) throw failure('PRINCIPAL_MISMATCH');
  }
  async function database() {
    assertOpen();
    if (!db) {
      db = new Dexie(`osborn_pa_completion_outbox_v1:${principalId}`);
      db.version(1).stores({ commands: '++seq, &eventUuid, status' });
      owner = globalThis.crypto.randomUUID();
    }
    if (!db.isOpen()) await checked(() => db.open());
    assertPrincipal();
    return db;
  }
  async function guarded(work) {
    assertPrincipal();
    const db = await database();
    return checked(() => work(db));
  }
  const head = table => table.orderBy('seq').filter(row => !['acknowledged', 'dismissed'].includes(row.status)).first();
  const owns = (row, claim) => row?.status === 'in_flight' && row.owner === owner && row.fence === claim.fence;

  async function enqueue(input) {
    // Snapshot before the first await: caller mutations cannot alter durable intent.
    const command = protocolVersion === 2 ? validateCompletionV2Command(input) : normalize(input);
    const body = JSON.stringify(command);
    return guarded(db => db.transaction('rw', db.commands, async () => {
      const existing = await checked(() => db.commands.where('eventUuid').equals(command.eventUuid).first());
      if (existing) {
        if (storedProtocol(existing) !== protocolVersion || existing.body !== body) throw failure('IDEMPOTENCY_CONFLICT');
        return view(existing);
      }
      // Scans use the existing table inside this admission transaction; no new index.
      const unresolved = await checked(() => db.commands.orderBy('seq').filter(nonterminal).toArray());
      if (unresolved.some(row => storedProtocol(row) === 2
        && sameUUID(JSON.parse(row.body).predecessorUuid, command.eventUuid))) {
        throw failure('FORWARD_DEPENDENCY');
      }
      const sameSourceRows = unresolved.filter(row => sameSource(JSON.parse(row.body), command));
      const latest = sameSourceRows.at(-1);
      if ((command.expectedUpdatedAt !== null && latest)
        || (protocolVersion === 1 && sameSourceRows.some(row => storedProtocol(row) === 2))
        || (protocolVersion === 2 && latest && !sameUUID(command.predecessorUuid, latest.eventUuid))) {
        throw failure('DEPENDENT_PRECONDITION');
      }
      let predecessor;
      if (protocolVersion === 2 && command.predecessorUuid !== null) {
        predecessor = await checked(() => db.commands.where('eventUuid').equals(command.predecessorUuid).first());
        if (predecessor) {
          const prior = JSON.parse(predecessor.body);
          if (!supportedProtocol(storedProtocol(predecessor)) || predecessor.status === 'dismissed') {
            throw failure('DEPENDENT_PRECONDITION');
          }
          if (predecessor.status === 'acknowledged') {
            let receipt;
            try { receipt = JSON.parse(predecessor.receipt); } catch { /* fail closed below */ }
            if (!validProtocolReceipt(receipt, prior, storedProtocol(predecessor))
              || !receipt[command.source === 'goal' ? 'goals' : 'events']
                .some(row => sameUUID(row.id, command.sourceId))) throw failure('DEPENDENT_PRECONDITION');
          } else if (!nonterminal(predecessor) || (!sameSource(prior, command) && prior.applyLinks !== true)) {
            throw failure('DEPENDENT_PRECONDITION');
          }
        }
        // Unknown UUIDs can be remote/server predecessors. Do not compare with a stale local ACK.
      }
      const row = { eventUuid: command.eventUuid, protocolVersion, body, status: 'pending', attempts: 0,
        lastError: null, serverCode: null, receipt: null, owner: null, leaseUntil: 0, fence: 0 };
      row.seq = await checked(() => db.commands.add(row));
      if (predecessor && !(predecessor.seq < row.seq)) throw failure('FORWARD_DEPENDENCY');
      return view(row);
    }));
  }
  async function read(eventUuid) {
    if (!isUUID(eventUuid)) throw failure('INVALID_ID');
    return guarded(async db => view(await db.commands.where('eventUuid').equals(eventUuid.toLowerCase()).first()));
  }
  async function list(options = {}) {
    if (!onlyKeys(options, ['afterSeq', 'limit'])) throw failure('INVALID_PAGE');
    const { afterSeq = 0, limit = 50 } = options;
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw failure('INVALID_PAGE');
    }
    return guarded(async db => (await db.commands.where('seq').above(afterSeq).limit(limit).toArray()).map(view));
  }
  async function status() {
    return guarded(db => db.transaction('r', db.commands, async () => {
      const counts = {};
      for (const state of ['pending', 'in_flight', 'blocked', 'acknowledged', 'dismissed']) {
        counts[state] = await checked(() => db.commands.where('status').equals(state).count());
      }
      return { ...counts, head: view(await checked(() => head(db.commands))) };
    }));
  }
  // Called only in a read/write transaction, before claiming or retrying a head.
  async function localBlockReason(table, row) {
    const version = storedProtocol(row);
    if (!supportedProtocol(version)) return 'UNSUPPORTED_PROTOCOL';
    if (version !== 2) return null;
    const command = JSON.parse(row.body);
    if (command.predecessorUuid === null) return null;
    const predecessor = await checked(() => table.where('eventUuid').equals(command.predecessorUuid).first());
    if (predecessor?.status !== 'dismissed') return null;
    return row.attempts === 0 ? 'PREDECESSOR_DISMISSED' : 'DEPENDENCY_UNCERTAIN';
  }
  const blockedPatch = reason => ({ status: 'blocked', lastError: reason, serverCode: null,
    receipt: null, owner: null, leaseUntil: 0 });

  async function retryBlocked(eventUuid) {
    if (!isUUID(eventUuid)) throw failure('INVALID_ID');
    return guarded(db => db.transaction('rw', db.commands, async () => {
      const row = await checked(() => head(db.commands));
      if (row?.status !== 'blocked' || !sameUUID(row.eventUuid, eventUuid)) throw failure('NOT_BLOCKED_HEAD');
      const reason = await localBlockReason(db.commands, row);
      const patch = reason ? blockedPatch(reason) : { status: 'pending', lastError: null, serverCode: null };
      await checked(() => db.commands.update(row.seq, patch));
      return view({ ...row, ...patch });
    }));
  }

  async function dismissBlocked(eventUuid) {
    if (!isUUID(eventUuid)) throw failure('INVALID_ID');
    return guarded(db => db.transaction('rw', db.commands, async () => {
      const existing = await checked(() => db.commands.where('eventUuid').equals(eventUuid.toLowerCase()).first());
      if (existing?.status === 'dismissed') return view(existing);
      const row = await checked(() => head(db.commands));
      if (row?.status !== 'blocked' || !sameUUID(row.eventUuid, eventUuid)) throw failure('NOT_BLOCKED_HEAD');
      if (!supportedProtocol(storedProtocol(row)) || (!dismissible.has(row.lastError)
        && !(storedProtocol(row) === 2 && row.lastError === 'PREDECESSOR_DISMISSED' && row.attempts === 0))) {
        throw failure('NOT_DISMISSIBLE');
      }
      const patch = { status: 'dismissed', dismissedAt: Date.now() };
      await checked(() => db.commands.update(row.seq, patch));
      return view({ ...row, ...patch });
    }));
  }

  async function release(claim) {
    if (!claim || closed) return; // close owns cleanup once closed is set.
    await db.transaction('rw', db.commands, async () => {
      const row = await db.commands.get(claim.seq);
      if (owns(row, claim)) await db.commands.update(row.seq,
        { status: 'pending', receipt: null, owner: null, leaseUntil: 0, fence: row.fence + 1 });
    });
  }

  // Bounds this queue's wait even when an adapter ignores cancellation. Never abort
  // a shared auth client: late auth settles only its discarded race branch.
  async function bounded(work, timeoutMs) {
    assertOpen();
    const current = new AbortController();
    controllers.add(current);
    const signal = current.signal;
    let timer, onAbort;
    try {
      return await Promise.race([
        new Promise((_, reject) => {
          onAbort = () => reject(failure('REQUEST_ABORTED'));
          signal.addEventListener('abort', onAbort, { once: true });
          timer = setTimeout(() => current.abort(), timeoutMs);
        }),
        Promise.resolve().then(() => { assertOpen(); return work(signal); }),
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      controllers.delete(current);
    }
  }

  async function storagePersistence(method) {
    assertPrincipal();
    try {
      const storage = globalThis.navigator?.storage;
      if (typeof storage?.[method] !== 'function') return 'unsupported';
      const granted = await checked(() => bounded(() => {
        assertPrincipal();
        return storage[method]();
      }, requestTimeoutMs));
      return granted === true ? 'persistent' : granted === false ? 'best-effort' : 'unknown';
    } catch {
      assertPrincipal();
      return 'unknown';
    }
  }
  const requestPersistence = () => storagePersistence('persist');
  const persistenceStatus = () => storagePersistence('persisted');

  async function request(body, version, timeoutMs) {
    let rejection;
    try {
      return await bounded(async signal => {
        const response = await fetcher(version === 2 ? '/api/life/completion/v2' : '/api/life/completion', {
          method: 'POST', credentials: 'same-origin', redirect: 'error',
          headers: { 'Content-Type': 'application/json' }, body, signal,
        });
        if (!response?.ok || response.status < 200 || response.status >= 300) {
          const status = response?.status;
          rejection = { state: status === 401 ? 'paused'
            : status >= 500 || status === 408 || status === 429 ? 'retryable' : 'blocked',
            reason: Number.isInteger(status) ? `HTTP_${status}` : 'INVALID_RESPONSE', serverCode: null };
          // Retain the known HTTP outcome even if parsing fails or the deadline wins.
          try {
            const data = await response.json();
            return { ...rejection, serverCode: serverCode(data?.error?.code) };
          } catch { return rejection; }
        }
        try { return { state: 'acknowledged', receipt: await response.json(), serverCode: null }; }
        catch (error) {
          const network = error instanceof TypeError || ['TypeError', 'AbortError'].includes(error?.name);
          return { state: network ? 'retryable' : 'blocked',
            reason: network ? 'NETWORK_ERROR' : 'INVALID_RECEIPT', serverCode: null };
        }
      }, timeoutMs);
    } catch { return rejection ?? { state: 'retryable', reason: 'NETWORK_ERROR', serverCode: null }; }
  }

  async function replayNext() {
    if (closed) return { state: 'closed' };
    if (running) return { state: 'busy' };
    running = true;
    try {
      const result = await replayClaim();
      assertPrincipal(); // synchronous delivery barrier after storage/cleanup
      return result;
    } catch (error) {
      if (closed || error?.code === 'CLOSED') return { state: 'closed' };
      if (['AUTH_REQUIRED', 'AUTH_UNAVAILABLE', 'PRINCIPAL_MISMATCH', 'OFFLINE'].includes(error?.code)) {
        return { state: 'paused', reason: error.code };
      }
      throw error;
    } finally { running = false; }
  }

  async function replayClaim() {
    let claim;
    try {
      await assertVerifiedPrincipal();
      const db = await database();
      const selected = await db.transaction('rw', db.commands, async () => {
        const row = await checked(() => head(db.commands));
        if (!row) return { state: 'idle' };
        const remaining = row.leaseUntil - Date.now();
        if (row.status === 'in_flight' && remaining > 0 && remaining <= leaseMs) return { state: 'busy' };
        const reason = await localBlockReason(db.commands, row);
        if (reason) {
          // Reclaim only an available head; fence any expired owner's late response.
          await checked(() => db.commands.update(row.seq, { ...blockedPatch(reason), fence: row.fence + 1 }));
          return { state: 'blocked', reason, serverCode: null, command: JSON.parse(row.body) };
        }
        if (row.status === 'blocked') return { state: 'blocked', reason: row.lastError,
          serverCode: serverCode(row.serverCode), command: JSON.parse(row.body) };
        const next = { ...row, status: 'in_flight', owner, fence: row.fence + 1,
          receipt: null, lastError: null, serverCode: null, leaseUntil: Date.now() + leaseMs, attempts: row.attempts + 1 };
        await checked(() => db.commands.put(next));
        return { claim: next };
      });
      claim = selected.claim;
      if (!claim) return selected;
      await assertVerifiedPrincipal(); // after claiming, immediately before the request
      // Auth can consume most of the lease. Leave at least 1ms before its deadline.
      const timeoutMs = Math.min(requestTimeoutMs, claim.leaseUntil - Date.now() - 1);
      if (timeoutMs < 1) return { state: 'superseded' };
      let result = await request(claim.body, storedProtocol(claim), timeoutMs);
      await assertVerifiedPrincipal(); // suppress any response belonging to the prior login
      const command = JSON.parse(claim.body);
      if (result.state === 'acknowledged' && !validProtocolReceipt(result.receipt, command, storedProtocol(claim))) {
        result = { state: 'blocked', reason: 'INVALID_RECEIPT', serverCode: null };
      }
      // Expiry permits a peer to reclaim; only owner+fence loss revokes publishing.
      // Both checks and writes are transactional, so a late unreclaimed claim can settle.
      // Persist the response under the owned claim, still unconfirmed and hidden
      // from readers. Post-commit auth must finish before the head can advance.
      const staged = await db.transaction('rw', db.commands, async () => {
        const current = await checked(() => db.commands.get(claim.seq));
        if (!owns(current, claim)) return false;
        await checked(() => db.commands.update(claim.seq, { lastError: result.reason ?? null, serverCode: result.serverCode,
          receipt: result.state === 'acknowledged' ? JSON.stringify(result.receipt) : null }));
        return true;
      });
      await assertVerifiedPrincipal(); // includes the committed response, not just fetch
      if (!staged) return { state: 'superseded' };
      const applied = await checked(() => db.transaction('rw', db.commands, async () => {
        const current = await checked(() => db.commands.get(claim.seq));
        if (!owns(current, claim)) return false;
        await checked(() => db.commands.update(claim.seq, {
          status: ['retryable', 'paused'].includes(result.state) ? 'pending' : result.state,
          owner: null, leaseUntil: 0,
        }));
        return true;
      }));
      return applied ? (result.state === 'paused' ? result : { ...result, command }) : { state: 'superseded' };
    } finally {
      await release(claim); // failures propagate; an expired lease still permits recovery
    }
  }

  function close() {
    if (closing) return closing;
    closed = true; // synchronous delivery barrier, even if the caller doesn't await
    for (const controller of controllers) controller.abort();
    closing = (async () => {
      if (!db) return;
      if (!db.isOpen()) { db.close(); return; }
      try {
        await db.transaction('rw', db.commands, async () => {
          await db.commands.filter(row => row.status === 'in_flight' && row.owner === owner).modify(row => {
            row.status = 'pending'; row.receipt = null; row.owner = null; row.leaseUntil = 0; row.fence += 1;
          });
        });
      } finally { db.close(); }
    })();
    return closing;
  }

  return Object.freeze({ principalId, enqueue, read, list, status, replayNext, retryBlocked, dismissBlocked,
    requestPersistence, persistenceStatus, close });
}
