import { describe, it, expect } from 'vitest';
import { KNOWN_MODELS, knownDefaults, suggest, defaultsFor } from '../app/api/lib/llm/known-models.js';
import { PROVIDERS } from '../app/api/lib/llm/providers.js';
import { validateConfig } from '../app/api/lib/llm/validate.js';
import { SEED } from '../app/api/lib/llm/seed.js';

describe('known model defaults (design §6)', () => {
  it('only names providers from the catalog and only valid model ids', () => {
    for (const [provider, models] of Object.entries(KNOWN_MODELS)) {
      expect(Object.hasOwn(PROVIDERS, provider)).toBe(true);
      for (const name of Object.keys(models)) expect(name).toMatch(/^[A-Za-z0-9._:/-]{1,100}$/);
    }
  });
  it('gives conservative defaults for unknown models and never a price or response model', () => {
    expect(defaultsFor('deepseek', 'some-future-model')).toEqual({ context_tokens: 128000, max_output_tokens: 8192, json_mode: false, json_needs_keyword: false, stream: false, expect_response_model: null, price: null, known: false, hint: null });
    expect(knownDefaults('deepseek', 'some-future-model')).toBeNull();
  });
  it('known entries carry verified defaults; aliases never prefill expect_response_model (Codex r3)', () => {
    expect(defaultsFor('dashscope_cn', 'qwen-flash')).toMatchObject({ json_needs_keyword: true, known: true });
    expect(defaultsFor('openai', 'gpt-4o-mini').expect_response_model).toBeNull();
    expect(defaultsFor('openai', 'gpt-4o-mini-2024-07-18').expect_response_model).toBe('gpt-4o-mini-2024-07-18');
    for (const models of Object.values(KNOWN_MODELS)) for (const m of Object.values(models)) {
      if (m.response_model) expect(m.response_model_verified_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (m.price) { expect(m.price.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(Number.isSafeInteger(m.price.input) && Number.isSafeInteger(m.price.output)).toBe(true); }
    }
  });
  it('gemini defaults never enable stream or json (the adapter rejects them)', () => {
    for (const m of Object.values(KNOWN_MODELS.gemini)) expect([m.stream, m.json_mode, m.json_needs_keyword]).toEqual([false, false, false]);
  });
  it('every default set produces a model that validateConfig accepts', () => {
    for (const [provider, models] of Object.entries(KNOWN_MODELS)) for (const name of Object.keys(models)) {
      const d = defaultsFor(provider, name);
      const cfg = structuredClone(SEED);
      cfg.models[`${provider}:${name}`] = { provider, name, enabled: true, context_tokens: d.context_tokens, max_output_tokens: d.max_output_tokens, json_mode: d.json_mode, json_needs_keyword: d.json_needs_keyword, stream: d.stream, expect_response_model: d.expect_response_model, price: { version: 1, input: d.price?.input ?? null, output: d.price?.output ?? null } };
      expect(() => validateConfig(cfg)).not.toThrow();
    }
  });
  it('suggest lists a provider\'s known models and nothing for an unknown provider', () => {
    expect(suggest('deepseek').map(m => m.id)).toEqual(expect.arrayContaining(['deepseek-chat', 'deepseek-reasoner']));
    expect(suggest('kimi_cn').length).toBeGreaterThan(0);
    expect(suggest('nope')).toEqual([]);
  });
});
