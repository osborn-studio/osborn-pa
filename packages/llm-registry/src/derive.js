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
  // OsbornAlpha: src/lib/llm/{openai-compat,anthropic-compat}.ts; BYOK per user, env fallback.
  alpha: Object.freeze({ 'openai-chat-completions': 'openai', 'anthropic-messages': 'anthropic' }),
});
function appRules(appId) { const r = APP_PROTOCOLS[appId]; if (!r) throw new Error(`unknown app: ${appId}`); return r; }

/** Auth for one endpoint: the endpoint's own override when present, else the provider's (Alpha feedback 2026-10-18). */
export function authFor(p, endpointType) { return p.endpoints[endpointType]?.auth ?? p.auth; }
/** The endpoint an app should use for a provider: its default when the app speaks it, else the first endpoint the app does speak. */
export function endpointFor(appId, p) {
  const protocols = appRules(appId);
  if (protocols[p.default_endpoint]) return p.default_endpoint;
  return Object.keys(p.endpoints).find(t => protocols[t]) || null;
}
/** Providers the app can call today, in the app's legacy catalog shape: { protocol, endpoint, base, chat_path, keys, label, region, stream_usage, alias }. */
export function deriveProviders(appId) {
  const protocols = appRules(appId);
  const out = {};
  for (const p of providers) {
    if (p.status !== 'active' || p.region === 'local') continue;
    const type = endpointFor(appId, p);
    if (!type) continue;
    const e = p.endpoints[type];
    out[p.id] = Object.freeze({ protocol: protocols[type], endpoint: type, base: e.base_url, chat_path: e.chat_path, keys: Object.freeze([...p.secret.env]), label: p.label.zh, region: p.region,
      stream_usage: e.dialect?.stream_options !== false, alias: p.aliases?.[appId] ?? null, auth: Object.freeze({ ...authFor(p, type) }) });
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
    else if (!endpointFor(appId, p)) out.push({ id: p.id, reason: 'unsupported_endpoint_type' });
  }
  return out;
}

// ---- Known-model defaults for an app (design §5) ----------------------------------------------
import modelsDoc from '../data/models.json' with { type: 'json' };
export const models = modelsDoc;
export const toMicroCny = (usd, rate) => { const m = Math.round(usd * rate * 1e6); return Number.isSafeInteger(m) && m >= 0 && m <= 1_000_000_000_000 ? m : null; };
/** Price precedence (schema description): price_cny_micro (verified) > cost_usd × usd_cny (reference) > null. The app's owner-confirmed price sits above all of these and is applied by the app. */
export function referencePrice(m, meta = modelsDoc.meta) {
  if (m.price_cny_micro) return { input: m.price_cny_micro.input, output: m.price_cny_micro.output, as_of: m.price_cny_micro.as_of, reference: false };
  if (m.cost_usd) { const i = toMicroCny(m.cost_usd.input, meta.usd_cny), o = toMicroCny(m.cost_usd.output, meta.usd_cny); if (i !== null && o !== null) return { input: i, output: o, as_of: meta.fetched_at, reference: true }; }
  return null;
}
// PA adapter facts (not model facts): what its L1 can do per protocol, and which providers need the JSON keyword.
const PA_RULES = Object.freeze({
  json_keyword_providers: new Set(['dashscope_cn', 'dashscope_intl', 'dashscope_us']),   // DashScope rejects response_format without the word "json" in the prompt
  streams: protocol => protocol === 'openai_compatible',                                  // the Gemini adapter implements neither streaming nor response_format
  json: (protocol, m) => protocol === 'openai_compatible' && m.structured_output === true,
});
/** PA's KNOWN_MODELS shape: { [providerId]: { [modelId]: { context_tokens, max_output_tokens, json_mode, json_needs_keyword, stream, response_model, response_model_verified_at, price, hint } } } */
export function deriveKnownModels(appId) {
  if (appId !== 'pa') throw new Error(`deriveKnownModels: no rules for ${appId}`);
  const prov = deriveProviders(appId);
  const out = {};
  for (const [pid, ms] of Object.entries(modelsDoc.providers)) {
    const p = prov[pid]; if (!p) continue;
    const entries = {};
    for (const [id, m] of Object.entries(ms)) {
      const price = referencePrice(m);
      entries[id] = Object.freeze({
        context_tokens: m.context, max_output_tokens: m.output,
        json_mode: PA_RULES.json(p.protocol, m), json_needs_keyword: PA_RULES.json_keyword_providers.has(pid), stream: PA_RULES.streams(p.protocol),
        response_model: m.response_model ?? null, response_model_verified_at: m.response_model_verified_at ?? null,
        price: price ? Object.freeze({ input: price.input, output: price.output, as_of: price.as_of }) : null,
        hint: m.hint_zh ?? (price?.reference ? `参考价由 models.dev 美元价 × ${modelsDoc.meta.usd_cny} 折算，保存前请核对供应商官网` : null),
      });
    }
    out[pid] = Object.freeze(entries);
  }
  return Object.freeze(out);
}
