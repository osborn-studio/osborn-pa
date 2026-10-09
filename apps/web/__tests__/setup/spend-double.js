// Test doubles for the spend admission gate (app/api/lib/llm/admission.js). Unit tests never
// reach a database: the default double admits every attempt without a tenant or a bound. Tests of
// the admission policy itself install `recordingSpendGate()` (strict about tenant and bound, records
// every reserve/settle/release) or the production gate over a fake db.
export function unlimitedSpendGate() {
  return {
    reserve: async () => ({ reservationId: null, remaining: null, db: null }),
    settle: async () => ({}),
    release: async () => ({}),
  };
}

/** Strict double: refuses like production, remembers what happened. `refuse` may throw per call. */
export function recordingSpendGate({ refuse = null } = {}) {
  const calls = [];
  let n = 0;
  return {
    calls,
    async reserve(args) {
      calls.push(['reserve', args]);
      if (refuse) await refuse(args);
      return { reservationId: `res-${++n}`, remaining: 1000, db: 'db' };
    },
    async settle(db, id, actual) { calls.push(['settle', id, actual]); return {}; },
    async release(db, id) { calls.push(['release', id]); return {}; },
  };
}
