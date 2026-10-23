// Provider model listing for the settings page (2026-10-18 design §5). Read-only, never billed,
// never written to the database. The key is resolved server-side from the catalog binding and
// nothing from the request (headers, URL, upstream body) is ever returned.
import { PROVIDERS, providerKey, discoveryRequest } from './providers.js';
import { httpClass } from './errors.js';
import { knownDefaults } from './known-models.js';
export const MODEL_LIST_CACHE_MS = 10 * 60_000;
const MAX_BYTES = 1_048_576, MAX_IDS = 500, DEFAULT_TIMEOUT_MS = 8000;
const ID = /^[A-Za-z0-9._:/-]{1,100}$/;
const cache = new Map();
export function __resetModelListCacheForTests() { cache.clear(); }
const failure = (providerId, code, cls, latency_ms) => ({ ok: false, provider_id: providerId, code, class: cls, latency_ms });
function extractIds(extract, json) {
  if (extract === 'gemini') {
    if (!Array.isArray(json?.models)) return null;
    return json.models.filter(x => Array.isArray(x?.supportedGenerationMethods) && x.supportedGenerationMethods.includes('generateContent'))
      .map(x => (typeof x?.name === 'string' ? x.name.replace(/^models\//, '') : null));
  }
  if (!Array.isArray(json?.data)) return null;
  return json.data.map(x => (typeof x?.id === 'string' ? x.id : null));
}
export async function listModels(providerId, { env = process.env, fetch: f = globalThis.fetch, now = Date.now(), force = false, timeoutMs = DEFAULT_TIMEOUT_MS, clock = Date.now } = {}) {
  if (typeof providerId !== 'string' || !Object.hasOwn(PROVIDERS, providerId)) throw Object.assign(new Error('INVALID_INPUT'), { code: 'INVALID_INPUT', status: 422 });
  const key = providerKey(providerId, env);
  if (!key) return { ok: false, provider_id: providerId, code: 'LLM_PROVIDER_NOT_CONFIGURED', latency_ms: 0 };
  const hit = cache.get(providerId);
  if (!force && hit && now - hit.fetched_at < MODEL_LIST_CACHE_MS) return { ok: true, provider_id: providerId, models: hit.models, fetched_at: hit.fetched_at, cached: true, latency_ms: hit.latency_ms };
  // latency_ms is the connection-level health the settings card shows (TokenHub learnings design §4).
  const t0 = clock(); const latency = () => Math.max(0, clock() - t0);
  const { url, headers, extract } = discoveryRequest(providerId, key);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try { response = await f(url, { method: 'GET', redirect: 'error', headers, signal: controller.signal }); }
  catch { clearTimeout(timer); return failure(providerId, controller.signal.aborted ? 'LLM_TIMEOUT' : 'LLM_NETWORK', controller.signal.aborted ? 'timeout' : 'network', latency()); }
  let text;
  try {
    if (!response.ok) { await response.body?.cancel().catch(() => {}); return failure(providerId, `LLM_HTTP_${response.status}`, httpClass(response.status), latency()); }
    // Read incrementally so the 1 MB bound holds while the body streams in; an oversize body is cut off, never buffered whole.
    const reader = response.body?.getReader();
    if (!reader) return failure(providerId, 'LLM_INVALID_ENVELOPE', 'invalid_output', latency());
    const parts = []; let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) { await reader.cancel().catch(() => {}); return failure(providerId, 'LLM_MODELS_TOO_LARGE', 'invalid_output', latency()); }
        parts.push(Buffer.from(value));
      }
    } finally { reader.releaseLock?.(); }
    text = Buffer.concat(parts).toString('utf8');
  } catch { return failure(providerId, controller.signal.aborted ? 'LLM_TIMEOUT' : 'LLM_NETWORK', controller.signal.aborted ? 'timeout' : 'network', latency()); }
  finally { clearTimeout(timer); }
  let ids;
  try { ids = extractIds(extract, JSON.parse(text)); } catch { ids = null; }
  if (!ids) return failure(providerId, 'LLM_INVALID_ENVELOPE', 'invalid_output', latency());
  const models = [...new Set(ids.filter(id => typeof id === 'string' && ID.test(id)))].sort().slice(0, MAX_IDS)
    .map(id => ({ id, known: knownDefaults(providerId, id) !== null }));
  const latency_ms = latency();
  cache.set(providerId, { models, fetched_at: now, latency_ms });
  return { ok: true, provider_id: providerId, models, fetched_at: now, cached: false, latency_ms };
}
