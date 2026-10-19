import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildModels, renderJson, toMicroCny, MAX_PER_PROVIDER } from '@osborn-pa/llm-registry/scripts/sync-models.mjs';
import providersDoc from '@osborn-pa/llm-registry/data/providers.json' with { type: 'json' };
import modelsDoc from '@osborn-pa/llm-registry/data/models.json' with { type: 'json' };
import overridesDoc from '@osborn-pa/llm-registry/data/models.overrides.json' with { type: 'json' };
import { validateModels } from '@osborn-pa/llm-registry';
import { NON_CHAT } from '@osborn-pa/llm-registry/model-filter';

const api = JSON.parse(readFileSync(new URL('./fixtures/modelsdev-mini.json', import.meta.url), 'utf8'));
const opts = { usdCny: 7.1, fetchedAt: '2026-10-18', overrides: { overrides: {} } };

describe('models.json generation (design 2026-10-18-llm-registry-l0 §4)', () => {
  it('the committed models.json validates and every provider in it is a registry provider', () => {
    expect(validateModels(modelsDoc)).toEqual({ ok: true, errors: [] });
    const ids = new Set(providersDoc.providers.map(p => p.id));
    for (const pid of Object.keys(modelsDoc.providers)) expect(ids.has(pid), pid).toBe(true);
    expect(modelsDoc.meta).toMatchObject({ source: 'https://models.dev/api.json', generator: 'packages/llm-registry/scripts/sync-models.mjs' });
    // The hand table survived: deepseek-chat is an override-only complete record; qwen-flash keeps its verified CNY price over the USD reference.
    expect(modelsDoc.providers.deepseek['deepseek-chat']).toMatchObject({ source: 'override', response_model: 'deepseek-chat', structured_output: true });
    expect(modelsDoc.providers.dashscope_cn['qwen-flash']).toMatchObject({ source: 'models.dev', price_cny_micro: { input: 150000, output: 1500000, as_of: '2026-10-01' } });
    expect(JSON.stringify(modelsDoc)).not.toMatch(/"description"/);
  });
  it('keeps only valid chat models with whitelisted fields; unmapped upstream providers are ignored', () => {
    const { data, warnings } = buildModels(api, opts);
    expect(data.schema).toBe('osborn-llm-registry/models@1');
    expect(data.providers.dashscope_cn['qwen-flash']).toEqual({ source: 'models.dev', context: 1000000, output: 32768, structured_output: false, reasoning: true, cost_usd: { input: 0.022, output: 0.216 }, release_date: '2025-07-28', price_cny_micro: null, response_model: null, response_model_verified_at: null, hint_zh: null });
    expect(JSON.stringify(data)).not.toContain('DROP ME');
    for (const id of ['bad id', 'qwen-nolimit', 'qwen-vl-ocr']) expect(data.providers.dashscope_cn[id], id).toBeUndefined();
    expect(data.providers.gemini['gemini-2.5-flash-image']).toBeUndefined();
    expect(data.providers.gemini['veo-3.1-generate-preview']).toBeUndefined();
    expect(data.providers.mistral).toBeUndefined();
    expect(warnings.some(w => w.includes('qwen-nolimit'))).toBe(true);
    expect(validateModels(data).ok).toBe(true);
  });
  it('clamps limits to the validate.js bounds with a warning and never writes an out-of-range value', () => {
    const { data, warnings } = buildModels(api, opts);
    expect(data.providers.dashscope_cn['qwen-plus']).toMatchObject({ context: 10_000_000, output: 1_000_000, structured_output: true });
    expect(warnings.filter(w => w.includes('qwen-plus')).length).toBe(2);
  });
  it('records cost only when finite, non-negative and convertible to a safe micro-yuan integer ≤ 1e12', () => {
    const { data, warnings } = buildModels(api, opts);
    expect(data.providers.deepseek['deepseek-v4-flash'].cost_usd).toEqual({ input: 0.15, output: 0.6 });
    expect(data.providers.deepseek['deepseek-absurd'].cost_usd).toBeNull();
    expect(data.providers.deepseek['deepseek-nan'].cost_usd).toBeNull();
    expect(data.providers.dashscope_cn['qwen-free'].cost_usd).toBeNull();
    expect(warnings.some(w => w.includes('deepseek-absurd'))).toBe(true);
    expect(toMicroCny(0.15, 7.1)).toBe(1_065_000); expect(toMicroCny(0, 7.1)).toBe(0); expect(toMicroCny(1e9, 7.1)).toBeNull();
  });
  it('rejects a non-positive, non-finite or absurd exchange rate', () => {
    for (const usdCny of [0, -1, NaN, Infinity, 100, '7']) expect(() => buildModels(api, { ...opts, usdCny })).toThrow(/usd_cny/);
  });
  it('openrouter keeps only allowed vendor prefixes and no :free/:nitro/:floor variants', () => {
    const { data } = buildModels(api, opts);
    expect(Object.keys(data.providers.openrouter)).toEqual(['anthropic/claude-sonnet-4.5']);
  });
  it(`caps each provider at ${MAX_PER_PROVIDER} models (newest first) and then sorts ids`, () => {
    const many = { deepseek: { id: 'deepseek', models: {} } };
    for (let i = 0; i < MAX_PER_PROVIDER + 15; i++) many.deepseek.models[`m-${String(i).padStart(3, '0')}`] = { id: `m-${i}`, release_date: `2025-01-${String(1 + (i % 28)).padStart(2, '0')}`, modalities: { input: ['text'], output: ['text'] }, limit: { context: 128000, output: 8192 }, cost: { input: 1, output: 1 } };
    const { data, warnings } = buildModels(many, opts);
    const ids = Object.keys(data.providers.deepseek);
    expect(ids.length).toBe(MAX_PER_PROVIDER); expect(ids).toEqual([...ids].sort());
    expect(warnings.some(w => w.includes('keeping the'))).toBe(true);
    // the dropped ones are the oldest: no kept model has release day 01 while a day-28 model was dropped
    const days = ids.map(id => many.deepseek.models[id].release_date.slice(-2));
    expect(Math.min(...days.map(Number))).toBeGreaterThan(1);
  });
  it('partial overrides merge onto the upstream record; complete overrides survive without upstream; an orphan partial override aborts', () => {
    const overrides = { overrides: { dashscope_cn: { 'qwen-flash': { price_cny_micro: { input: 150000, output: 1500000, as_of: '2026-10-01' }, hint_zh: '便宜' } },
      deepseek: { 'deepseek-chat': { context: 128000, output: 8192, structured_output: true, reasoning: false, response_model: 'deepseek-chat', response_model_verified_at: '2026-09-29' } } } };
    const { data } = buildModels(api, { ...opts, overrides });
    expect(data.providers.dashscope_cn['qwen-flash']).toMatchObject({ source: 'models.dev', context: 1000000, price_cny_micro: { input: 150000, output: 1500000, as_of: '2026-10-01' }, hint_zh: '便宜', cost_usd: { input: 0.022, output: 0.216 } });
    expect(data.providers.deepseek['deepseek-chat']).toMatchObject({ source: 'override', context: 128000, response_model: 'deepseek-chat', cost_usd: null });
    expect(validateModels(data).ok).toBe(true);
    const orphan = { overrides: { dashscope_cn: { 'qwen-gone': { hint_zh: 'x' } } } };
    expect(() => buildModels(api, { ...opts, overrides: orphan })).toThrow(/partial but models\.dev has no such model/);
    expect(() => buildModels(api, { ...opts, overrides: { overrides: { nope: {} } } })).toThrow(/unknown provider/);
    expect(() => buildModels(api, { ...opts, overrides: { overrides: { deepseek: { 'deepseek-v4-flash': { stream: true } } } } })).toThrow(/not overridable/);
  });
  it('the committed overrides file only names registry providers and every partial override still has its upstream record', () => {
    // Regenerating from the real snapshot must not throw; here we check the structural half without the snapshot.
    const ids = new Set(providersDoc.providers.map(p => p.id));
    for (const [pid, models] of Object.entries(overridesDoc.overrides)) { expect(ids.has(pid), pid).toBe(true); for (const id of Object.keys(models)) expect(modelsDoc.providers[pid]?.[id], `${pid}:${id}`).toBeDefined(); }
  });
  it('renders deterministically and shares NON_CHAT with the picker', () => {
    const a = renderJson(buildModels(api, opts).data), b = renderJson(buildModels(api, opts).data);
    expect(a).toBe(b); expect(a.endsWith('\n')).toBe(true);
    expect(NON_CHAT.test('text-embedding-3-small')).toBe(true); expect(NON_CHAT.test('qwen-flash')).toBe(false);
  });
});

describe('release_date override (Alpha feedback 2026-10-19)', () => {
  it('a complete override may carry release_date (taken from the ARK model-id suffix) so newest-first rules work for providers without a models.dev source', async () => {
    const overrides = { overrides: { doubao: { 'doubao-seed-2-0-pro-260215': { context: 256000, output: 32768, structured_output: true, reasoning: true, release_date: '2026-02-15' } } } };
    const { data } = buildModels({}, { ...opts, overrides });
    expect(data.providers.doubao['doubao-seed-2-0-pro-260215']).toMatchObject({ source: 'override', release_date: '2026-02-15' });
    expect(validateModels(data).ok).toBe(true);
    expect(() => buildModels({}, { ...opts, overrides: { overrides: { doubao: { x: { context: 256000, output: 1, structured_output: true, reasoning: true, release_date: 'Feb 2026' } } } } })).toThrow();
    for (const id of ['doubao-seed-2-0-pro-260215', 'doubao-seed-2-0-lite-260215', 'doubao-seed-2-0-mini-260215']) expect(modelsDoc.providers.doubao[id].release_date).toBe('2026-02-15');
    expect(modelsDoc.providers.doubao['doubao-seed-1-6-flash-250828'].release_date).toBe('2025-08-28');
  });
});
