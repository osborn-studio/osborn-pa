// One controller per verified capability/key. All business I/O uses the audited core.
const copy = value => structuredClone(value);
const unresolved = row => !['resolved', 'acknowledged'].includes(row.status);
const identityError = code => ['AUTH_REQUIRED', 'AUTH_UNAVAILABLE', 'PRINCIPAL_MISMATCH', 'CLOSED'].includes(code);
export const APP_STATE_REFRESH_HINT = 'refresh';

export function createDurableAppStateController({ outbox, key, isCurrent,
  schedule = true, channelFactory = typeof window !== 'undefined' && typeof BroadcastChannel === 'function'
    ? () => new BroadcastChannel('pa-app-state-refresh') : null,
  eventTarget = globalThis.window, initialRecovery = null,
} = {}) {
  let state = { value: [], cloud: null, generation: 0, operations: [], ready: false,
    status: 'loading', busy: false, recovery: initialRecovery ? copy(initialRecovery) : null, preview: null, decisionInput: null,
    resolutionError: null, history: [], updateVersion: 0, lastCommittedOperationId: null };
  let disposed = false, started = false, startPromise, timer, replaying = false, attempts = 0, leaseWaits = 0;
  let channel, localBusy = false, readSerial = 0, freshCloud = null, hasRead = false;
  let preparing = false, deciding = false;
  const listeners = new Set();
  const live = () => !disposed && isCurrent();
  const publish = patch => {
    if (!live()) return;
    state = { ...state, ...patch };
    listeners.forEach(listener => listener());
  };
  const statusFor = rows => {
    const pending = rows.filter(unresolved);
    if (pending.some(r => r.status === 'conflict')) return 'conflict';
    if (pending.some(r => r.status === 'blocked')) return 'blocked';
    if (pending.some(r => r.attempts > 0 || r.status === 'in_flight')) return 'reconciling';
    if (pending.length) return 'pending';
    if (rows.some(r => r.status === 'acknowledged')) return freshCloud ? 'acknowledged' : 'acknowledged-read-failed';
    return freshCloud ? 'current' : 'read-failed';
  };
  async function readLocal({ notice = false } = {}) {
    const serial = ++readSerial;
    const snap = await outbox.snapshot(key);
    if (!live() || serial !== readSerial || snap.generation < state.generation) return;
    if (JSON.stringify(snap.cloud) !== JSON.stringify(freshCloud)) freshCloud = null;
    const committed = state.recovery && snap.operations.find(row => row.operationId === state.recovery.operationId);
    if (committed) publish({ recovery: null, lastCommittedOperationId: committed.operationId });
    const pending = snap.operations.filter(unresolved);
    // Never project a historical receipt as current cloud. Retained unresolved
    // candidates take precedence even after a newer/failing GET.
    const local = pending.at(-1);
    const value = local?.value ?? snap.cloud?.value ?? [];
    publish({ ...snap, value, localReadFailed: false, cloudFresh: !!freshCloud, localProjection: !!local, ready: hasRead, status: localBusy ? 'saving-local' : state.recovery ? 'storage-failed' : statusFor(snap.operations),
      updateVersion: state.updateVersion + (notice && snap.generation !== state.generation ? 1 : 0) });
  }
  const errorStatus = error => identityError(error?.code) ? 'identity-unavailable'
    : error?.code === 'STORAGE_FAILED' ? 'storage-failed' : 'read-failed';
  async function refresh() {
    if (!live()) return false;
    try {
      const result = await outbox.refresh(key);
      if (!live()) return false;
      freshCloud = result.cloudFresh ? result.cloud : null;
      if (result.cloudFresh) hasRead = true;
      await readLocal({ notice: true });
      return result.cloudFresh;
    } catch (error) {
      if (!live()) return false;
      freshCloud = null;
      try { await readLocal(); } catch { /* retain displayed projection */ }
      if (identityError(error?.code) || error?.code === 'STORAGE_FAILED' || !state.operations.some(unresolved)) {
        publish({ status: state.operations.some(r => r.status === 'acknowledged') && !identityError(error?.code)
          ? 'acknowledged-read-failed' : errorStatus(error) });
      }
      return false;
    }
  }
  function hint() { try { channel?.postMessage(APP_STATE_REFRESH_HINT); } catch { /* advisory only */ } }
  function arm(delay = 0) {
    if (!schedule || !live() || timer || replaying || preparing || deciding || state.decisionInput || state.recovery) return;
    const head = state.operations.find(unresolved);
    if (!head || ['conflict', 'blocked'].includes(head.status)) return;
    if (attempts >= 5 || leaseWaits >= 5) { publish({ retryExhausted: true }); return; }
    timer = setTimeout(() => { timer = null; void replay(); }, delay);
  }
  async function replay() {
    if (!live() || replaying || deciding || preparing || state.decisionInput) return;
    publish({ retryExhausted: false });
    replaying = true;
    let again = false, delay = 0;
    try {
      const result = await outbox.replayNext(key);
      if (!live()) return;
      if (result.state !== 'busy') leaseWaits = 0;
      if (result.state === 'acknowledged') {
        freshCloud = result.cloudFresh ? result.cloud : null;
        if (result.cloudFresh) hasRead = true;
      }
      await readLocal();
      if (!live()) return;
      if (result.state === 'paused' || result.state === 'closed') publish({ status: 'identity-unavailable' });
      else if (result.state === 'busy') {
        // The audited snapshot intentionally omits lease ownership/expiry.
        // Wait through its default 30s lease; never spend network retries on
        // another writer's lease or clear it. Five separate waits bound live
        // contention; a manual/online recheck starts a fresh bounded run.
        leaseWaits += 1; delay = 30_250; again = true;
      } else if (result.state === 'retryable') {
        attempts += 1; delay = Math.min(30_000, 1000 * 2 ** (attempts - 1)); again = true;
      } else if (result.state === 'acknowledged' || result.state === 'superseded') {
        attempts = 0; again = true; delay = 100;
      }
      // Only local mutations emit hints. Receiving a hint never emits another.
      if (result.operation) hint();
    } catch (error) { if (live()) publish({ status: errorStatus(error) }); }
    finally { replaying = false; if (again) arm(delay); }
  }
  async function commit(input) {
    if (!live() || localBusy) return false;
    localBusy = true; publish({ busy: true, status: 'saving-local', recovery: input });
    try {
      const operation = await outbox.enqueue(input);
      if (!live()) return false;
      // The returned operation proves COMMIT even if the subsequent snapshot
      // fails. Fence older reads and preserve that evidence for projection and
      // scheduling; never report the previous cloud status for this new intent.
      readSerial += 1;
      const operations = [...state.operations.filter(row => row.operationId !== operation.operationId), operation]
        .sort((a, b) => a.sequence - b.sequence);
      publish({ recovery: null, lastCommittedOperationId: input.operationId, value: input.value, localProjection: true, operations });
      try { await readLocal(); }
      catch { publish({ ready: false, localReadFailed: true }); }
      hint(); attempts = 0; leaseWaits = 0; arm();
      return true;
    } catch (error) {
      if (live()) publish({ status: errorStatus(error), recovery: input });
      return false;
    } finally { localBusy = false; publish({ busy: false, ...(!state.recovery ? { status: statusFor(state.operations) } : {}) }); }
  }
  function submit(value, observed) {
    if (!live() || localBusy || state.recovery || !observed?.ready || deciding || state.decisionInput) return Promise.resolve(false);
    // Snapshot once, BEFORE any await. Never read a newer generation to rebase.
    const input = { key, operationId: crypto.randomUUID(), value: copy(value),
      observedGeneration: observed.generation, expectedRevision: observed.cloud?.state_revision ?? null };
    return commit(input);
  }
  async function prepareResolution() {
    if (!live() || preparing || deciding || (state.decisionInput && state.resolutionError !== 'RESOLUTION_STALE')) return;
    preparing = true; clearTimeout(timer); timer = null;
    publish({ resolutionBusy: true });
    try {
      const preview = await outbox.prepareResolution(key);
      if (!live()) return;
      freshCloud = preview.cloud; hasRead = true;
      publish({ preview, decisionInput: null, resolutionError: null });
      await readLocal();
    } catch (error) { publish({ resolutionError: error?.code === 'RESOLUTION_UNCERTAIN' ? 'RESOLUTION_UNCERTAIN' : error?.code === 'RESOLUTION_STALE' ? 'RESOLUTION_STALE' : 'PREVIEW_FAILED' }); }
    finally { preparing = false; publish({ resolutionBusy: false }); }
  }
  async function resolve(choice, selectedId) {
    if (!live() || deciding || preparing) return false;
    let input = state.decisionInput;
    if (!input) {
      const preview = state.preview;
      if (!preview || state.resolutionError) return false;
      input = { key, previewId: preview.previewId, resolutionId: crypto.randomUUID(), choice };
      if (choice === 'local') {
        const selected = preview.operations.find(row => row.operationId === selectedId);
        if (!selected) return false;
        input.replacementOperationId = crypto.randomUUID(); input.value = copy(selected.value);
      }
      publish({ decisionInput: input, decisionCandidateId: choice === 'local' ? selectedId : null });
    }
    deciding = true; publish({ resolutionBusy: true });
    try {
      await outbox.resolveConflict(input);
      if (!live()) return false;
      publish({ decisionInput: null, decisionCandidateId: null, preview: null, resolutionError: null });
      await readLocal(); await history(); hint(); attempts = 0; arm();
      return true;
    } catch (error) {
      publish({ resolutionError: ['RESOLUTION_STALE', 'RESOLUTION_UNCERTAIN'].includes(error?.code) ? error.code : 'DECISION_UNCERTAIN' });
      return false;
    } finally { deciding = false; publish({ resolutionBusy: false }); arm(); }
  }
  async function history() {
    if (!live()) return;
    try {
      const snap = await outbox.snapshot(key);
      const ids = [...new Set(snap.operations.map(row => row.resolution?.resolutionId).filter(Boolean))];
      const rows = await Promise.all(ids.map(id => outbox.readResolution(key, id)));
      publish({ historyError: false, history: rows.filter(Boolean).map(row => ({ ...row,
        replacement: snap.operations.find(op => op.operationId === row.replacementOperationId) ?? null })) });
    } catch { publish({ historyError: true }); }
  }
  const online = () => { if (live()) { attempts = 0; leaseWaits = 0; publish({ retryExhausted: false }); arm(); } };
  return {
    isCurrent: live,
    getSnapshot: () => state,
    exportRecovery: () => live() && state.recovery ? copy(state.recovery) : null,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    start() {
      if (started || !live()) return startPromise;
      started = true;
      try {
        channel = channelFactory?.();
        if (channel) channel.onmessage = event => {
          if (event.data !== APP_STATE_REFRESH_HINT || !live()) return;
          void readLocal({ notice: true }).then(() => arm()).catch(() => publish({ status: 'storage-failed' }));
        };
      } catch { /* notifications are optional */ }
      eventTarget?.addEventListener('online', online);
      startPromise = (async () => {
        try { await readLocal(); } catch { publish({ status: 'storage-failed' }); }
        await refresh(); arm();
      })();
      return startPromise;
    },
    submit, retryLocal: () => state.recovery ? commit(state.recovery) : Promise.resolve(false),
    refresh, replay, prepareResolution, resolve, history,
    retry() { attempts = 0; leaseWaits = 0; publish({ retryExhausted: false }); void refresh().then(() => arm()); },
    dispose() {
      disposed = true; clearTimeout(timer); timer = null; listeners.clear();
      state = { ...state, recovery: null, preview: null, decisionInput: null };
      eventTarget?.removeEventListener('online', online);
      if (channel) { channel.onmessage = null; channel.close(); }
    },
  };
}
