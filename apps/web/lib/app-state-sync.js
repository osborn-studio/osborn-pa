// lib/app-state-sync.js
// Cloud-backed list state with a retryable, one-time, per-browser consolidation
// of legacy localStorage data into Supabase (via /api/app-state).
//
// Background: 要事矩阵 (ProjectPriorityMatrix) items and milestones used to
// live ONLY in localStorage, which is per-origin — so humaner.me and
// osbornpa.com diverged. This moves them to Supabase (one source of truth
// for every domain + device).
//
// Browser requests use same-origin session cookies. Only explicit trusted
// callers may supply opts.token; no public-token environment default.
// Legacy cache keys/flags are not account-scoped. This transport does not
// establish cache ownership or make account switching safe.
//
// Safety contract:
//   - A usable cloud GET grants cloudRead permission. Components fence both
//     hydration and edit PUTs until this mount has read the remote list.
//   - localStorage stays as a best-effort write-through cache and offline
//     fallback. A failed consolidation PUT leaves the cache and flag untouched
//     by the loader; a subsequent component save may write the union cache.
//   - The first load per browser UNIONS that browser's local items into the
//     cloud (by id), so each domain's accumulated items are preserved
//     regardless of load order. With local items, only a successful PUT allows
//     setting the per-browser flag that prevents resurrecting deleted items.
//   - After consolidation, the cloud is the source of truth; writes go to
//     both cloud and localStorage.

function defaultFetch() {
  return typeof fetch !== "undefined" ? fetch : null;
}
function defaultStorage() {
  return typeof localStorage !== "undefined" ? localStorage : null;
}

const NETWORK_TIMEOUT_MS = 15_000;
const TIMED_OUT = Symbol("app-state network timeout");

// Race the complete read (including JSON) or PUT fetch, not just abort. Injected
// transports may ignore the signal. Keep storage/status effects outside this
// operation so a late result cannot acknowledge or cache a timed-out request.
async function withNetworkDeadline(operation) {
  let controller;
  try {
    if (typeof AbortController !== "undefined") controller = new AbortController();
  } catch {
    // Cancellation is best-effort; the settlement fence does not depend on it.
  }
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      resolve(TIMED_OUT);
      try { controller?.abort(); } catch { /* best-effort */ }
    }, NETWORK_TIMEOUT_MS);
  });
  try {
    // Promise.race observes late rejections too, even after its deadline wins.
    return await Promise.race([operation(controller?.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function lsGet(storage, key, fb) {
  if (!storage) return fb;
  try {
    const v = storage.getItem(key);
    return v ? JSON.parse(v) : fb;
  } catch {
    return fb;
  }
}
function lsSet(storage, key, value) {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota / private mode — ignore */
  }
}

/**
 * Union two arrays of `{ id }` objects. Items present in `primary` win on
 * shared ids; items only in `secondary` are appended. Items without an id
 * are kept from `primary` only (can't dedupe them safely).
 */
export function unionById(primary = [], secondary = []) {
  const byId = new Map();
  const noId = [];
  for (const it of Array.isArray(secondary) ? secondary : []) {
    if (it && it.id != null) byId.set(it.id, it);
  }
  for (const it of Array.isArray(primary) ? primary : []) {
    if (it && it.id != null) byId.set(it.id, it);
    else if (it) noId.push(it);
  }
  return [...byId.values(), ...noId];
}

async function cloudGet(cloudKey, { fetchImpl, token }) {
  const f = fetchImpl || defaultFetch();
  if (!f) return undefined; // unreachable → caller falls back to local
  try {
    const result = await withNetworkDeadline(async signal => {
      const res = await f(`/api/app-state?key=${encodeURIComponent(cloudKey)}`, {
        credentials: "same-origin",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal,
      });
      // A malformed success must never grant permission to replace unseen data.
      // Preserve status-less injected transports, but validate any supplied status.
      if (!res || typeof res !== "object" || Array.isArray(res) || res.ok !== true) return undefined;
      const status = res.status;
      if (status !== undefined && (!Number.isInteger(status) || status < 200 || status >= 300)) return undefined;
      const j = await res.json();
      if (!j || typeof j !== "object" || Array.isArray(j) || !Object.hasOwn(j, "value")) return undefined;
      // value === null means "key not set yet" (distinct from unreachable).
      const value = j.value;
      return value === null || Array.isArray(value) ? value : undefined;
    });
    return result === TIMED_OUT ? undefined : result;
  } catch {
    return undefined;
  }
}

// Only fixed failure categories and validated HTTP status reach the sink.
// Never pass request/response data or native errors to diagnostics.
function putFailed(category, status) {
  try {
    const diagnostic = { category };
    if (Number.isInteger(status) && status >= 100 && status <= 599) diagnostic.status = status;
    console.warn("[app-state-sync] PUT failed", diagnostic);
  } catch {
    // Diagnostics must not affect persistence, even if the sink throws.
  }
  return false;
}

async function cloudPut(cloudKey, value, { fetchImpl, token, onPutResult }) {
  const f = fetchImpl || defaultFetch();
  if (!f) return putFailed("unavailable");
  if (typeof f !== "function") return putFailed("invalid_transport");
  let res;
  try {
    res = await withNetworkDeadline(signal => f(`/api/app-state?key=${encodeURIComponent(cloudKey)}`, {
      method: "PUT",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ value }),
      signal,
    }));
  } catch {
    return putFailed("network_error");
  }
  if (res === TIMED_OUT) return putFailed("timeout");
  let status;
  try {
    if (!res || typeof res !== "object" || Array.isArray(res)) return putFailed("invalid_transport");
    const rawStatus = res.status;
    if (Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599) status = rawStatus;
    const ok = res.ok;
    if (typeof ok !== "boolean" || (rawStatus !== undefined && status === undefined)) {
      return putFailed("invalid_transport", status);
    }
    // Scoped transport consumes the bound error body INSIDE the deadline above.
    // Only a settled fixed rejection can notify; late bodies have no effects.
    if (!ok && status === 409 && res.upgradeRequired === true) {
      try { onPutResult?.('upgrade_required', value); } catch { /* observation only */ }
    }
    // Preserve the existing injected transport contract: { ok: true } works.
    // If a status is supplied, it must agree with the boolean success signal.
    if (ok && (status === undefined || (status >= 200 && status < 300))) return true;
    if (ok) return putFailed("invalid_transport", status);
    if (status === 401 || status === 403) return putFailed("auth_rejected", status);
    if (status >= 400 && status < 500) return putFailed("client_rejected", status);
    if (status >= 500) return putFailed("server_error", status);
    return putFailed("invalid_transport", status);
  } catch {
    return putFailed("invalid_transport", status);
  }
}

/**
 * Load a cloud-backed list, consolidating legacy localStorage once.
 *
 * cloudRead grants write permission after a usable GET, independently of
 * source (which remains local when a consolidation PUT fails).
 * @returns {Promise<{ list: any[], source: 'cloud'|'local', cloudRead: boolean }>}
 */
export async function loadSyncedList(cloudKey, localKey, opts = {}) {
  const storage = opts.storage || defaultStorage();
  const token = opts.token;
  const fetchImpl = opts.fetchImpl;

  const local = lsGet(storage, localKey, []);
  const localArr = Array.isArray(local) ? local : [];

  const cloud = await cloudGet(cloudKey, { fetchImpl, token });
  if (cloud === undefined) {
    // Offline / unauthorized / error → use local, don't clobber cloud.
    return { list: localArr, source: "local", cloudRead: false };
  }
  const cloudArr = cloud === null ? [] : cloud;

  const mergedFlagKey = `${localKey}:cloudmerged`;
  const alreadyMerged = lsGet(storage, mergedFlagKey, false) === true;

  let result;
  if (!alreadyMerged && localArr.length) {
    // One-time consolidation: cloud wins on shared ids, local-only added.
    result = unionById(cloudArr, localArr);
    const saved = await cloudPut(cloudKey, result, { fetchImpl, token, onPutResult: opts.onPutResult });
    if (!saved) {
      // Keep the full union visible, but leave storage untouched for next load.
      // Do not restore snapshots: another concurrent call may have saved since.
      return { list: result, source: "local", cloudRead: true };
    }
    lsSet(storage, mergedFlagKey, true);
  } else {
    result = cloudArr;
    if (!alreadyMerged) lsSet(storage, mergedFlagKey, true);
  }
  lsSet(storage, localKey, result); // best-effort cache refresh
  return { list: result, source: "cloud", cloudRead: true };
}

/**
 * Persist a list to both cloud and the localStorage cache.
 * Explicit opts.cloudRead === false limits this to best-effort cache only:
 * the caller has not read a usable cloud list. Omission preserves trusted callers.
 * @returns {Promise<boolean>} whether the cloud write succeeded
 */
export async function saveSyncedList(cloudKey, localKey, list, opts = {}) {
  const storage = opts.storage || defaultStorage();
  const token = opts.token;
  lsSet(storage, localKey, list);
  if (opts.cloudRead === false) return putFailed("read_unverified");
  return cloudPut(cloudKey, list, { fetchImpl: opts.fetchImpl, token, onPutResult: opts.onPutResult });
}
