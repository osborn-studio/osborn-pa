import { after } from 'next/server.js';
import { LLMError } from './errors.js';
import { SEED } from './seed.js';
import { validateConfig } from './validate.js';
const FRESH_MS = 30_000, STALE_MS = 15 * 60_000, READ_TIMEOUT_MS = 3000;
let cache = null, inflight = null, generation = 0;
async function defaultLoader({ signal }) {
  const { getServiceSupabase } = await import('../knowledge/supabase.js');
  const { data, error } = await getServiceSupabase().rpc('llm_config_current').abortSignal(signal);
  if (error || !data || !Number.isSafeInteger(data.version)) throw new Error('LLM_CONFIG_READ_FAILED');
  return data;
}
let loader = defaultLoader;
export function __setConfigLoaderForTests(fn, keepCache = false) { loader = fn || defaultLoader; if (!keepCache) { cache = null; inflight = null; generation++; } }
/** Non-blocking view of the in-memory cache (registry design §6): never starts a read. */
export function peekConfig() { return cache; }
// Keep a background refresh alive past the response: Next `after()` inside a request, plain promise elsewhere
// (workers, scripts, tests) — the same arrangement as admission.js (Codex code review r2 on the registry endpoint).
function defaultKeepAlive(promise) { try { after(() => promise); } catch { /* not in a request: the promise already runs */ } }
let keepAlive = defaultKeepAlive;
export function __setConfigKeepAliveForTests(fn) { keepAlive = fn || defaultKeepAlive; }
/** Start (or join) one background refresh and register it with the request lifecycle; errors are swallowed, the cache is left as it was. */
export function refreshConfigInBackground(now = Date.now()) { const run = refresh(now).catch(() => {}); keepAlive(run); return run; }
// A read started before invalidation can never overwrite what a later read stored.
export function invalidateConfigCache() { cache = null; inflight = null; generation++; }
// One bounded, deduplicated read at a time.
function refresh(now) {
  if (!inflight) {
    let timer;
    const mine = generation;
    const controller = new AbortController();
    // On timeout the underlying request is aborted too, so a stalled database cannot accumulate reads.
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('LLM_CONFIG_READ_TIMEOUT')); }, READ_TIMEOUT_MS); });
    const run = inflight = Promise.race([Promise.resolve().then(() => loader({ signal: controller.signal })), timeout])
      .then(row => {
        const next = Object.freeze({ version: row.version, config: validateConfig(row.config), at: now, builtin: false });
        if (mine === generation && (!cache || next.version >= cache.version)) cache = next;
        return next;
      })
      .finally(() => { clearTimeout(timer); if (inflight === run) inflight = null; });
  }
  return inflight;
}
// Design §4: fresh for 30 s; after that serve last-known-good immediately and refresh in the
// background, for at most 15 min; then (or on a cold start) wait up to 3 s for a read and fail
// closed. The built-in seed is used only when LLM_CONFIG_OUTAGE_POLICY=builtin.
export async function currentConfig(now = Date.now()) {
  if (cache && now - cache.at < FRESH_MS) return cache;
  if (cache && now - cache.at < STALE_MS) { refresh(now).catch(() => {}); return cache; }
  try { return await refresh(now); }
  catch {
    if (process.env.LLM_CONFIG_OUTAGE_POLICY === 'builtin') return Object.freeze({ version: 0, config: validateConfig(structuredClone(SEED)), at: now, builtin: true });
    throw new LLMError('LLM_CONFIG_UNAVAILABLE', 'config', 503);
  }
}
