import { describe, it, expect, vi, beforeEach } from 'vitest';
import { listModels, __resetModelListCacheForTests, MODEL_LIST_CACHE_MS } from '../app/api/lib/llm/models-list.js';

const env = { DEEPSEEK_API_KEY: 'sk-deepseek-secret', GEMINI_API_KEY: 'g-secret' };
const openaiList = ids => () => Response.json({ object: 'list', data: ids.map(id => ({ id, object: 'model' })) });
let fetch;
beforeEach(() => { __resetModelListCacheForTests(); fetch = vi.fn(); });

describe('listModels (design §5)', () => {
  it('GETs {base}/models with the bound key, no redirects, and returns sorted unique valid ids', async () => {
    fetch.mockImplementationOnce(async () => openaiList(['deepseek-reasoner', 'deepseek-chat', 'deepseek-chat', 'bad id with spaces', 'x'.repeat(101)])());
    const r = await listModels('deepseek', { env, fetch, now: 1000 });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.deepseek.com/models');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer sk-deepseek-secret' } });
    expect(r).toMatchObject({ ok: true, provider_id: 'deepseek', cached: false, fetched_at: 1000 });
    expect(r.models.map(m => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(r.models.find(m => m.id === 'deepseek-chat').known).toBe(true);
    expect(JSON.stringify(r)).not.toContain('sk-deepseek-secret');
  });
  it('Gemini: header key, strips the models/ prefix and keeps only generateContent models', async () => {
    fetch.mockImplementationOnce(async () => Response.json({ models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] }] }));
    const r = await listModels('gemini', { env, fetch, now: 1 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200');
    expect(url).not.toContain('key=');
    expect(init.headers['x-goog-api-key']).toBe('g-secret');
    expect(r.models.map(m => m.id)).toEqual(['gemini-2.0-flash', 'gemini-2.5-flash']);
  });
  it('caches per provider for 10 minutes; force bypasses; a different provider is not served from the cache', async () => {
    fetch.mockImplementation(async () => openaiList(['deepseek-chat'])());
    await listModels('deepseek', { env, fetch, now: 0 });
    expect((await listModels('deepseek', { env, fetch, now: MODEL_LIST_CACHE_MS - 1 })).cached).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await listModels('deepseek', { env, fetch, now: MODEL_LIST_CACHE_MS + 1 })).cached).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    await listModels('deepseek', { env, fetch, now: MODEL_LIST_CACHE_MS + 2, force: true });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(MODEL_LIST_CACHE_MS).toBe(10 * 60_000);
  });
  it('refuses unknown providers and reports an unconfigured key without calling out', async () => {
    await expect(listModels('nope', { env, fetch })).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 422 });
    expect(await listModels('openai', { env, fetch })).toEqual({ ok: false, provider_id: 'openai', code: 'LLM_PROVIDER_NOT_CONFIGURED', latency_ms: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([[401, 'auth'], [403, 'auth'], [404, 'bad_request'], [429, 'rate_limited'], [503, 'server_error']])('HTTP %s is classified as %s and carries no upstream text', async (status, cls) => {
    fetch.mockImplementationOnce(async () => new Response('secret upstream text', { status }));
    const r = await listModels('deepseek', { env, fetch, now: 5 });
    expect(r).toEqual({ ok: false, provider_id: 'deepseek', code: `LLM_HTTP_${status}`, class: cls, latency_ms: expect.any(Number) });
    expect((await listModels('deepseek', { env, fetch, now: 6 })).ok).toBe(false);   // failures are not cached as lists
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('network failure and timeout are classified; the request is aborted on timeout', async () => {
    fetch.mockImplementationOnce(async () => { throw new TypeError('fetch failed'); });
    expect(await listModels('deepseek', { env, fetch, now: 1 })).toMatchObject({ ok: false, code: 'LLM_NETWORK', class: 'network' });
    fetch.mockImplementationOnce((_, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    expect(await listModels('deepseek', { env, fetch, now: 2, timeoutMs: 5 })).toMatchObject({ ok: false, code: 'LLM_TIMEOUT', class: 'timeout' });
  });
  it('rejects oversized and malformed bodies and caps the list at 500 ids', async () => {
    fetch.mockImplementationOnce(async () => new Response('x'.repeat(1_048_577), { status: 200, headers: { 'content-type': 'application/json' } }));
    expect(await listModels('deepseek', { env, fetch, now: 1 })).toMatchObject({ ok: false, code: 'LLM_MODELS_TOO_LARGE', class: 'invalid_output' });
    // Codex r1: the bound must hold while reading — an endless body is cut off at 1 MB, never buffered whole.
    let pulled = 0, cancelled = false;
    const endless = new ReadableStream({ pull(c) { pulled += 65536; c.enqueue(new Uint8Array(65536).fill(120)); }, cancel() { cancelled = true; } });
    fetch.mockImplementationOnce(async () => new Response(endless, { status: 200 }));
    expect(await listModels('deepseek', { env, fetch, now: 9 })).toMatchObject({ ok: false, code: 'LLM_MODELS_TOO_LARGE' });
    expect(cancelled).toBe(true); expect(pulled).toBeLessThan(2 * 1_048_576);
    fetch.mockImplementationOnce(async () => new Response('not json', { status: 200 }));
    expect(await listModels('deepseek', { env, fetch, now: 2 })).toMatchObject({ ok: false, code: 'LLM_INVALID_ENVELOPE', class: 'invalid_output' });
    fetch.mockImplementationOnce(async () => openaiList(Array.from({ length: 600 }, (_, i) => `m-${String(i).padStart(4, '0')}`))());
    expect((await listModels('deepseek', { env, fetch, now: 3 })).models.length).toBe(500);
  });
  it('reports latency_ms (TokenHub learnings design §4): measured on a live GET, carried over on a cache hit', async () => {
    let t = 1000; const now = () => t;
    fetch.mockImplementationOnce(async () => { t += 137; return openaiList(['deepseek-chat'])(); });
    const r = await listModels('deepseek', { env, fetch, now: 1000, clock: now });
    expect(r.latency_ms).toBe(137);
    const hit = await listModels('deepseek', { env, fetch, now: 2000, clock: now });
    expect(hit).toMatchObject({ cached: true, latency_ms: 137 });
    fetch.mockImplementationOnce(async () => { t += 9; return new Response('x', { status: 503 }); });
    expect((await listModels('deepseek', { env, fetch, now: 3000, force: true, clock: now })).latency_ms).toBe(9);
  });
});
