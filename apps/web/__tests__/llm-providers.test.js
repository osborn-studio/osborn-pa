import { describe, it, expect } from 'vitest';
import { PROVIDERS, providerKey, buildRequest, parseResponse } from '../app/api/lib/llm/providers.js';

const env = { OPENAI_API_KEY: 'sk-o', DASHSCOPE_API_KEY: 'ds-a', JINA_API_KEY: 'j' };
describe('provider catalog', () => {
  it('binds each key variable to one fixed https endpoint', () => {
    // Registry-derived: the original 12 plus doubao (ARK); claude/ollama are reported by unsupportedProviders('pa').
    expect(Object.keys(PROVIDERS).sort()).toEqual(['dashscope_cn', 'dashscope_intl', 'dashscope_us', 'deepseek', 'doubao', 'gemini', 'kimi_cn', 'kimi_intl', 'minimax_cn', 'minimax_intl', 'openai', 'openrouter', 'zhipu']);
    expect(PROVIDERS.dashscope_intl.base).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
    for (const p of Object.values(PROVIDERS)) {
      expect(p.base).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z0-9./-]*)?$/);
      for (const k of p.keys) expect(k).toMatch(/_API_KEY$/);
    }
    expect(Object.isFrozen(PROVIDERS.openai)).toBe(true);
  });
  it('2026-10-18 additions: label and region on every entry, OpenAI-compatible endpoints, own key variables', () => {
    for (const p of Object.values(PROVIDERS)) { expect(typeof p.label).toBe('string'); expect(['cn', 'intl', 'us']).toContain(p.region); }
    expect(PROVIDERS.kimi_cn).toMatchObject({ protocol: 'openai_compatible', base: 'https://api.moonshot.cn/v1', keys: ['MOONSHOT_API_KEY'], region: 'cn' });
    expect(PROVIDERS.kimi_intl).toMatchObject({ base: 'https://api.moonshot.ai/v1', keys: ['MOONSHOT_INTL_API_KEY', 'MOONSHOT_API_KEY'], region: 'intl' });
    expect(PROVIDERS.zhipu).toMatchObject({ base: 'https://open.bigmodel.cn/api/paas/v4', keys: ['ZHIPU_API_KEY'] });
    expect(PROVIDERS.minimax_cn).toMatchObject({ base: 'https://api.minimaxi.com/v1', keys: ['MINIMAX_API_KEY'] });
    expect(PROVIDERS.minimax_intl).toMatchObject({ base: 'https://api.minimax.io/v1', keys: ['MINIMAX_INTL_API_KEY', 'MINIMAX_API_KEY'] });
    expect(PROVIDERS.openrouter).toMatchObject({ base: 'https://openrouter.ai/api/v1', keys: ['OPENROUTER_API_KEY'] });
    // A Moonshot key can only ever travel to a Moonshot endpoint.
    expect(() => buildRequest('openai', 'x', [], {}, { name: 'MOONSHOT_API_KEY', value: 'k' })).toThrow(/LLM_PROVIDER_KEY_MISMATCH/);
    expect(buildRequest('kimi_cn', 'kimi-k2', [], {}, { name: 'MOONSHOT_API_KEY', value: 'k' }).url).toBe('https://api.moonshot.cn/v1/chat/completions');
  });
  it('takes the first configured variable and never an unlisted one', () => {
    expect(providerKey('dashscope_cn', env)).toEqual({ name: 'DASHSCOPE_API_KEY', value: 'ds-a' });
    expect(providerKey('dashscope_cn', { ...env, DASHSCOPE_TEXT_API_KEY: 'ds-t' }).name).toBe('DASHSCOPE_TEXT_API_KEY');
    expect(providerKey('deepseek', env)).toBeNull();
    expect(providerKey('nope', env)).toBeNull();
  });
  it('builds an OpenAI-compatible request to the catalog URL without following redirects', () => {
    const { url, init } = buildRequest('openai', 'gpt-4o-mini', [{ role: 'user', content: 'hi' }], { max_tokens: 5, temperature: 0 }, { name: 'OPENAI_API_KEY', value: 'sk-o' });
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.redirect).toBe('error');
    expect(init.headers.Authorization).toBe('Bearer sk-o');
    expect(JSON.parse(init.body)).toEqual({ model: 'gpt-4o-mini', max_tokens: 5, temperature: 0, messages: [{ role: 'user', content: 'hi' }] });
  });
  it('sends the Gemini key in a header, never the URL', () => {
    const { url, init } = buildRequest('gemini', 'gemini-2.0-flash', [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], { max_tokens: 9, temperature: 0 }, { name: 'GEMINI_API_KEY', value: 'g' });
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent');
    expect(url).not.toContain('key=');
    expect(init.headers['x-goog-api-key']).toBe('g');
    expect(JSON.parse(init.body)).toEqual({ system_instruction: { parts: [{ text: 's' }] }, contents: [{ role: 'user', parts: [{ text: 'u' }] }], generationConfig: { maxOutputTokens: 9, temperature: 0 } });
  });
  it('parses OpenAI and Gemini envelopes into one shape; unknown usage is null', () => {
    expect(parseResponse('openai_compatible', { model: 'm1', choices: [{ finish_reason: 'stop', message: { content: ' x ' } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }))
      .toEqual({ text: ' x ', finish: 'stop', responseModel: 'm1', inputTokens: 3, outputTokens: 4, refusal: false });
    expect(parseResponse('openai_compatible', { model: 'm1', choices: [{ finish_reason: 'length', message: { content: 'x' } }] }))
      .toMatchObject({ finish: 'length', inputTokens: null, outputTokens: null });
    expect(parseResponse('gemini', { modelVersion: 'g1', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'y' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 } }))
      .toEqual({ text: 'y', finish: 'stop', responseModel: 'g1', inputTokens: 1, outputTokens: 2, refusal: false });
    // Gemini reasoning models bill thinking tokens as output: they count toward usage and settlement.
    expect(parseResponse('gemini', { modelVersion: 'g25', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'y' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 40 } }))
      .toMatchObject({ inputTokens: 1, outputTokens: 42 });
    expect(parseResponse('gemini', { modelVersion: 'g25', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'y' }] } }], usageMetadata: { promptTokenCount: 1, thoughtsTokenCount: 40 } }))
      .toMatchObject({ inputTokens: 1, outputTokens: null });
    expect(() => parseResponse('openai_compatible', { choices: [] })).toThrow('LLM_INVALID_ENVELOPE');
  });
  it('normalizes an OpenAI-compatible content_filter finish to a refusal', () => {
    expect(parseResponse('openai_compatible', { choices: [{ finish_reason: 'content_filter', message: { content: null } }] }).refusal).toBe(true);
  });
  it('normalizes Gemini safety blocks to refusals', () => {
    expect(parseResponse('gemini', { promptFeedback: { blockReason: 'SAFETY' } })).toMatchObject({ refusal: true, text: '' });
    for (const reason of ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'])
      expect(parseResponse('gemini', { candidates: [{ finishReason: reason, content: { parts: [] } }] }).refusal).toBe(true);
    expect(parseResponse('gemini', { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'x' }] } }] }).refusal).toBe(false);
  });
});

describe('model discovery policy (TokenHub learnings design §3)', () => {
  it('declares one policy per protocol and every catalog protocol is covered', async () => {
    const { DISCOVERY } = await import('../app/api/lib/llm/providers.js');
    expect(Object.keys(DISCOVERY).sort()).toEqual(Object.keys(PROVIDERS).sort());
    expect(DISCOVERY.deepseek).toEqual({ path: '/models', auth: 'bearer', header: 'Authorization', prefix: 'Bearer ', extract: 'openai' });
    expect(DISCOVERY.gemini).toEqual({ path: '/models?pageSize=200', auth: 'header', header: 'x-goog-api-key', prefix: '', extract: 'gemini' });
    expect(Object.isFrozen(DISCOVERY)).toBe(true);
  });
  it('discoveryRequest builds the URL and auth header from the policy, never putting the key in the URL', async () => {
    const { discoveryRequest } = await import('../app/api/lib/llm/providers.js');
    expect(discoveryRequest('deepseek', { name: 'DEEPSEEK_API_KEY', value: 'sk-d' })).toEqual({ url: 'https://api.deepseek.com/models', headers: { Authorization: 'Bearer sk-d' }, extract: 'openai' });
    const g = discoveryRequest('gemini', { name: 'GEMINI_API_KEY', value: 'g-1' });
    expect(g).toEqual({ url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', headers: { 'x-goog-api-key': 'g-1' }, extract: 'gemini' });
    expect(g.url).not.toContain('g-1');
    expect(discoveryRequest('nope', { name: 'X_API_KEY', value: 'x' })).toBeNull();
    // A key bound to another provider never travels to this endpoint.
    expect(() => discoveryRequest('openai', { name: 'MOONSHOT_API_KEY', value: 'k' })).toThrow(/LLM_PROVIDER_KEY_MISMATCH/);
  });

  it('usage numbers and model names are bounded before they can reach the usage table (design §7, r3)', () => {
    const oc = (usage, model = 'm1') => parseResponse('openai_compatible', { model, choices: [{ finish_reason: 'stop', message: { content: 'x' } }], usage });
    expect(oc({ prompt_tokens: 2147483647, completion_tokens: 0 })).toMatchObject({ inputTokens: 2147483647, outputTokens: 0 });
    expect(oc({ prompt_tokens: 2147483648, completion_tokens: 1 })).toMatchObject({ inputTokens: null, outputTokens: 1 });
    expect(oc({ prompt_tokens: 1, completion_tokens: 1 }, 'bad model\nname')).toMatchObject({ responseModel: null });
    expect(oc({ prompt_tokens: 1, completion_tokens: 1 }, 'x'.repeat(101))).toMatchObject({ responseModel: null });
    const gm = (u, modelVersion = 'g1') => parseResponse('gemini', { modelVersion, candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'y' }] } }], usageMetadata: u });
    // candidates + thoughts is the billed output: the SUM must fit the integer column too
    expect(gm({ promptTokenCount: 1, candidatesTokenCount: 2147483647, thoughtsTokenCount: 1 })).toMatchObject({ inputTokens: 1, outputTokens: null });
    expect(gm({ promptTokenCount: 1, candidatesTokenCount: 5, thoughtsTokenCount: 2 })).toMatchObject({ outputTokens: 7 });
    // thinking tokens that are present but unusable make the billed output unknown (never silently zero)
    expect(gm({ promptTokenCount: 1, candidatesTokenCount: 5, thoughtsTokenCount: 2147483648 })).toMatchObject({ outputTokens: null });
    expect(gm({ promptTokenCount: 1, candidatesTokenCount: 5, thoughtsTokenCount: -1 })).toMatchObject({ outputTokens: null });
    expect(gm({ promptTokenCount: 1, candidatesTokenCount: 1 }, 'bad name')).toMatchObject({ responseModel: null });
  });
});
