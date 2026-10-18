// Built-in defaults for the settings page (2026-10-18 design §6). These only PREFILL a new model's
// draft; every value is still checked by validate.js on save and the owner-saved prices are what
// usage accounting uses. Prices are micro-yuan per million tokens with the date they were read;
// response_model is set only where an actual call verified the echoed name (aliases stay null —
// e.g. OpenAI answers `gpt-4o-mini` requests with the snapshot name `gpt-4o-mini-2024-07-18`).
const m = (context_tokens, max_output_tokens, o = {}) => Object.freeze({
  context_tokens, max_output_tokens, json_mode: false, json_needs_keyword: false, stream: false,
  response_model: null, response_model_verified_at: null, price: null, hint: null, ...o,
});
const cny = (input, output, as_of) => Object.freeze({ input, output, as_of });
const qwen = o => m(128000, 8192, { json_needs_keyword: true, stream: true, ...o });
export const KNOWN_MODELS = Object.freeze({
  dashscope_cn: Object.freeze({
    'qwen-flash': qwen({ price: cny(150000, 1500000, '2026-10-01'), hint: '最便宜，润色/分类够用' }),
    'qwen-turbo': qwen({ hint: '旧版低价档' }),
    'qwen-plus': qwen({ hint: '质量与价格折中' }),
    'qwen-max': qwen({ max_output_tokens: 8192, hint: '最强，最贵' }),
  }),
  dashscope_intl: Object.freeze({ 'qwen-flash': qwen(), 'qwen-turbo': qwen(), 'qwen-plus': qwen(), 'qwen-max': qwen() }),
  dashscope_us: Object.freeze({ 'qwen-flash': qwen(), 'qwen-turbo': qwen(), 'qwen-plus': qwen() }),
  deepseek: Object.freeze({
    'deepseek-chat': m(128000, 8192, { json_mode: true, stream: true, response_model: 'deepseek-chat', response_model_verified_at: '2026-09-29', hint: '通用对话，支持 JSON' }),
    'deepseek-reasoner': m(128000, 32768, { stream: true, hint: '推理模型，输出慢、不建议 JSON 模式' }),
  }),
  openai: Object.freeze({
    'gpt-4o-mini': m(128000, 16384, { json_mode: true, stream: true, hint: '别名：返回名是带日期的快照名，先测试再采用' }),
    'gpt-4o-mini-2024-07-18': m(128000, 16384, { json_mode: true, stream: true, response_model: 'gpt-4o-mini-2024-07-18', response_model_verified_at: '2026-09-29' }),
    'gpt-4.1-mini': m(1000000, 32768, { json_mode: true, stream: true }),
    'gpt-4.1': m(1000000, 32768, { json_mode: true, stream: true }),
  }),
  gemini: Object.freeze({
    'gemini-2.0-flash': m(1000000, 8192, { hint: 'Gemini 适配器不支持流式与 JSON 模式' }),
    'gemini-2.5-flash': m(1000000, 65536, { hint: 'Gemini 适配器不支持流式与 JSON 模式' }),
  }),
  kimi_cn: Object.freeze({
    'kimi-k2-0905-preview': m(256000, 16384, { json_mode: true, stream: true }),
    'kimi-k2-turbo-preview': m(256000, 16384, { json_mode: true, stream: true, hint: '高速档' }),
    'moonshot-v1-128k': m(128000, 8192, { json_mode: true, stream: true }),
  }),
  kimi_intl: Object.freeze({
    'kimi-k2-0905-preview': m(256000, 16384, { json_mode: true, stream: true }),
    'kimi-k2-turbo-preview': m(256000, 16384, { json_mode: true, stream: true }),
  }),
  zhipu: Object.freeze({
    'glm-4.6': m(200000, 128000, { json_mode: true, stream: true }),
    'glm-4.5': m(128000, 96000, { json_mode: true, stream: true }),
    'glm-4.5-air': m(128000, 96000, { json_mode: true, stream: true, hint: '轻量低价档' }),
  }),
  minimax_cn: Object.freeze({
    'MiniMax-M2': m(200000, 8192, { stream: true }),
    'MiniMax-M1': m(1000000, 8192, { stream: true }),
  }),
  minimax_intl: Object.freeze({ 'MiniMax-M2': m(200000, 8192, { stream: true }) }),
  openrouter: Object.freeze({
    'deepseek/deepseek-chat-v3.1': m(128000, 8192, { stream: true, hint: '返回名由上游决定，先测试再采用' }),
    'anthropic/claude-sonnet-4.5': m(200000, 64000, { stream: true }),
    'google/gemini-2.5-flash': m(1000000, 65536, { stream: true }),
  }),
});
const UNKNOWN = Object.freeze({ context_tokens: 128000, max_output_tokens: 8192, json_mode: false, json_needs_keyword: false, stream: false });
/** The verified entry, or null when the page should treat the model as unknown. */
export function knownDefaults(providerId, name) {
  const entry = Object.hasOwn(KNOWN_MODELS, providerId) && Object.hasOwn(KNOWN_MODELS[providerId], name) ? KNOWN_MODELS[providerId][name] : null;
  return entry || null;
}
/** Draft values for a model being added: known defaults or the conservative fallback. */
export function defaultsFor(providerId, name) {
  const k = knownDefaults(providerId, name);
  if (!k) return { ...UNKNOWN, expect_response_model: null, price: null, known: false, hint: null };
  return { context_tokens: k.context_tokens, max_output_tokens: k.max_output_tokens, json_mode: k.json_mode, json_needs_keyword: k.json_needs_keyword, stream: k.stream,
    expect_response_model: k.response_model ?? null, price: k.price ? { input: k.price.input, output: k.price.output, as_of: k.price.as_of } : null, known: true, hint: k.hint ?? null };
}
/** Suggestions shown when the provider's model list cannot be fetched (replaces the old PRESETS). */
export function suggest(providerId) {
  if (!Object.hasOwn(KNOWN_MODELS, providerId)) return [];
  return Object.entries(KNOWN_MODELS[providerId]).map(([id, k]) => ({ id, known: true, hint: k.hint ?? null }));
}
