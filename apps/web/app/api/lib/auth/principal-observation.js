// app/api/lib/auth/principal-observation.js
// Observation of owner fallbacks and legacy credential hits (second-user design §3.2, plan P0-b1 §3).
//
// resolve-user.js calls observePrincipal(request, provenance) whenever it answers from a shared
// environment credential (legacy_*) or from the owner fallback. After 7 days
// admin_principal_observation_summary() answers (a) which routes really reach owner_fallback in
// production — the callers P0-b2 must fix before the fallback is removed — and (b) which routes use
// each legacy credential — P0-c's consumer list.
//
// Rules: best effort and asynchronous (Next's after() when inside a request, otherwise fire and
// forget); the row holds only the route path, method, provenance and two booleans — never a user,
// token, query string or body; at most one row per (route, provenance) per minute per process;
// a failed write is one content-free log line; nothing here can ever throw into a response.
//
// 'next/server.js' with the explicit extension so plain-Node scripts that import resolve-user.js keep
// working (same as llm/usage.js).
import { after } from 'next/server.js';

export const OBSERVATION_THROTTLE_MS = 60_000;
export const OBSERVED_PROVENANCES = Object.freeze(['legacy_inbox', 'legacy_integration', 'legacy_cron', 'legacy_ima', 'owner_fallback']);
const METHOD = /^[A-Z]{3,10}$/;
const MAX_ROUTE = 256;

async function defaultSink(row) {
  const { getServiceSupabase } = await import('../knowledge/supabase.js');
  const { error } = await getServiceSupabase().rpc('principal_observe', {
    p_route: row.route, p_method: row.method, p_provenance: row.provenance, p_had_bearer: row.had_bearer, p_had_cookie: row.had_cookie,
  });
  if (error) throw new Error('PRINCIPAL_OBSERVE_FAILED');
}
function defaultSchedule(fn) { try { after(fn); } catch { void fn(); } }

let sink = defaultSink, schedule = defaultSchedule, now = Date.now;
const recent = new Map(); // `${route}\n${provenance}` → ms of the last scheduled write

export function __setPrincipalObservationForTests({ sink: s, schedule: sch, now: n } = {}) {
  sink = s || defaultSink; schedule = sch || defaultSchedule; now = n || Date.now; recent.clear();
}

/** The row that would be written, or null when the request or provenance cannot be observed. */
export function observationRow(request, provenance) {
  if (!OBSERVED_PROVENANCES.includes(provenance)) return null;
  let route;
  try { route = new URL(request.url).pathname; } catch { return null; }
  if (!route || route.length > MAX_ROUTE) return null;
  const method = String(request.method || 'GET').toUpperCase();
  if (!METHOD.test(method)) return null;
  const header = (name) => { try { return request.headers?.get?.(name); } catch { return null; } };
  return { route, method, provenance, had_bearer: /^Bearer\s+\S/i.test(header('authorization') || ''), had_cookie: Boolean(header('cookie')) };
}

/** Schedules one observation row; returns true when a write was scheduled. Never throws. */
export function observePrincipal(request, provenance) {
  try {
    const row = observationRow(request, provenance);
    if (!row) return false;
    const key = `${row.route}\n${row.provenance}`;
    const at = now();
    const last = recent.get(key);
    if (last !== undefined && at - last < OBSERVATION_THROTTLE_MS) return false;
    if (recent.size >= 1024) for (const [k, t] of recent) if (at - t >= OBSERVATION_THROTTLE_MS) recent.delete(k);
    recent.set(key, at);
    try {
      schedule(async () => {
        try { await sink(row); } catch { console.error('[principal.observe] write failed'); }
      });
    } catch {
      recent.delete(key);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
