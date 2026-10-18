// Derivations for consuming apps (design 2026-10-18-llm-registry-l0 §3.1, §5). Pure functions over the
// bundled JSON; no network, no secrets.
import providersDoc from '../data/providers.json' with { type: 'json' };

export const ENDPOINT_TYPES = Object.freeze([...providersDoc.endpoint_types]);
export const providers = Object.freeze(providersDoc.providers.map(p => Object.freeze(p)));
const byId = new Map(providers.map(p => [p.id, p]));
export function providerById(id) { return byId.get(id) || null; }

/** url = base_url + path, with {model} percent-encoded. String concatenation by design (URL resolution would eat /v1). */
export function resolveUrl(endpoint, which, { model } = {}) {
  const path = which === 'chat' ? endpoint.chat_path : which === 'stream_chat' ? (endpoint.stream_chat_path ?? endpoint.chat_path) : which === 'discovery' ? endpoint.discovery_path : null;
  if (typeof path !== 'string') throw new Error(`unknown url kind: ${which}`);
  if (path.includes('{model}')) {
    if (typeof model !== 'string' || !model) throw new Error('model id required for this endpoint path');
    return endpoint.base_url + path.split('{model}').join(encodeURIComponent(model));
  }
  return endpoint.base_url + path;
}

// Which endpoint types each app's L1 adapters implement, and the protocol name that app uses for them.
const APP_PROTOCOLS = Object.freeze({
  pa: Object.freeze({ 'openai-chat-completions': 'openai_compatible', 'gemini-generate-content': 'gemini' }),
});
function appRules(appId) { const r = APP_PROTOCOLS[appId]; if (!r) throw new Error(`unknown app: ${appId}`); return r; }

/** Providers the app can call today, in the app's legacy catalog shape. PA: { protocol, base, keys, label, region, stream_usage }. */
export function deriveProviders(appId) {
  const protocols = appRules(appId);
  const out = {};
  for (const p of providers) {
    if (p.status !== 'active' || p.region === 'local') continue;
    const protocol = protocols[p.default_endpoint];
    if (!protocol) continue;
    const e = p.endpoints[p.default_endpoint];
    out[p.id] = Object.freeze({ protocol, base: e.base_url, keys: Object.freeze([...p.secret.env]), label: p.label.zh, region: p.region,
      stream_usage: e.dialect?.stream_options !== false });
  }
  return out;
}
/** Providers in the registry the app cannot use, with a stable reason for the settings page. */
export function unsupportedProviders(appId) {
  const protocols = appRules(appId);
  const out = [];
  for (const p of providers) {
    if (p.status !== 'active') continue;
    if (p.region === 'local') out.push({ id: p.id, reason: 'local_only' });
    else if (!protocols[p.default_endpoint]) out.push({ id: p.id, reason: 'unsupported_endpoint_type' });
  }
  return out;
}
