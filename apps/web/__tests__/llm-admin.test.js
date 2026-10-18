import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createLlmAdminHandler } from '../app/api/lib/llm/admin.js';
import { SEED } from '../app/api/lib/llm/seed.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const req = (body, headers = {}) => new Request('https://pa.example/api/llm-config', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://pa.example', ...headers }, body: JSON.stringify(body) });
let rpc, handler, testModel, listModels;
beforeEach(() => {
  rpc = vi.fn(async (name) => ({ data: { llm_config_current: { version: 7, config: structuredClone(SEED) }, llm_config_save: { ok: true, version: 8 }, llm_test_reserve: { ok: true, remaining: 19 }, llm_usage_summary: { days: 7, rows: [] }, llm_config_history: [] }[name], error: null }));
  testModel = vi.fn(async () => ({ text: 'ok', provider: 'openai', model: 'gpt-4o-mini', usage: { input: 1, output: 1 } }));
  listModels = vi.fn(async (provider_id) => ({ ok: true, provider_id, models: [{ id: 'gpt-4o-mini', known: true }], fetched_at: 1, cached: false }));
  handler = createLlmAdminHandler({ env: () => ({ OWNER_USER_ID: OWNER, OPENAI_API_KEY: 'sk-secret-value' }), authenticate: async () => ({ userId: OWNER, source: 'session' }), supabase: () => ({ rpc }), testModel, listModels });
});
describe('llm admin api', () => {
  it.each([
    [{ userId: OWNER, source: 'integration_token' }], [{ userId: OWNER, source: 'inbox_token' }], [{ userId: OWNER, source: 'cron' }],
    [{ userId: OWNER, source: 'owner_fallback' }], [{ userId: '22222222-2222-4222-8222-222222222222', source: 'session' }], [{ userId: null, source: null }],
  ])('rejects %o', async identity => {
    const h = createLlmAdminHandler({ env: () => ({ OWNER_USER_ID: OWNER }), authenticate: async () => identity, supabase: () => ({ rpc }), testModel });
    expect((await h(req({ action: 'load' }))).status).toBe(403); expect(rpc).not.toHaveBeenCalled();
  });
  it('rejects cross-site, foreign origin, non-JSON and oversized bodies', async () => {
    expect((await handler(req({ action: 'load' }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await handler(req({ action: 'load' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await handler(new Request('https://pa.example/api/llm-config', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }))).status).toBe(415);
    expect((await handler(req({ action: 'save', note: 'x'.repeat(70000) }))).status).toBe(413);
  });
  it('load returns config, provider status without key values, and task catalogue', async () => {
    const r = await (await handler(req({ action: 'load' }))).json();
    expect(r.version).toBe(7);
    expect(r.providers.find(p => p.id === 'openai')).toEqual({ id: 'openai', label: 'OpenAI', region: 'intl', protocol: 'openai_compatible', base: 'https://api.openai.com/v1', key_names: ['OPENAI_API_KEY'], key_in_use: 'OPENAI_API_KEY', configured: true });
    expect(JSON.stringify(r)).not.toContain('sk-secret-value');
  });
  it('save validates the whole document before any write and passes expected_version', async () => {
    const bad = structuredClone(SEED); bad.tasks.digest.models.push('openai:gpt-4o-mini');
    const res = await handler(req({ action: 'save', expected_version: 7, config: bad, note: '' }));
    expect(res.status).toBe(422); expect((await res.json()).details).toContain('tasks.digest.models');
    expect(rpc).not.toHaveBeenCalledWith('llm_config_save', expect.anything());
    const good = structuredClone(SEED); good.tasks.polish.temperature = 0.1;
    expect(await (await handler(req({ action: 'save', expected_version: 7, config: good, note: 'x' }))).json()).toMatchObject({ ok: true, version: 8 });
    expect(rpc).toHaveBeenCalledWith('llm_config_save', expect.objectContaining({ p_actor: OWNER, p_expected: 7, p_summary: { changed: ['tasks.polish.temperature'] } }));
  });
  it('reserves quota before a paid test call and refuses when exhausted', async () => {
    await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 7 }));
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(testModel.mock.invocationCallOrder[0]);
    rpc.mockImplementation(async (name) => ({ data: name === 'llm_config_current' ? { version: 7, config: structuredClone(SEED) } : { ok: false, code: 'LLM_TEST_RATE_LIMITED' }, error: null }));
    expect((await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 7 }))).status).toBe(429);
    expect(testModel).toHaveBeenCalledTimes(1);
  });
  it('returns the sanitized last HTTP status of a failed test call', async () => {
    testModel.mockRejectedValueOnce(Object.assign(new Error('LLM_ALL_FAILED'), { code: 'LLM_ALL_FAILED', cls: 'auth', lastCode: 'LLM_HTTP_401' }));
    const res = await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 7 }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false, code: 'LLM_ALL_FAILED', class: 'auth', last_code: 'LLM_HTTP_401' });
  });
});


describe('Brain analysis model (item 10)', () => {
  it('load shows the model the cloud Brain reported, and still loads when that read fails', async () => {
    const at = '2026-10-08T12:00:00Z';
    const ok = vi.fn(async (name) => ({ data: name === 'brain_machine_model' ? { ok: true, model: 'deepseek-v4-pro', reported: true, reported_at: at } : { version: 7, config: structuredClone(SEED) } }));
    const h = createLlmAdminHandler({ env: () => ({ OWNER_USER_ID: OWNER }), authenticate: async () => ({ userId: OWNER, source: 'session' }), supabase: () => ({ rpc: ok }), testModel });
    const r = await (await h(req({ action: 'load' }))).json();
    expect(r.brain).toEqual({ model: 'deepseek-v4-pro', reported: true, reported_at: at });
    expect(ok).toHaveBeenCalledWith('brain_machine_model', { p_user: OWNER, p_action: 'get', p_input: {} });
    const down = vi.fn(async (name) => (name === 'brain_machine_model' ? { data: null, error: { message: 'x' } } : { data: { version: 7, config: structuredClone(SEED) } }));
    const h2 = createLlmAdminHandler({ env: () => ({ OWNER_USER_ID: OWNER }), authenticate: async () => ({ userId: OWNER, source: 'session' }), supabase: () => ({ rpc: down }), testModel });
    const r2 = await (await h2(req({ action: 'load' }))).json();
    expect(r2.ok).toBe(true); expect(r2.brain).toBeNull();
  });
  describe('2026-10-18: list_models and versioned test', () => {
    it('list_models delegates to the catalog-bound lister with the deployment env and never returns a key', async () => {
      const r = await (await handler(req({ action: 'list_models', provider_id: 'openai', force: true }))).json();
      expect(listModels).toHaveBeenCalledWith('openai', expect.objectContaining({ force: true, env: expect.objectContaining({ OPENAI_API_KEY: 'sk-secret-value' }) }));
      expect(r).toMatchObject({ ok: true, provider_id: 'openai', models: [{ id: 'gpt-4o-mini', known: true }] });
      expect(JSON.stringify(r)).not.toContain('sk-secret-value');
      expect((await handler(req({ action: 'list_models', provider_id: 'x'.repeat(50) }))).status).toBe(422);
      expect((await handler(req({ action: 'list_models' }))).status).toBe(422);
    });
    it('test requires expected_version, refuses a stale page, and hands the database snapshot to testModel', async () => {
      expect((await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini' }))).status).toBe(422);
      const stale = await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 6 }));
      expect(stale.status).toBe(409); expect((await stale.json()).code).toBe('LLM_CONFIG_CONFLICT');
      expect(testModel).not.toHaveBeenCalled();
      const r = await (await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 7 }))).json();
      expect(testModel).toHaveBeenCalledWith('openai:gpt-4o-mini', expect.anything(), expect.anything(), OWNER, expect.objectContaining({ version: 7, config: expect.objectContaining({ schema: 'pa-llm-config-v1' }) }));
      expect(r).toMatchObject({ ok: true, config_version: 7, tests_remaining: 19 });
    });
    it('a model-name mismatch failure exposes the sanitized actual response model so the page can adopt it', async () => {
      testModel.mockImplementationOnce(async () => { throw Object.assign(new Error('LLM_ALL_FAILED'), { code: 'LLM_ALL_FAILED', cls: 'invalid_output', lastCode: 'LLM_MODEL_MISMATCH', responseModel: 'gpt-4o-mini-2024-07-18' }); });
      let r = await (await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 7 }))).json();
      expect(r).toMatchObject({ ok: false, last_code: 'LLM_MODEL_MISMATCH', response_model: 'gpt-4o-mini-2024-07-18', config_version: 7 });
      testModel.mockImplementationOnce(async () => { throw Object.assign(new Error('LLM_ALL_FAILED'), { code: 'LLM_ALL_FAILED', cls: 'invalid_output', lastCode: 'LLM_MODEL_MISMATCH', responseModel: 'bad name <script>' }); });
      r = await (await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 7 }))).json();
      expect(r.response_model).toBeNull();
      testModel.mockImplementationOnce(async () => { throw Object.assign(new Error('LLM_ALL_FAILED'), { code: 'LLM_ALL_FAILED', cls: 'auth', lastCode: 'LLM_HTTP_401', responseModel: 'leak' }); });
      r = await (await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini', expected_version: 7 }))).json();
      expect(r.response_model).toBeUndefined();
    });
  });
});
