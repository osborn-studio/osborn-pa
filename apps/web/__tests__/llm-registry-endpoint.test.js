import { describe, it, expect, beforeEach } from 'vitest';
import { createRegistryHandler, RATE_LIMIT_PER_MINUTE } from '../app/api/lib/llm/registry-endpoint.js';
import providers from '@osborn-pa/llm-registry/data/providers.json' with { type: 'json' };
import modelsDoc from '@osborn-pa/llm-registry/data/models.json' with { type: 'json' };
import { SEED } from '../app/api/lib/llm/seed.js';

const SECRET = 'sk-live-should-never-appear', USER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const ownerConfig = (version = 9) => {
  const config = structuredClone(SEED);
  config.models['dashscope_cn:qwen-flash'].price = { version: 2, input: 150000, output: 1500000 };
  config.models['dashscope_cn:qwen-flash'].enabled = true;
  config.models['openai:gpt-4o-mini'].enabled = false;
  // An owner-only model that is NOT in the public catalog: a private fine-tune id must never be published.
  config.models['openai:ft:gpt-4o-mini:acme::secretproj'] = { ...config.models['openai:gpt-4o-mini'], name: 'ft:gpt-4o-mini:acme::secretproj', expect_response_model: 'ft:gpt-4o-mini:acme::secretproj', price: { version: 1, input: 1, output: 2 } };
  return { version, config, at: 0, builtin: false };
};
let peeked, refreshes, now;
const h = (opts = {}) => createRegistryHandler({ peekConfig: () => peeked, refreshInBackground: () => { refreshes++; }, now: () => now, env: { OPENAI_API_KEY: SECRET, OWNER_USER_ID: USER }, ...opts });
const req = (path, { ip = '203.0.113.7', headers = {}, method = 'GET' } = {}) => new Request(`https://www.osbornpa.com/api/llm-registry/v1/${path}`, { method, headers: { 'x-forwarded-for': ip, ...headers } });
beforeEach(() => { peeked = null; refreshes = 0; now = 1_000_000; });

describe('GET /api/llm-registry/v1/providers.json (design 2026-10-18-llm-registry-l0 §6)', () => {
  it('serves the registry document with ETag, CORS and public caching; a matching If-None-Match gets 304', async () => {
    const { GET } = h();
    const r = await GET(req('providers.json'), { document: 'providers' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(providers);
    expect(r.headers.get('etag')).toMatch(/^"[a-f0-9]{32}"$/);
    expect(r.headers.get('cache-control')).toBe('public, max-age=300, stale-while-revalidate=3600');
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('access-control-expose-headers')).toContain('ETag');
    expect(r.headers.get('content-type')).toMatch(/application\/json/);
    const r2 = await GET(req('providers.json', { headers: { 'if-none-match': r.headers.get('etag') } }), { document: 'providers' });
    expect(r2.status).toBe(304); expect(r2.headers.get('etag')).toBe(r.headers.get('etag'));
    expect(refreshes).toBe(0);   // providers.json never touches the owner configuration
  });
  it('answers OPTIONS preflight without touching anything', async () => {
    const { OPTIONS } = h();
    const r = await OPTIONS(req('providers.json', { method: 'OPTIONS' }));
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
    expect(r.headers.get('access-control-allow-headers')).toBe('If-None-Match');
    expect(r.headers.get('access-control-max-age')).toBe('86400');
  });
});

describe('GET /api/llm-registry/v1/models.json — owner overlay', () => {
  it('without any cached configuration: registry only, overlay unavailable, short cache, background refresh triggered', async () => {
    const { GET } = h();
    const r = await GET(req('models.json'), { document: 'models' });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.schema).toBe(modelsDoc.schema); expect(body.providers).toEqual(modelsDoc.providers);
    expect(body.owner_overlay).toBeUndefined();
    expect(r.headers.get('x-registry-owner-overlay')).toBe('unavailable');
    expect(r.headers.get('cache-control')).toBe('public, max-age=60');
    expect(refreshes).toBe(1);
  });
  it('with a fresh owner configuration: overlay only for catalog models, no expect_response_model, no private ids, fresh header', async () => {
    peeked = ownerConfig(9); peeked.at = now - 1000;
    const { GET } = h();
    const r = await GET(req('models.json'), { document: 'models' });
    const body = await r.json(), text = JSON.stringify(body);
    expect(r.headers.get('x-registry-owner-overlay')).toBe('fresh');
    expect(r.headers.get('cache-control')).toBe('public, max-age=300, stale-while-revalidate=3600');
    expect(body.owner_overlay['dashscope_cn:qwen-flash']).toEqual({ enabled: true, price_cny_micro: { input: 150000, output: 1500000 }, config_version: 9 });
    expect(body.owner_overlay['openai:gpt-4o-mini']).toEqual({ enabled: false, price_cny_micro: null, config_version: 9 });
    expect(Object.keys(body.owner_overlay).some(k => k.includes('ft:'))).toBe(false);
    expect(text).not.toContain('secretproj'); expect(text).not.toContain('expect_response_model'); expect(text).not.toContain('tasks');
    expect(text).not.toContain(SECRET); expect(text).not.toContain(USER); expect(text).not.toMatch(/sk-/);
    for (const k of Object.keys(body.owner_overlay)) { const [pid, name] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)]; expect(modelsDoc.providers[pid]?.[name], k).toBeDefined(); }
    expect(refreshes).toBe(0);
  });
  it('a stale cache is served and marked stale with a short max-age, and a background refresh is kicked', async () => {
    peeked = ownerConfig(9); peeked.at = now - 31_000;
    const { GET } = h();
    const r = await GET(req('models.json'), { document: 'models' });
    expect(r.headers.get('x-registry-owner-overlay')).toBe('stale');
    expect(r.headers.get('cache-control')).toBe('public, max-age=60');
    expect((await r.json()).owner_overlay['dashscope_cn:qwen-flash'].config_version).toBe(9);
    expect(refreshes).toBe(1);
  });
  it('the builtin seed is never presented as the owner: last confirmed overlay wins (stale), else unavailable', async () => {
    const handler = h();
    peeked = { version: 0, config: structuredClone(SEED), at: now, builtin: true };
    let r = await handler.GET(req('models.json'), { document: 'models' });
    expect(r.headers.get('x-registry-owner-overlay')).toBe('unavailable'); expect((await r.json()).owner_overlay).toBeUndefined();
    peeked = ownerConfig(11); peeked.at = now;
    r = await handler.GET(req('models.json'), { document: 'models' });
    expect(r.headers.get('x-registry-owner-overlay')).toBe('fresh');
    const freshEtag = r.headers.get('etag');
    peeked = { version: 0, config: structuredClone(SEED), at: now, builtin: true };   // outage policy flipped to builtin
    r = await handler.GET(req('models.json'), { document: 'models' });
    expect(r.headers.get('x-registry-owner-overlay')).toBe('stale');
    expect((await r.json()).owner_overlay['dashscope_cn:qwen-flash'].config_version).toBe(11);
    expect(r.headers.get('etag')).not.toBe(freshEtag);   // overlay state participates in the ETag
    peeked = null;
    r = await handler.GET(req('models.json'), { document: 'models' });
    expect(r.headers.get('x-registry-owner-overlay')).toBe('stale');
  });
  it('ETag changes when the owner configuration version changes and 304 works for models.json too', async () => {
    peeked = ownerConfig(9); peeked.at = now; const { GET } = h();
    const a = await GET(req('models.json'), { document: 'models' });
    peeked = ownerConfig(10); peeked.at = now;
    const b = await GET(req('models.json'), { document: 'models' });
    expect(a.headers.get('etag')).not.toBe(b.headers.get('etag'));
    const c = await GET(req('models.json', { headers: { 'if-none-match': b.headers.get('etag') } }), { document: 'models' });
    expect(c.status).toBe(304);
  });
});

describe('rate limit before any configuration read', () => {
  it(`allows ${RATE_LIMIT_PER_MINUTE} requests per minute per IP, then 429 with Retry-After, and refills after a minute`, async () => {
    const { GET } = h();
    for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++) expect((await GET(req('providers.json'), { document: 'providers' })).status).toBe(200);
    const r = await GET(req('providers.json'), { document: 'providers' });
    expect(r.status).toBe(429); expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await GET(req('providers.json', { ip: '198.51.100.9' }), { document: 'providers' })).status).toBe(200);
    now += 61_000;
    expect((await GET(req('providers.json'), { document: 'providers' })).status).toBe(200);
  });
  it('a limited models.json request never peeks or refreshes the configuration', async () => {
    let peeks = 0; const { GET } = h({ peekConfig: () => { peeks++; return null; } });
    for (let i = 0; i < RATE_LIMIT_PER_MINUTE + 3; i++) await GET(req('models.json'), { document: 'models' });
    expect(peeks).toBe(RATE_LIMIT_PER_MINUTE); expect(refreshes).toBe(RATE_LIMIT_PER_MINUTE);
  });
  it('rejects an unknown document name', async () => {
    const { GET } = h();
    expect((await GET(req('nope.json'), { document: 'nope' })).status).toBe(404);
  });
});
