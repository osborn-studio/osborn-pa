const model = (provider, name, o = {}) => ({ provider, name, enabled: true, context_tokens: 128000, max_output_tokens: 16384,
  json_mode: false, json_needs_keyword: false, stream: false, expect_response_model: null, price: { version: 1, input: null, output: null }, ...o });
const task = (models, temperature, max_tokens, attempt_timeout_ms, deadline_ms) => ({ models, temperature, max_tokens, attempt_timeout_ms, deadline_ms });
const LEGACY = ['openai:gpt-4o-mini', 'dashscope_cn:qwen-turbo', 'gemini:gemini-2.0-flash'];
// First configuration version (design §9). Mirrored as a literal in migration 20260929120000;
// test-llm-config-db.mjs asserts they are identical.
export const SEED = Object.freeze({
  schema: 'pa-llm-config-v1',
  models: {
    'openai:gpt-4o-mini': model('openai', 'gpt-4o-mini', { json_mode: true, stream: true }),
    'openai:gpt-4o-mini-2024-07-18': model('openai', 'gpt-4o-mini-2024-07-18', { json_mode: true, expect_response_model: 'gpt-4o-mini-2024-07-18' }),
    'dashscope_cn:qwen-turbo': model('dashscope_cn', 'qwen-turbo'),
    'dashscope_cn:qwen-flash': model('dashscope_cn', 'qwen-flash'),
    'dashscope_us:qwen-turbo': model('dashscope_us', 'qwen-turbo'),
    'gemini:gemini-2.0-flash': model('gemini', 'gemini-2.0-flash', { context_tokens: 1000000, max_output_tokens: 8192 }),
  },
  tasks: {
    polish: task(['dashscope_cn:qwen-flash', 'openai:gpt-4o-mini'], 0.2, 500, 30000, 60000),
    classify: task(LEGACY, 0, 300, 15000, 45000),
    title: task(LEGACY, 0, 50, 15000, 45000),
    understand: task(LEGACY, 0, 800, 15000, 45000),
    understand_match: task(LEGACY, 0, 10, 15000, 45000),
    briefing: task(['openai:gpt-4o-mini', 'dashscope_us:qwen-turbo'], 0.5, 4096, 30000, 60000),
    grain: task(['openai:gpt-4o-mini', 'dashscope_us:qwen-turbo'], 0.2, 1500, 30000, 60000),
    portal_translate: task(['openai:gpt-4o-mini'], null, 4096, 60000, 60000),
    reschedule: task(['openai:gpt-4o-mini'], 0, 120, 30000, 30000),
    voice_command: task(['openai:gpt-4o-mini'], null, 500, 30000, 30000),
    translate: task(['openai:gpt-4o-mini'], 0.3, 16384, 60000, 60000),
    digest: task(['openai:gpt-4o-mini-2024-07-18'], 0.3, 6000, 45000, 50000),
  },
});
