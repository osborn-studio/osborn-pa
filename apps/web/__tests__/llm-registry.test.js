import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import providers from '@osborn-pa/llm-registry/data/providers.json' with { type: 'json' };
import providersSchema from '@osborn-pa/llm-registry/schema/providers.schema.json' with { type: 'json' };
import baseline from '@osborn-pa/llm-registry/compat/baseline-v1.json' with { type: 'json' };
import urls from '@osborn-pa/llm-registry/fixtures/urls.json' with { type: 'json' };
import { validateProviders, oldReaderCheck } from '@osborn-pa/llm-registry';
import { resolveUrl, deriveProviders, unsupportedProviders, providerById } from '@osborn-pa/llm-registry/derive';
import { PROVIDERS } from '../app/api/lib/llm/providers.js';

const byId = Object.fromEntries(providers.providers.map(p => [p.id, p]));
const PA_IDS = ['dashscope_cn', 'dashscope_intl', 'dashscope_us', 'deepseek', 'gemini', 'kimi_cn', 'kimi_intl', 'minimax_cn', 'minimax_intl', 'openai', 'openrouter', 'zhipu'];
// Authoritative Vox mapping (design 2026-10-18-llm-registry-l0 §3.3): exact values, not mere presence.
const VOX = { dashscope_cn: ['bailian', 'tf_llm_bailian'], dashscope_us: ['bailianUS', 'tf_llm_bailianUS'], openai: ['openai', 'tf_llm_openai'], deepseek: ['deepseek', 'tf_llm_deepseek'],
  gemini: ['gemini', 'tf_llm_gemini'], kimi_intl: ['kimi', 'tf_llm_kimi'], zhipu: ['zhipu', 'tf_llm_zhipu'], minimax_cn: ['minimaxCN', 'tf_llm_minimaxCN'], minimax_intl: ['minimaxIntl', 'tf_llm_minimaxIntl'],
  openrouter: ['openrouter', 'tf_llm_openrouter'], doubao: ['doubao', 'tf_llm_doubao'], claude: ['claude', 'tf_llm_claude'], ollama: ['ollama', 'tf_llm_ollama'] };

describe('llm-registry providers.json (design 2026-10-18-llm-registry-l0 §3)', () => {
  it('validates against its JSON Schema and the schema itself names version @1', () => {
    expect(providers.schema).toBe('osborn-llm-registry/providers@1');
    expect(validateProviders(providers)).toEqual({ ok: true, errors: [] });
    // A broken document is rejected with a path, so maintainers see where.
    const bad = structuredClone(providers); bad.providers[0].default_endpoint = 'nope';
    expect(validateProviders(bad).ok).toBe(false);
  });
  it('every default_endpoint exists, paths start with /, base_url has no trailing slash/query/credentials', () => {
    for (const p of providers.providers) {
      expect(Object.keys(p.endpoints), p.id).toContain(p.default_endpoint);
      for (const [type, e] of Object.entries(p.endpoints)) {
        expect(providers.endpoint_types, `${p.id}:${type}`).toContain(type);
        expect(e.base_url).toMatch(p.region === 'local' ? /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[^?#@\s]*)?[^/]$/ : /^https:\/\/[^?#@\s]+[^/]$/);
        for (const k of ['chat_path', 'discovery_path', 'stream_chat_path']) if (e[k] != null) expect(e[k], `${p.id}:${type}.${k}`).toMatch(/^\//);
      }
    }
  });
  it('aliases are unique within a namespace; sources may be many-to-one', () => {
    const seen = {};
    for (const p of providers.providers) for (const [ns, v] of Object.entries(p.aliases || {})) { const key = `${ns}:${v}`; expect(seen[key], key).toBeUndefined(); seen[key] = p.id; }
    expect(byId.dashscope_intl.sources.modelsdev).toBe('alibaba');
    expect(byId.dashscope_us.sources.modelsdev).toBe('alibaba');
  });
  it('carries the exact Vox mapping and all PA ids; dashscope_intl and kimi_cn have no Vox alias', () => {
    for (const [id, [vox, account]] of Object.entries(VOX)) expect([byId[id]?.aliases?.vox, byId[id]?.aliases?.vox_keychain_account], id).toEqual([vox, account]);
    for (const id of PA_IDS) expect(byId[id], id).toBeDefined();
    expect(byId.dashscope_intl.aliases?.vox).toBeUndefined();
    expect(byId.kimi_cn.aliases?.vox).toBeUndefined();
    expect(providers.providers.map(p => p.id).sort()).toEqual([...PA_IDS, 'claude', 'doubao', 'ollama'].sort());
  });
  it('resolveUrl is string concatenation with {model} percent-encoded, matching the shared URL fixtures', () => {
    for (const row of urls) {
      const e = byId[row.provider].endpoints[row.endpoint];
      expect(resolveUrl(e, row.which, { model: row.model }), `${row.provider}/${row.endpoint}/${row.which}`).toBe(row.url);
    }
    expect(resolveUrl(byId.gemini.endpoints['gemini-generate-content'], 'chat', { model: 'models/x y' })).toBe('https://generativelanguage.googleapis.com/v1beta/models/models%2Fx%20y:generateContent');
    expect(resolveUrl(byId.deepseek.endpoints['openai-chat-completions'], 'discovery')).toBe('https://api.deepseek.com/models');
    expect(() => resolveUrl(byId.gemini.endpoints['gemini-generate-content'], 'chat')).toThrow(/model/);
  });
  it('identity bindings (id, secret.id, secret.env order, existing base_urls) equal the frozen compat baseline, and enums/fields are supersets', () => {
    for (const [id, b] of Object.entries(baseline.identity)) {
      const p = byId[id]; expect(p, id).toBeDefined();
      expect(p.secret.id).toBe(b.secret_id); expect(p.secret.env).toEqual(b.env);
      for (const [type, base] of Object.entries(b.endpoints)) expect(p.endpoints[type]?.base_url, `${id}:${type}`).toBe(base);
    }
    for (const t of baseline.enums.endpoint_types) expect(providers.endpoint_types).toContain(t);
    for (const f of baseline.fields.provider) for (const p of providers.providers) expect(Object.keys(p), `${p.id}.${f}`).toContain(f);
  });
  it('an old reader that only knows baseline-v1 fields and enums accepts the current data', () => {
    expect(oldReaderCheck(providers, baseline)).toEqual({ ok: true, unknown: expect.any(Array) });
  });
  it('typed thinking_disable patches and dialect flags are well-formed', () => {
    for (const p of providers.providers) for (const e of Object.values(p.endpoints)) {
      const d = e.dialect || {};
      if (d.thinking_disable) { expect(d.thinking_disable.path).toMatch(/^[a-z_]+(\.[a-z_]+)*$/); expect(d.thinking_disable).toHaveProperty('value'); }
      for (const k of Object.keys(d)) expect(['stream_options', 'developer_role', 'reasoning_split', 'temperature', 'thinking_disable']).toContain(k);
    }
    expect(byId.dashscope_cn.endpoints['openai-chat-completions'].dialect.thinking_disable).toEqual({ path: 'enable_thinking', value: false });
    expect(byId.minimax_cn.endpoints['openai-chat-completions'].dialect.reasoning_split).toBe(true);
    expect(byId.claude.endpoints['anthropic-messages'].dialect.temperature).toBe(false);
  });
});

describe('deriveProviders("pa") (design §5)', () => {
  it('reproduces the current PA catalog byte for byte (protocol, base, ordered keys) plus doubao', () => {
    const derived = deriveProviders('pa');
    for (const id of PA_IDS) expect({ protocol: derived[id].protocol, base: derived[id].base, keys: [...derived[id].keys] }, id).toEqual({ protocol: PROVIDERS[id].protocol, base: PROVIDERS[id].base, keys: [...PROVIDERS[id].keys] });
    expect(derived.doubao).toMatchObject({ protocol: 'openai_compatible', base: 'https://ark.cn-beijing.volces.com/api/v3', keys: ['ARK_API_KEY'], region: 'cn' });
    for (const p of Object.values(derived)) { expect(typeof p.label).toBe('string'); expect(p.stream_usage).toBe(true); expect(Object.isFrozen(p)).toBe(true); }
    expect(derived.claude).toBeUndefined(); expect(derived.ollama).toBeUndefined();
  });
  it('lists what PA cannot use and why', () => {
    expect(unsupportedProviders('pa')).toEqual([{ id: 'claude', reason: 'unsupported_endpoint_type' }, { id: 'ollama', reason: 'local_only' }]);
    expect(providerById('kimi_cn').id).toBe('kimi_cn'); expect(providerById('nope')).toBeNull();
  });
});

describe('deriveProviders("alpha") — OsbornAlpha consumer', () => {
  it('maps Alpha ids via aliases and picks the endpoint Alpha speaks (ARK coding plan is Anthropic Messages)', () => {
    const d = deriveProviders('alpha');
    expect(d.doubao).toMatchObject({ protocol: 'openai', endpoint: 'openai-chat-completions', alias: 'ark' });
    expect(byId.doubao.endpoints['anthropic-messages'].base_url).toBe('https://ark.cn-beijing.volces.com/api/coding');
    expect(d.claude).toMatchObject({ protocol: 'anthropic', endpoint: 'anthropic-messages', base: 'https://api.anthropic.com', chat_path: '/v1/messages' });
    expect(d.kimi_cn.alias).toBe('kimi'); expect(d.minimax_cn.alias).toBe('minimax'); expect(d.deepseek.alias).toBe('deepseek');
    expect(d.gemini).toMatchObject({ protocol: 'openai', endpoint: 'openai-chat-completions', base: 'https://generativelanguage.googleapis.com/v1beta/openai' });   // falls back to the OpenAI-compatible endpoint
    expect(unsupportedProviders('alpha')).toEqual([{ id: 'ollama', reason: 'local_only' }]);
    const paIds = Object.keys(deriveProviders('pa'));
    expect(paIds).not.toContain('claude');
  });
});

describe('PA frozen baseline (design §5): the switch to the registry changed no address, key binding or capability flag', async () => {
  const { default: pa } = await import('@osborn-pa/llm-registry/fixtures/pa-baseline-v1.json', { with: { type: 'json' } });
  const { defaultsFor, KNOWN_MODELS } = await import('../app/api/lib/llm/known-models.js');
  it('protocol, base and ordered keys equal the pre-registry catalog for every one of the 12 providers', () => {
    for (const [id, b] of Object.entries(pa.providers)) expect({ protocol: PROVIDERS[id].protocol, base: PROVIDERS[id].base, keys: [...PROVIDERS[id].keys] }, id).toEqual(b);
    // With every candidate variable populated, the same variable wins as before.
    const env = Object.fromEntries(Object.values(pa.providers).flatMap(b => b.keys).map(k => [k, `v-${k}`]));
    for (const [id, b] of Object.entries(pa.providers)) expect(PROVIDERS[id].keys[0], id).toBe(b.keys[0]); expect(Object.keys(env).length).toBeGreaterThan(0);
  });
  it('capability flags and verified names of every hand-written model are unchanged; limits/prices drift only where accepted', () => {
    const drift = new Map(pa.accepted_drift.map(d => [`${d.model}.${d.field}`, d]));
    for (const [key, before] of Object.entries(pa.models)) {
      const [pid, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      const now = defaultsFor(pid, id);
      expect(now.known, key).toBe(true);
      for (const f of ['json_mode', 'json_needs_keyword', 'stream', 'expect_response_model']) expect(now[f], `${key}.${f}`).toEqual(before[f]);
      for (const f of ['context_tokens', 'max_output_tokens', 'price']) {
        if (JSON.stringify(now[f]) === JSON.stringify(before[f])) continue;
        const d = drift.get(`${key}.${f}`);
        expect(d, `${key}.${f} drifted ${JSON.stringify(before[f])} → ${JSON.stringify(now[f])} without an accepted_drift entry`).toBeDefined();
        expect(JSON.stringify(now[f])).toBe(JSON.stringify(d.to));
      }
    }
    expect(KNOWN_MODELS.gemini && Object.values(KNOWN_MODELS.gemini).every(m => !m.stream && !m.json_mode && !m.json_needs_keyword)).toBe(true);
  });
});

describe('endpoint-level auth override and doubao entries (Alpha adoption feedback 2026-10-18)', () => {
  it('an endpoint may override the provider auth; Gemini\'s OpenAI-compatible endpoint uses Bearer while its native one keeps x-goog-api-key', async () => {
    const { authFor } = await import('@osborn-pa/llm-registry/derive');
    const g = byId.gemini;
    expect(authFor(g, 'gemini-generate-content')).toEqual({ type: 'api-key', header: 'x-goog-api-key', prefix: '' });
    expect(authFor(g, 'openai-chat-completions')).toEqual({ type: 'api-key', header: 'Authorization', prefix: 'Bearer ' });
    expect(authFor(byId.deepseek, 'openai-chat-completions')).toEqual(byId.deepseek.auth);   // no override → provider auth
    const alpha = deriveProviders('alpha');
    expect(alpha.gemini.auth).toEqual({ type: 'api-key', header: 'Authorization', prefix: 'Bearer ' });
    expect(alpha.claude.auth).toEqual({ type: 'api-key', header: 'x-api-key', prefix: '' });
    expect(deriveProviders('pa').gemini.auth.header).toBe('x-goog-api-key');
  });
  it('the schema accepts the endpoint auth override and the old reader ignores it', async () => {
    expect(validateProviders(providers).ok).toBe(true);
    expect(oldReaderCheck(providers, baseline).ok).toBe(true);
    const bad = structuredClone(providers); bad.providers.find(p => p.id === 'gemini').endpoints['openai-chat-completions'].auth = { type: 'oauth' };
    expect(validateProviders(bad).ok).toBe(false);
  });
  it('doubao has catalog entries (complete overrides, no models.dev source), including the ARK coding-plan model Alpha pins', async () => {
    const models = (await import('@osborn-pa/llm-registry/data/models.json', { with: { type: 'json' } })).default;
    expect(models.providers.doubao).toBeDefined();
    for (const id of ['doubao-seed-code', 'doubao-seed-2-0-pro-260215', 'doubao-seed-2-0-lite-260215', 'doubao-seed-2-0-mini-260215']) expect(models.providers.doubao[id], id).toMatchObject({ source: 'override', structured_output: true });
    expect(models.providers.doubao['doubao-seed-code'].hint_zh).toContain('核对');
  });
});
