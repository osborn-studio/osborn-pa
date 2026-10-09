import { LLMError } from './errors.js';
// Deployment-controlled catalog (design §5). A key is only ever sent to the endpoint it is
// bound to here; the editable configuration can name a provider id, never a URL or variable.
const entry = (protocol, base, keys) => Object.freeze({ protocol, base, keys: Object.freeze(keys) });
export const PROVIDERS = Object.freeze({
  dashscope_cn: entry('openai_compatible', 'https://dashscope.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_TEXT_API_KEY', 'DASHSCOPE_API_KEY']),
  dashscope_us: entry('openai_compatible', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_API_KEY']),
  // Alibaba Cloud Model Studio international (Singapore) keys are only valid on this host.
  dashscope_intl: entry('openai_compatible', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_TEXT_API_KEY', 'DASHSCOPE_API_KEY']),
  openai: entry('openai_compatible', 'https://api.openai.com/v1', ['OPENAI_API_KEY']),
  deepseek: entry('openai_compatible', 'https://api.deepseek.com', ['DEEPSEEK_API_KEY']),
  gemini: entry('gemini', 'https://generativelanguage.googleapis.com/v1beta', ['GEMINI_API_KEY']),
});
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
