import { getBrowserSupabase } from './supabase/client.js';
import { createAppStateOutbox } from './local/app-state-outbox.js';
import { createDurableAppStateController } from './durable-app-state-controller.js';
import { createScopedAppStateSession } from './scoped-app-state-session.js';

import { createAppStateDraftMemory } from './app-state-draft-memory.js';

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
  durable = false, createOutbox = createAppStateOutbox,
  page = globalThis.window, document = globalThis.document, onRevoke = () => {},
} = {}) {
  let snapshot = { status: 'verifying', capability: null, storageFailed: false };
  let generation = 0, disposed = false, started = false;
  let subscription, deadline, scheduled;
  let suspendedData = null;
  let subscriptionEpoch = 0, suspended = false, pageBound = false;
  const listeners = new Set();
  const publish = next => { snapshot = next; listeners.forEach(listener => listener()); };
  const cancel = () => {
    generation += 1;
    clearTimeout(deadline); clearTimeout(scheduled);
  };
  const revoke = (preserveDrafts = false) => {
    if (!preserveDrafts) suspendedData = null;
    // isCurrent becomes false BEFORE invalidate or any React notification.
    const old = snapshot.capability;
    snapshot = { ...snapshot, capability: null, storageFailed: false };
    old?.invalidate();
    if (durable && old) onRevoke();
  };
  const fail = () => {
    cancel(); revoke(); publish({ ...snapshot, status: 'error' });
  };
  const stopSubscription = () => {
    subscriptionEpoch += 1;
    const old = subscription; subscription = null;
    try { old?.unsubscribe(); } catch { /* revocation does not depend on SDK cleanup */ }
  };
  const makeCapability = (principal, auth) => {
    const capability = {
      principal, epoch: ++nextEpoch, durable,
      isCurrent: () => !disposed && snapshot.capability === capability,
    };
    if (durable) {
      const controllers = new Map();
      let recovered = suspendedData?.principal === principal ? suspendedData : null;
      const recoveredControllers = new Map(recovered?.controllers || []);
      suspendedData = null;
      capability.drafts = createAppStateDraftMemory(capability.isCurrent, recovered?.drafts);
      recovered = null;
      capability.suspendData = () => ({ principal, drafts: capability.drafts.exportData(),
        controllers: [...new Map([...recoveredControllers, ...[...controllers].map(([key, controller]) => [key, controller.exportRecovery()])])],
      });
      capability.outbox = createOutbox({ principalId: principal,
        getActivePrincipal: () => capability.isCurrent() ? principal : null,
        getAuthenticatedUser: async () => {
          if (!capability.isCurrent()) throw new Error('AUTH_REQUIRED');
          let result;
          try { result = await auth.getUser(); }
          catch { throw new Error('AUTH_UNAVAILABLE'); }
          // An old verification must never revoke a newer capability. Errors
          // (including network failures with user:null) are not identity proof.
          if (!capability.isCurrent()) throw new Error('AUTH_REQUIRED');
          if (result?.error || !result?.data || !Object.hasOwn(result.data, 'user')) throw new Error('AUTH_UNAVAILABLE');
          const user = result.data.user;
          if (principalOf(user) !== principal) {
            cancel(); revoke();
            publish({ ...snapshot, status: user === null ? 'signed-out' : 'error' });
            throw new Error('AUTH_REQUIRED');
          }
          return user;
        },
      });
      capability.getController = key => {
        if (!capability.isCurrent()) return null;
        if (!controllers.has(key)) controllers.set(key, createDurableAppStateController({
          outbox: capability.outbox, key, isCurrent: capability.isCurrent,
          initialRecovery: recoveredControllers.get(key),
        }));
        return controllers.get(key);
      };
      capability.invalidate = () => {
        controllers.forEach(controller => controller.dispose());
        capability.drafts.dispose();
        recoveredControllers.clear();
        void capability.outbox.close().catch(() => {});
      };
      return capability;
    }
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
    capability.invalidate = () => capability.session.invalidate();
    return capability;
  };
  const verify = (auth, expected = null) => {
    cancel();
    const current = generation;
    const live = () => !disposed && !suspended && current === generation;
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
          revoke(true);
          const capability = makeCapability(principal, auth);
          publish({ status: 'verified', capability, storageFailed: false });
        } else publish({ ...snapshot, status: 'verified' });
      }).catch(() => { if (live()) fail(); });
    }, 0);
  };
  const suspend = () => {
    if (disposed) return;
    if (!suspended && snapshot.capability?.durable) suspendedData = snapshot.capability.suspendData();
    suspended = true; cancel(); revoke(true); publish({ ...snapshot, status: 'verifying' });
  };
  const resume = () => {
    if (disposed || document?.visibilityState === 'hidden') return;
    if (!suspended) return;
    suspended = false;
    try { verify(getAuth()); } catch { fail(); }
  };
  const visibility = () => document?.visibilityState === 'hidden' ? suspend() : resume();
  const start = () => {
    if (disposed || started) return;
    started = true;
    if (durable && !pageBound) {
      pageBound = true;
      page?.addEventListener('pagehide', suspend);
      page?.addEventListener('pageshow', resume);
      document?.addEventListener('visibilitychange', visibility);
      suspended = document?.visibilityState === 'hidden';
    }
    try {
      const auth = getAuth();
      if (typeof auth?.getUser !== 'function' || typeof auth?.onAuthStateChange !== 'function') { fail(); return; }
      let receivedEvent = false;
      const ownSubscription = ++subscriptionEpoch;
      const result = auth.onAuthStateChange((event, session) => {
        if (disposed || ownSubscription !== subscriptionEpoch) return;
        receivedEvent = true;
        const hinted = principalOf(session?.user);
        const preservingEvent = ['TOKEN_REFRESHED', 'INITIAL_SESSION', 'SIGNED_IN'].includes(event);
        if (suspended || suspendedData) {
          if (!preservingEvent || !hinted || suspendedData?.principal !== hinted) suspendedData = null;
          if (suspended) return;
        }
        cancel();
        if (event === 'SIGNED_OUT') {
          revoke(); publish({ ...snapshot, status: 'signed-out' }); return;
        }
        const expected = principalOf(session?.user);
        // SDK recovery/refocus can emit SIGNED_IN for an already verified user.
        const preserve = (event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION' || event === 'SIGNED_IN') &&
          expected && snapshot.capability?.principal === expected;
        if (!preserve) revoke(!!suspendedData);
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
      if (pageBound) {
        page?.removeEventListener('pagehide', suspend);
        page?.removeEventListener('pageshow', resume);
        document?.removeEventListener('visibilitychange', visibility);
      }
      disposed = true; cancel(); revoke(); stopSubscription(); listeners.clear();
    },
  };
}
