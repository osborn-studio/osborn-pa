import { getBrowserSupabase } from './supabase/client.js';
import { createScopedAppStateSession } from './scoped-app-state-session.js';

const PRINCIPAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const principalOf = user => typeof user?.id === 'string' && PRINCIPAL.test(user.id) ? user.id : null;
let nextEpoch = 0;

/** Auth events are hints for revocation, never proof of identity. No SDK work
 * runs in the synchronous auth callback (including its microtask chain).
 * Native errors / user data must never enter status or diagnostic messages.
 */
export function createAppStateAccountLifecycle({
  getAuth = () => getBrowserSupabase().auth,
  createSession = createScopedAppStateSession,
} = {}) {
  let snapshot = { status: 'verifying', capability: null, storageFailed: false };
  let generation = 0, disposed = false, started = false;
  let subscription, deadline, scheduled;
  let subscriptionEpoch = 0;
  const listeners = new Set();
  const publish = next => { snapshot = next; listeners.forEach(listener => listener()); };
  const cancel = () => {
    generation += 1;
    clearTimeout(deadline); clearTimeout(scheduled);
  };
  const revoke = () => {
    // isCurrent becomes false BEFORE invalidate or any React notification.
    const old = snapshot.capability;
    snapshot = { ...snapshot, capability: null, storageFailed: false };
    old?.session.invalidate();
  };
  const fail = () => {
    cancel(); revoke(); publish({ ...snapshot, status: 'error' });
  };
  const stopSubscription = () => {
    subscriptionEpoch += 1;
    const old = subscription; subscription = null;
    try { old?.unsubscribe(); } catch { /* revocation does not depend on SDK cleanup */ }
  };
  const makeCapability = principal => {
    const capability = {
      principal, epoch: ++nextEpoch,
      isCurrent: () => !disposed && snapshot.capability === capability,
    };
    const storageFailure = () => {
      if (capability.isCurrent() && !snapshot.storageFailed) publish({ ...snapshot, storageFailed: true });
    };
    // Only the scoped transport supplies keys. No probing/enumeration/import of
    // global caches, and no claim that a successful cloud save persisted locally.
    const storage = {
      getItem(key) {
        try { return globalThis.localStorage.getItem(key); }
        catch { storageFailure(); return null; }
      },
      setItem(key, value) {
        try { globalThis.localStorage.setItem(key, value); }
        catch { storageFailure(); }
      },
    };
    // Cancel waits as well as revoking permission: underlying fetch/JSON may
    // ignore AbortSignal forever. Observed race losers cannot reject unhandled,
    // refresh storage, or keep the transport helper's deadline timers alive.
    const revoked = Symbol('revoked');
    const pending = new Set();
    const waitFor = async operation => {
      if (!capability.isCurrent()) throw new Error('stale_session');
      let cancel;
      const cancellation = new Promise(resolve => { cancel = () => resolve(revoked); });
      pending.add(cancel);
      try {
        const result = await Promise.race([operation(), cancellation]);
        if (result === revoked || !capability.isCurrent()) throw new Error('stale_session');
        return result;
      } finally { pending.delete(cancel); }
    };
    const fetchImpl = async (url, options) => {
      const response = await waitFor(() => globalThis.fetch(url, options));
      if (!response) return response;
      return {
        ok: response.ok, status: response.status, headers: response.headers,
        json: () => waitFor(() => response.json()),
      };
    };
    const session = createSession({ principal, storage, fetchImpl });
    capability.session = {
      ...session,
      invalidate() {
        session.invalidate();
        pending.forEach(cancel => cancel());
        pending.clear();
      },
    };
    return capability;
  };
  const verify = (auth, expected = null) => {
    cancel();
    const current = generation;
    const live = () => !disposed && current === generation;
    if (!snapshot.capability) publish({ ...snapshot, status: 'verifying' });
    deadline = setTimeout(() => { if (live()) fail(); }, 15_000);
    scheduled = setTimeout(() => {
      if (!live()) return;
      // Attach rejection handling immediately, including synchronous SDK throws
      // and never-settling/late promises. There is no unobserved timeout loser.
      Promise.resolve().then(() => {
        if (live()) return auth.getUser();
      }).then(result => {
        if (!live()) return;
        clearTimeout(deadline);
        if (result?.error || !result?.data || !Object.hasOwn(result.data, 'user')) { fail(); return; }
        if (result.data.user === null) {
          cancel(); revoke(); publish({ ...snapshot, status: 'signed-out' }); return;
        }
        const principal = principalOf(result.data.user);
        if (!principal || (expected && expected !== principal)) { fail(); return; }
        if (snapshot.capability?.principal !== principal) {
          revoke();
          const capability = makeCapability(principal);
          publish({ status: 'verified', capability, storageFailed: false });
        } else publish({ ...snapshot, status: 'verified' });
      }).catch(() => { if (live()) fail(); });
    }, 0);
  };
  const start = () => {
    if (disposed || started) return;
    started = true;
    try {
      const auth = getAuth();
      if (typeof auth?.getUser !== 'function' || typeof auth?.onAuthStateChange !== 'function') { fail(); return; }
      let receivedEvent = false;
      const ownSubscription = ++subscriptionEpoch;
      const result = auth.onAuthStateChange((event, session) => {
        if (disposed || ownSubscription !== subscriptionEpoch) return;
        receivedEvent = true;
        cancel();
        if (event === 'SIGNED_OUT') {
          revoke(); publish({ ...snapshot, status: 'signed-out' }); return;
        }
        const expected = principalOf(session?.user);
        // SDK recovery/refocus can emit SIGNED_IN for an already verified user.
        const preserve = (event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION' || event === 'SIGNED_IN') &&
          expected && snapshot.capability?.principal === expected;
        if (!preserve) revoke();
        verify(auth, expected);
      });
      subscription = result?.data?.subscription;
      if (result?.error || typeof subscription?.unsubscribe !== 'function') {
        stopSubscription(); fail(); return;
      }
      // Some SDKs emit INITIAL_SESSION synchronously while subscribing.
      if (!receivedEvent) verify(auth);
    } catch { stopSubscription(); fail(); }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    start,
    retry() {
      if (disposed) return;
      cancel(); revoke(); stopSubscription(); started = false;
      publish({ ...snapshot, status: 'verifying' }); start();
    },
    dispose() {
      if (disposed) return;
      disposed = true; cancel(); revoke(); stopSubscription(); listeners.clear();
    },
  };
}
