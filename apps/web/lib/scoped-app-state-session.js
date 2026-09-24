import { isAppStateUpgradeRequired } from './app-state-upgrade.js';
import { loadSyncedList, saveSyncedList } from './app-state-sync.js';

const ALLOWED_KEYS = new Set(['project-priority-v2', 'milestones']);
const PRINCIPAL_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CACHE_PREFIX = 'pa:app-state:v1';
const staleLoad = () => ({ list: [], source: 'local', cloudRead: false, stale: true });

/**
 * Opt-in capability: principal MUST already be verified by the caller's auth
 * lifecycle. This factory neither authenticates nor infers an owner. Legacy
 * callers remain unfenced; GUI/auth lifecycle wiring is a separate gate.
 *
 * save's boolean reports the cloud outcome, never local persistence assurance.
 * Storage is best effort. Revocation cannot undo a server-accepted write, and
 * principal binding provides no CAS or cross-tab/concurrent-write ordering.
 */
export function createScopedAppStateSession({ principal, storage, fetchImpl } = {}) {
  if (typeof principal !== 'string' || principal.length !== 36 || !PRINCIPAL_SHAPE.test(principal)) {
    throw new Error('invalid_principal');
  }
  let active = true;
  const reads = new Map();
  const fences = new Set(), candidates = new Map(), edits = new Map(), listeners = new Map();

  function checkKey(key) {
    if (!ALLOWED_KEYS.has(key)) throw new Error('invalid_key');
  }

  // Resolve lazily: accessing localStorage itself can throw in privacy mode.
  // Never examine business caches at construction, enumerate, or import legacy.
  function backingStorage() {
    try { return storage === undefined ? globalThis.localStorage : storage; }
    catch { return null; }
  }

  function operation(key, read) {
    const edit = edits.get(key);
    const localKey = `${CACHE_PREFIX}:${principal}:${key}`;
    const live = () => active && reads.get(key) === read;
    const allowedStorageKey = k => k === localKey || k === `${localKey}:cloudmerged`;
    const guardedStorage = {
      getItem(k) {
        if (!live() || !allowedStorageKey(k)) return null;
        const target = backingStorage();
        return live() ? target?.getItem(k) ?? null : null;
      },
      setItem(k, value) {
        if (!live() || !allowedStorageKey(k) || fences.has(key)) return;
        const target = backingStorage();
        if (live()) target?.setItem(k, value);
      },
    };
    const transport = async (url, opts) => {
      const usable = () => live() && !opts.signal?.aborted;
      const check = () => { if (!usable()) throw new Error('stale_session'); };
      check();
      if (opts.method === 'PUT' && fences.has(key)) return { ok: false, status: 409 };
      const f = fetchImpl === undefined ? globalThis.fetch : fetchImpl;
      // No token option or arbitrary request options are exposed by the factory.
      const headers = new Headers(opts.headers);
      headers.delete('Authorization');
      headers.set('X-PA-Expected-Principal', principal);
      check();
      const res = await f(url, { ...opts, credentials: 'same-origin', headers });
      check();
      if (opts.method === 'PUT' && res?.ok === false && res.status === 409
        && res.headers?.get('X-PA-Principal') === principal) {
        const body = await res.json();
        check();
        return { ok: false, status: 409, upgradeRequired: isAppStateUpgradeRequired(409, body) };
      }
      // Old servers and malformed successes fail closed, including PUT, whose
      // body the underlying helper intentionally does not consume.
      if (!res || res.ok !== true || res.status !== 200) return { ok: false, status: res?.status };
      if (res.headers?.get('X-PA-Principal') !== principal) throw new Error('principal_unverified');
      check();
      return {
        ok: true,
        status: 200,
        async json() {
          check();
          const body = await res.json();
          check();
          return body;
        },
      };
    };
    return { localKey, live, storage: guardedStorage, fetchImpl: transport,
      onPutResult(status, candidate) {
        if (!live() || status !== 'upgrade_required' || fences.has(key)) return;
        fences.add(key);
        if (edits.get(key) === edit) candidates.set(key, candidate);
        for (const listener of listeners.get(key) ?? []) {
          if (!live()) break;
          try { listener(); } catch { /* observers cannot alter persistence */ }
        }
      },
    };
  }

  return {
    getStatus(key) { checkKey(key); return active && fences.has(key) ? 'upgrade_required' : null; },
    subscribe(key, listener) {
      checkKey(key);
      if (!active) return () => {};
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(listener);
      return () => listeners.get(key)?.delete(listener);
    },
    async load(cloudKey) {
      if (!active) return staleLoad();
      checkKey(cloudKey);
      // A new read immediately removes permission and supersedes older work for
      // this key. A cache/merged flag is never proof that this session read cloud.
      const read = { cloudRead: false };
      reads.set(cloudKey, read);
      const op = operation(cloudKey, read);
      const result = await loadSyncedList(cloudKey, op.localKey, op);
      if (!op.live()) return staleLoad();
      read.cloudRead = result.cloudRead === true;
      // A fresh read cannot replace an unconfirmed candidate (including a union
      // that never reached best-effort cache). It also cannot remove the fence.
      if (fences.has(cloudKey) && candidates.has(cloudKey)) {
        return { ...result, list: candidates.get(cloudKey), source: 'local', stale: false };
      }
      candidates.set(cloudKey, result.list);
      return { ...result, stale: false };
    },
    async save(cloudKey, list) {
      if (!active) return false;
      checkKey(cloudKey);
      candidates.set(cloudKey, list);
      edits.set(cloudKey, (edits.get(cloudKey) ?? 0) + 1);
      const read = reads.get(cloudKey);
      const op = operation(cloudKey, read);
      const saved = await saveSyncedList(cloudKey, op.localKey, list, {
        ...op, cloudRead: read?.cloudRead === true,
      });
      return op.live() && saved;
    },
    invalidate() {
      active = false;
      reads.clear();
      fences.clear(); candidates.clear(); edits.clear(); listeners.clear();
    },
  };
}
