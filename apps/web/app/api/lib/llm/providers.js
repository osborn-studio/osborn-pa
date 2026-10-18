import { LLMError } from './errors.js';
// Deployment-controlled catalog (design §5). A key is only ever sent to the endpoint it is
// bound to here; the editable configuration can name a provider id, never a URL or variable.
// `label` and `region` (cn / intl / us) only drive the settings page (2026-10-18 design §4).
const entry = (protocol, base, keys, label, region) => Object.freeze({ protocol, base, keys: Object.freeze(keys), label, region });
export const PROVIDERS = Object.freeze({
  dashscope_cn: entry('openai_compatible', 'https://dashscope.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_TEXT_API_KEY', 'DASHSCOPE_API_KEY'], '阿里云百炼 · 国内（Qwen）', 'cn'),
  dashscope_us: entry('openai_compatible', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_API_KEY'], '阿里云百炼 · 美国（Qwen）', 'us'),
  // Alibaba Cloud Model Studio international (Singapore) keys are only valid on this host.
  dashscope_intl: entry('openai_compatible', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_TEXT_API_KEY', 'DASHSCOPE_API_KEY'], '阿里云百炼 · 新加坡（Qwen）', 'intl'),
  openai: entry('openai_compatible', 'https://api.openai.com/v1', ['OPENAI_API_KEY'], 'OpenAI', 'intl'),
  deepseek: entry('openai_compatible', 'https://api.deepseek.com', ['DEEPSEEK_API_KEY'], 'DeepSeek（深度求索）', 'cn'),
  gemini: entry('gemini', 'https://generativelanguage.googleapis.com/v1beta', ['GEMINI_API_KEY'], 'Gemini（Google）', 'intl'),
  // 2026-10-18 additions (owner decision): all OpenAI-compatible chat/completions endpoints.
  kimi_cn: entry('openai_compatible', 'https://api.moonshot.cn/v1', ['MOONSHOT_API_KEY'], 'Kimi（月之暗面 · 国内）', 'cn'),
  kimi_intl: entry('openai_compatible', 'https://api.moonshot.ai/v1', ['MOONSHOT_INTL_API_KEY', 'MOONSHOT_API_KEY'], 'Kimi（Moonshot · 海外）', 'intl'),
  zhipu: entry('openai_compatible', 'https://open.bigmodel.cn/api/paas/v4', ['ZHIPU_API_KEY'], '智谱 GLM', 'cn'),
  minimax_cn: entry('openai_compatible', 'https://api.minimaxi.com/v1', ['MINIMAX_API_KEY'], 'MiniMax · 国内', 'cn'),
  minimax_intl: entry('openai_compatible', 'https://api.minimax.io/v1', ['MINIMAX_INTL_API_KEY', 'MINIMAX_API_KEY'], 'MiniMax · 海外', 'intl'),
  openrouter: entry('openai_compatible', 'https://openrouter.ai/api/v1', ['OPENROUTER_API_KEY'], 'OpenRouter', 'intl'),
});
// Model discovery per protocol (TokenHub learnings design §3): how to list a provider's models.
// Adding a protocol later (e.g. anthropic: /v1/models + x-api-key + anthropic-version) is one entry here
// plus a parser in parseResponse/extract; nothing in models-list.js changes.
export const DISCOVERY = Object.freeze({
  openai_compatible: Object.freeze({ path: '/models', auth: 'bearer', extract: 'openai' }),
  gemini: Object.freeze({ path: '/models?pageSize=200', auth: 'header', header: 'x-goog-api-key', extract: 'gemini' }),
});
/** URL + auth headers for GET models; null for an unknown provider. The key must be one bound to the provider. */
export function discoveryRequest(providerId, key) {
  const p = Object.hasOwn(PROVIDERS, providerId) ? PROVIDERS[providerId] : null;
  if (!p) return null;
  if (!key || !p.keys.includes(key.name)) throw new LLMError('LLM_PROVIDER_KEY_MISMATCH', 'config', 503);
  const d = DISCOVERY[p.protocol];
  const headers = d.auth === 'bearer' ? { Authorization: `Bearer ${key.value}` } : { [d.header]: key.value };
  return { url: `${p.base}${d.path}`, headers: { ...headers, ...(d.headers || {}) }, extract: d.extract };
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
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
export function parseResponse(protocol, json) {
  if (protocol === 'gemini') {
    const responseModel = typeof json?.modelVersion === 'string' ? json.modelVersion : null;
    // Output tokens are everything billed as output: candidates plus thinking (reasoning models
    // report thoughtsTokenCount separately). Settlement must never refund paid reasoning.
    const u = json?.usageMetadata, candidates = count(u?.candidatesTokenCount), thoughts = count(u?.thoughtsTokenCount);
    const inputTokens = count(u?.promptTokenCount), outputTokens = candidates === null ? null : candidates + (thoughts ?? 0);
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
    responseModel: typeof json.model === 'string' ? json.model : null,
    inputTokens: count(json.usage?.prompt_tokens), outputTokens: count(json.usage?.completion_tokens), refusal: !!m.refusal || c[0].finish_reason === 'content_filter' };
}
