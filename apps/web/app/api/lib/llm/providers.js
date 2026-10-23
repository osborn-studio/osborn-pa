import { LLMError } from './errors.js';
// Deployment-controlled catalog (design §5). A key is only ever sent to the endpoint it is
// bound to here; the editable configuration can name a provider id, never a URL or variable.
// `label` and `region` (cn / intl / us) only drive the settings page (2026-10-18 design §4).
// Derived from the cross-app registry (@osborn-pa/llm-registry, design 2026-10-18-llm-registry-l0 §5). The shape
// is unchanged: { protocol, base, keys, label, region } plus stream_usage (dialect.stream_options). fixtures/pa-baseline-v1.json
// freezes the pre-registry catalog so an edit to providers.json can never silently move a key to another host.
import { deriveProviders, providerById, resolveUrl, authFor } from '@osborn-pa/llm-registry/derive';
export const PROVIDERS = Object.freeze(deriveProviders('pa'));
// Model discovery (design §3): the registry gives each endpoint an explicit discovery_path; auth comes from the
// provider's auth record. Adding a protocol later is a registry entry plus a parser in extract (models-list.js).
const EXTRACT = Object.freeze({ 'openai-chat-completions': 'openai', 'gemini-generate-content': 'gemini' });
export const DISCOVERY = Object.freeze(Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => {
  const r = providerById(id), e = r.endpoints[p.endpoint], a = authFor(r, p.endpoint);
  return [id, Object.freeze({ path: e.discovery_path, auth: a.type === 'none' ? 'none' : a.header === 'Authorization' ? 'bearer' : 'header', header: a.header, prefix: a.prefix ?? '', extract: EXTRACT[p.endpoint] })];
})));
/** URL + auth headers for GET models; null for an unknown provider. The key must be one bound to the provider. */
export function discoveryRequest(providerId, key) {
  const p = Object.hasOwn(PROVIDERS, providerId) ? PROVIDERS[providerId] : null;
  if (!p) return null;
  if (!key || !p.keys.includes(key.name)) throw new LLMError('LLM_PROVIDER_KEY_MISMATCH', 'config', 503);
  const d = DISCOVERY[providerId], r = providerById(providerId);
  return { url: resolveUrl(r.endpoints[p.endpoint], 'discovery'), headers: { [d.header]: `${d.prefix}${key.value}` }, extract: d.extract };
}
export function providerKey(id, env = process.env) {
  const p = Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : null;
  if (!p) return null;
  for (const name of p.keys) if (typeof env[name] === 'string' && env[name]) return { name, value: env[name] };
  return null;
}
export function buildRequest(providerId, model, messages, params, key) {
  const p = PROVIDERS[providerId];
  if (!p || !key || !p.keys.includes(key.name)) throw new LLMError('LLM_PROVIDER_KEY_MISMATCH', 'config', 503);
  if (p.protocol === 'gemini') {
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const body = {
      ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
      contents: messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { ...(params.max_tokens != null ? { maxOutputTokens: params.max_tokens } : {}), ...(params.temperature != null ? { temperature: params.temperature } : {}) },
    };
    return { url: `${p.base}/models/${encodeURIComponent(model)}:generateContent`,
      init: { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key.value }, body: JSON.stringify(body) } };
  }
  return { url: `${p.base}/chat/completions`,
    init: { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.value}` },
      body: JSON.stringify({ model, ...params, messages }) } };
}
const GEMINI_REFUSALS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);
// Bounded to the usage table's integer columns (llm_usage_record) and the model-name shape: one bad value would
// otherwise reject the whole buffered insert. Out of range means "unknown", never clamped.
const count = v => (Number.isSafeInteger(v) && v >= 0 && v <= 2_147_483_647 ? v : null);
const modelName = v => (typeof v === 'string' && /^[A-Za-z0-9._:/-]{1,100}$/.test(v) ? v : null);
export function parseResponse(protocol, json) {
  if (protocol === 'gemini') {
    const responseModel = modelName(json?.modelVersion);
    // Output tokens are everything billed as output: candidates plus thinking (reasoning models
    // report thoughtsTokenCount separately). Settlement must never refund paid reasoning.
    const u = json?.usageMetadata, candidates = count(u?.candidatesTokenCount), thoughts = count(u?.thoughtsTokenCount);
    const inputTokens = count(u?.promptTokenCount), outputTokens = candidates === null || (u?.thoughtsTokenCount != null && thoughts === null) ? null : count(candidates + (thoughts ?? 0));
    // A blocked prompt or safety-stopped candidate is an explicit refusal: never retried elsewhere.
    if (json?.promptFeedback?.blockReason) return { text: '', finish: 'stop', responseModel, inputTokens, outputTokens, refusal: true };
    const c = json?.candidates;
    if (!Array.isArray(c) || c.length !== 1) throw new LLMError('LLM_INVALID_ENVELOPE', 'invalid_output', 502);
    const reason = c[0]?.finishReason;
    const text = c[0]?.content?.parts?.map(p => p?.text ?? '').join('') ?? '';
    return { text, finish: reason === 'STOP' ? 'stop' : String(reason || 'unknown').toLowerCase(), responseModel, inputTokens, outputTokens,
      refusal: GEMINI_REFUSALS.has(reason) };
  }
  const c = json?.choices;
  if (!Array.isArray(c) || c.length !== 1 || typeof c[0]?.message !== 'object') throw new LLMError('LLM_INVALID_ENVELOPE', 'invalid_output', 502);
  const m = c[0].message;
  return { text: typeof m.content === 'string' ? m.content : '', finish: c[0].finish_reason ?? 'unknown',
    responseModel: modelName(json.model),
    inputTokens: count(json.usage?.prompt_tokens), outputTokens: count(json.usage?.completion_tokens), refusal: !!m.refusal || c[0].finish_reason === 'content_filter' };
}
