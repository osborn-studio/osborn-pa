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

describe('known models derived from the registry (design 2026-10-18-llm-registry-l0 §5)', () => {
  it('override-only entries (not in models.dev) are complete records and keep their capabilities', async () => {
    const models = (await import('@osborn-pa/llm-registry/data/models.json', { with: { type: 'json' } })).default;
    for (const [pid, ms] of Object.entries(models.providers)) for (const [id, m] of Object.entries(ms)) if (m.source === 'override') {
      for (const k of ['context', 'output', 'structured_output', 'reasoning']) expect(m, `${pid}:${id}.${k}`).toHaveProperty(k);
    }
    expect(defaultsFor('deepseek', 'deepseek-chat')).toMatchObject({ stream: true, json_mode: true, expect_response_model: 'deepseek-chat', known: true });
  });
  it('a models.dev-backed model takes limits from the registry and the verified CNY price from the override', async () => {
    const models = (await import('@osborn-pa/llm-registry/data/models.json', { with: { type: 'json' } })).default;
    const flash = defaultsFor('dashscope_cn', 'qwen-flash');
    expect(flash.context_tokens).toBe(models.providers.dashscope_cn['qwen-flash'].context);
    expect(flash.price).toEqual({ input: 150000, output: 1500000, as_of: '2026-10-01' });
    expect(flash.json_needs_keyword).toBe(true);
    const [id, d] = Object.entries(models.providers.openai).find(([, v]) => v.cost_usd && !v.price_cny_micro);
    const g = defaultsFor('openai', id);
    expect(g.price).toEqual({ input: Math.round(d.cost_usd.input * models.meta.usd_cny * 1e6), output: Math.round(d.cost_usd.output * models.meta.usd_cny * 1e6), as_of: models.meta.fetched_at });
    expect(g.hint).toContain('models.dev');
    expect(g.stream).toBe(true);
  });
  it('registry meta names its source, date, rate and generator; every data provider is in the catalog', async () => {
    const models = (await import('@osborn-pa/llm-registry/data/models.json', { with: { type: 'json' } })).default;
    expect(models.meta).toMatchObject({ source: 'https://models.dev/api.json', generator: 'packages/llm-registry/scripts/sync-models.mjs' });
    expect(models.meta.fetched_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(models.meta.usd_cny).toBeGreaterThan(0);
    for (const p of Object.keys(KNOWN_MODELS)) expect(Object.hasOwn(PROVIDERS, p)).toBe(true);
    expect(Object.isFrozen(KNOWN_MODELS)).toBe(true);
  });
});
