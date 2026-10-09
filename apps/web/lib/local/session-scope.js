// apps/web/lib/local/session-scope.js
// Resolves the browser storage scope (lib/local/scope.js) from the Supabase
// session and keeps it in step with sign-in / sign-out (design §3.7, I10).
//
//   verified     auth.getUser() confirmed the session with the auth server.
//   provisional  the auth server was unreachable (offline PWA) and the SDK's
//                locally stored, unexpired session names the user. Caches may be
//                read under it; legacy migration requires a verified scope.
//   none         no session, or the server rejected it: nothing is read.
//
// Sign-out (any path: the account page, auth.signOut() elsewhere, another tab):
// the user's caches are cleared (localStorage/sessionStorage keys synchronously,
// IndexedDB cache tables asynchronously with a durable purge marker so an
// interrupted purge completes on the next load) and the scope is cleared, which
// stops outbox replay. Pending mutations stay in `osborn_pa_local_v1:<uid>`
// and become invisible to other accounts; replay resumes when that user
// signs in again. Auth events are hints, never proof of identity: no SDK call
// runs inside the auth callback.

import { getBrowserSupabase } from '../supabase/client.js';
import { clearScope, clearUserCaches, getScope, getScopeUserId, isScopeVerified, isUserId, setScope } from './scope.js';
import { clearUserCacheTables } from './db.js';
import { adoptLegacyDurableKeys } from './legacy-migration.js';

export const PURGE_MARKER_KEY = 'pa.local.purgePending'; // JSON array of user ids with an unfinished IDB cache purge

let authFactory = () => getBrowserSupabase().auth;
let resolving = null;
let boundAuth = null;
let subscription = null;
// Bumped on every auth change: a resolution started under an older generation
// may not publish its (possibly stale) answer or purge anything.
let generation = 0;
let signingOut = false;

function localStore() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

function readPurgeMarker() {
  try {
    const raw = localStore()?.getItem(PURGE_MARKER_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(isUserId) : [];
  } catch { return []; }
}

function writePurgeMarker(list) {
  try {
    const store = localStore();
    if (!store) return;
    if (list.length) store.setItem(PURGE_MARKER_KEY, JSON.stringify(list));
    else store.removeItem(PURGE_MARKER_KEY);
  } catch { /* best effort */ }
}

/** Clear `userId`'s caches everywhere. Resolves when the IDB cache tables are cleared. */
export async function purgeUserCaches(userId) {
  if (!isUserId(userId)) return false;
  const marked = readPurgeMarker();
  if (!marked.includes(userId)) writePurgeMarker([...marked, userId]);
  clearUserCaches(userId);
  const ok = await clearUserCacheTables(userId);
  if (ok) writePurgeMarker(readPurgeMarker().filter((id) => id !== userId));
  return ok;
}

async function completePendingPurges() {
  for (const userId of readPurgeMarker()) await purgeUserCaches(userId);
}

function isNetworkFailure(error) {
  if (!error) return false;
  if (error.name === 'AuthRetryableFetchError') return true;
  if (error.status === 0) return true;
  return /fetch|network|timeout|load failed/i.test(String(error.message || ''));
}

async function locallyStoredUser(auth) {
  try {
    const { data } = await auth.getSession();
    const session = data?.session;
    if (!session || !isUserId(session.user?.id)) return null;
    if (session.expires_at && session.expires_at * 1000 <= Date.now()) return null;
    return session.user.id;
  } catch { return null; }
}

function handleSignedOut() {
  const previous = getScopeUserId();
  generation += 1;
  resolving = null;
  clearScope();
  if (previous) void purgeUserCaches(previous).catch(() => {});
}

/**
 * A provisional (offline) scope is verified again as soon as there is a reason
 * to expect the auth server. Verification is scheduled outside the auth/event
 * callback and does not wait for a consumer to ask: reads and replays skip
 * ensureScope() while a user is known, and LocalScopeBoot only reacts to the
 * published `verified` flag.
 */
function revalidateProvisional() {
  if (!getScopeUserId() || isScopeVerified()) return;
  invalidateAndResolve();
}

/** Drop the memoized answer and resolve again outside the current (auth/event) callback. */
function invalidateAndResolve() {
  generation += 1;
  resolving = null;
  setTimeout(() => { if (!signingOut) void ensureScope(); }, 0);
}

let onlineTarget = null;
function bindAuth(auth) {
  if (!onlineTarget && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    onlineTarget = window;
    onlineTarget.addEventListener('online', revalidateProvisional);
  }
  if (boundAuth === auth || typeof auth?.onAuthStateChange !== 'function') return;
  try { subscription?.unsubscribe(); } catch { /* old listener */ }
  boundAuth = auth;
  try {
    ({ data: { subscription } } = auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') { handleSignedOut(); return; }
      if (event === 'INITIAL_SESSION') return;
      const next = session?.user?.id;
      const current = getScopeUserId();
      if (!isUserId(next)) return;
      if (current && next !== current) {
        // Account switch without an observed sign-out: treat exactly like a sign-out of the old user,
        // then establish the new user's scope without waiting for a consumer.
        handleSignedOut();
        invalidateAndResolve();
      } else if (!current) {
        // A new session appeared (possibly while the initial getUser was still pending, whose
        // answer is now stale): resolve it now so the scope becomes known without a remount.
        invalidateAndResolve();
      } else {
        revalidateProvisional(); // a fresh token for the same user: verify a provisional scope
      }
    }));
  } catch { boundAuth = null; }
}

async function resolve() {
  let auth;
  try { auth = authFactory(); } catch { return getScope(); } // auth not configured (tests): keep an explicitly set scope
  bindAuth(auth);
  const started = generation;
  const stale = () => generation !== started;
  await completePendingPurges();
  let userId = null;
  let verified = false;
  try {
    const { data, error } = await auth.getUser();
    if (!error && isUserId(data?.user?.id)) { userId = data.user.id; verified = true; }
    else if (error && isNetworkFailure(error)) userId = await locallyStoredUser(auth);
  } catch (error) {
    if (isNetworkFailure(error)) userId = await locallyStoredUser(auth);
  }
  // An auth event arrived while we waited: this answer may describe a session
  // that has since ended. Publish nothing; the next read resolves afresh.
  if (stale()) return getScope();
  const previous = getScopeUserId();
  if (!userId) {
    // The server no longer knows this session (or there is none): a sign-out we did not observe.
    clearScope();
    if (previous) await purgeUserCaches(previous);
    return getScope();
  }
  if (previous && previous !== userId) {
    await purgeUserCaches(previous);
    if (stale()) return getScope();
  }
  // Device-only (durable) legacy keys are adopted the moment the owner is
  // verified, synchronously and BEFORE the scope is published, so consumers
  // that read on the scope/verified change (health slots) never see an empty
  // namespace while the asynchronous outbox migration is still running.
  // A storage failure here must never cost the verified scope (reads and APIs still work).
  if (verified) {
    try { await adoptLegacyDurableKeys(userId); } catch { /* deferred to the next run */ }
    if (stale()) return getScope();
  }
  setScope({ userId, verified });
  return getScope();
}

/**
 * Resolve (once per session) the storage scope. Safe to call from every local
 * read/write: the result is memoized until an auth event changes the session.
 * Returns `{ userId, verified }`; `userId` is null when nothing may be read.
 */
export function ensureScope() {
  if (typeof window === 'undefined') return Promise.resolve(getScope());
  if (signingOut) return Promise.resolve(getScope()); // an explicit sign-out is ending this session: nothing to resolve
  if (resolving) return resolving;
  const started = generation;
  const run = resolve().catch(() => { if (generation === started) clearScope(); return getScope(); });
  resolving = run;
  run.then((scope) => { if (resolving === run && (!scope.userId || generation !== started)) resolving = null; });
  return run;
}

/**
 * Sign out the way the account page does: clear the current user's caches and
 * in-memory scope first (so replay stops and nothing of this user stays
 * readable), then end the Supabase session. Pending mutations are kept.
 */
/** True while an explicit sign-out (account page) is in progress: the page must not reload under it. */
export function isSigningOut() { return signingOut; }

export async function signOutAndClear({ auth } = {}) {
  const previous = getScopeUserId();
  signingOut = true;
  try {
    generation += 1;
    resolving = null;
    // Scope first, synchronously: from here no read, write, replay or late response (requester
    // check) touches this user's namespace, and ensureScope() does not re-resolve the still-live
    // session while the purge and the logout request are in flight.
    clearScope(); // LocalScopeBoot does not reload while signingOut
    if (previous) await purgeUserCaches(previous).catch(() => false);
    const a = auth || authFactory();
    await a.signOut(); // the caller navigates (to /login) once the session has ended
  } finally { signingOut = false; }
}

/** Test hook: inject an auth stub (`null` = no auth configured; omit to restore the browser client) and reset memoization. */
export function _configureSessionScopeForTests({ auth } = {}) {
  try { subscription?.unsubscribe(); } catch { /* ignore */ }
  subscription = null;
  boundAuth = null;
  try { onlineTarget?.removeEventListener('online', revalidateProvisional); } catch { /* ignore */ }
  onlineTarget = null;
  resolving = null;
  signingOut = false;
  generation += 1;
  authFactory = auth === undefined
    ? () => getBrowserSupabase().auth
    : () => { if (!auth) throw new Error('auth unavailable'); return auth; };
}
