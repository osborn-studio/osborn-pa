// Per-request principal and outbound-call ledger for the HTTP layer. The supabase-server shim reads
// the principal from here; the fetch/http guards record every attempted non-loopback call.
import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage();

/** Run fn with a principal ({id, email, token} or null) and a fresh external-call ledger. */
export function withPrincipal(principal, fn) {
  const store = { principal, external: [] };
  return requestContext.run(store, fn);
}

export const currentStore = () => requestContext.getStore() || null;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
export const isLoopback = hostname => LOOPBACK.has(hostname);

export function recordExternal(kind, target) {
  const store = currentStore();
  if (store) store.external.push(`${kind}:${target}`);
}

let guarded = false;
/** Refuse and record every outbound call that is not to the loopback interface. Idempotent. */
export async function installOutboundGuard() {
  if (guarded) return; guarded = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = function guardedFetch(input, init) {
    let url;
    try { url = new URL(typeof input === 'string' ? input : input?.url ?? String(input), 'http://127.0.0.1/'); } catch { url = null; }
    if (url && !isLoopback(url.hostname)) {
      recordExternal('fetch', url.host);
      return Promise.reject(Object.assign(new Error(`TRUST_BOUNDARY_EXTERNAL_FETCH:${url.host}`), { code: 'TRUST_BOUNDARY_EXTERNAL_FETCH' }));
    }
    return realFetch.call(this, input, init);
  };
  for (const name of ['node:http', 'node:https']) {
    const mod = await import(name);
    const real = mod.default.request;
    mod.default.request = function guardedRequest(...args) {
      const options = typeof args[0] === 'string' || args[0] instanceof URL ? new URL(String(args[0])) : args[0] || {};
      const host = options.hostname || options.host || '';
      if (host && !isLoopback(String(host).split(':')[0])) {
        recordExternal(name.slice(5), String(host));
        throw Object.assign(new Error(`TRUST_BOUNDARY_EXTERNAL_REQUEST:${host}`), { code: 'TRUST_BOUNDARY_EXTERNAL_REQUEST' });
      }
      return real.apply(this, args);
    };
  }
}
