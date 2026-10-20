// Second-user design §3.2 (last bullet): the user routes that compared the caller with
// OWNER_USER_ID now ask featureEnabled / the feature grant instead (brain-policy-pause stays
// owner-only: Brain policy control is ownerAdmin in §3.2). For every converted route:
// anonymous → 401; signed in without the grant → 403; the owner passes because the owner holds the
// grant (or, in a flag's 'owner' mode, because the flag says so); a second user with the grant passes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ resolve: vi.fn(), rpc: vi.fn(), from: vi.fn(), grants: [] }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: m.resolve }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: () => ({ rpc: m.rpc, from: m.from }) }));
// Past the gate every route asks for its LLM snapshot first; failing it with a marker proves the gate was passed.
vi.mock('../app/api/lib/llm/client.js', () => ({
  resolveTask: vi.fn(async () => { throw Object.assign(new Error('GATE_PASSED'), { status: 418 }); }),
  complete: vi.fn(),
}));
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';
import { POST as translate } from '../app/api/knowledge-translate/route.js';
import { PATCH as readStatus } from '../app/api/knowledge-read/route.js';
import { GET as content } from '../app/api/knowledge-content/route.js';
import { POST as digestArticle } from '../app/api/knowledge-digest-article/route.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const EVENT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ORIGIN = 'http://localhost';
const as = (userId, source = 'session') => m.resolve.mockResolvedValue({ userId, source });
const grant = (...pairs) => { m.grants = pairs; };
const downstream = () => m.rpc.mock.calls.filter(([name]) => name !== 'has_feature');

beforeEach(() => {
  vi.unstubAllEnvs();
  __resetFeatureCache();
  m.resolve.mockReset(); m.rpc.mockReset(); m.from.mockReset(); m.grants = [];
  vi.stubEnv('OWNER_USER_ID', OWNER);
  m.rpc.mockImplementation(async (name, args) => {
    if (name === 'has_feature') return { data: m.grants.some(([u, f]) => u === args.p_user && f === args.p_feature), error: null };
    if (name === 'knowledge_legacy_reader_status') return { data: { ok: true }, error: null };
    return { data: null, error: { message: 'unexpected' } };
  });
  const chain = { select: () => chain, eq: () => chain, single: async () => ({ data: null, error: { message: 'missing' } }) };
  m.from.mockReturnValue(chain);
});
afterEach(() => vi.unstubAllEnvs());

const json = (path, method, body) => new Request(`${ORIGIN}${path}`, { method, headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });
const ROUTES = {
  translate: { call: () => translate(json('/api/knowledge-translate', 'POST', { id: ID })), passed: 418 },
  read: { call: () => readStatus(json('/api/knowledge-read', 'PATCH', { id: ID, status: 'read', event_uuid: EVENT })), passed: 200 },
  content: { call: () => content(new Request(`${ORIGIN}/api/knowledge-content?id=${ID}`)), passed: 404 },
  digestLoad: { call: () => digestArticle(json('/api/knowledge-digest-article', 'POST', { id: ID, action: 'load' })), passed: 503 },
};
const status = async (name) => (await ROUTES[name].call()).status;

describe('grant-only routes: translate → translate, digest article → digest', () => {
  for (const [name, feature] of [['translate', 'translate'], ['digestLoad', 'digest']]) {
    it(`${name}: anonymous 401, no grant 403 (owner included), grant holders pass`, async () => {
      as(null); expect(await status(name)).toBe(401);
      as('not-a-uuid'); expect(await status(name)).toBe(401);
      expect(m.rpc).not.toHaveBeenCalled();
      as(OWNER); expect(await status(name)).toBe(403); // the owner's name alone no longer authorizes
      as(C); expect(await status(name)).toBe(403);
      expect(downstream()).toEqual([]);
      grant([OWNER, feature], [B, feature], [C, 'knowledge_reader']);
      __resetFeatureCache();
      as(OWNER); expect(await status(name)).toBe(ROUTES[name].passed);
      as(B); expect(await status(name)).toBe(ROUTES[name].passed);
      as(C); expect(await status(name)).toBe(403);
      expect(m.rpc).toHaveBeenCalledWith('has_feature', { p_user: B, p_feature: feature });
    });
  }
  it('a grant lookup failure fails closed with 403', async () => {
    m.rpc.mockImplementation(async () => { throw new Error('db down'); });
    as(OWNER); expect(await status('translate')).toBe(403);
    as(OWNER); expect(await status('digestLoad')).toBe(403);
  });
});

describe('digest generation keeps KNOWLEDGE_DIGEST_V2 → knowledge_digest on top of the digest grant', () => {
  it('owner mode admits only the owner to generate; allowlist mode admits knowledge_digest holders', async () => {
    const generate = () => digestArticle(json('/api/knowledge-digest-article', 'POST', { id: ID }));
    grant([OWNER, 'digest'], [B, 'digest'], [B, 'knowledge_digest'], [C, 'digest']);
    vi.stubEnv('KNOWLEDGE_DIGEST_V2', 'owner');
    as(OWNER); expect((await generate()).status).toBe(503);
    as(B); expect(await (await generate()).json()).toMatchObject({ error: 'DIGEST_DISABLED' });
    vi.stubEnv('KNOWLEDGE_DIGEST_V2', 'allowlist');
    as(B); expect(await (await generate()).json()).toMatchObject({ error: 'DIGEST_UNAVAILABLE' });
    as(C); expect(await (await generate()).json()).toMatchObject({ error: 'DIGEST_DISABLED' });
    // Unset/empty stays "generation off" for everyone, the owner and knowledge_digest holders included.
    grant([OWNER, 'digest'], [OWNER, 'knowledge_digest'], [B, 'digest'], [B, 'knowledge_digest']);
    for (const value of [undefined, '']) {
      if (value === undefined) delete process.env.KNOWLEDGE_DIGEST_V2; else vi.stubEnv('KNOWLEDGE_DIGEST_V2', value);
      __resetFeatureCache();
      for (const user of [OWNER, B]) { as(user); expect(await (await generate()).json()).toMatchObject({ error: 'DIGEST_DISABLED' }); }
    }
  });
});

describe('flagged routes: knowledge-read / knowledge-content → KNOWLEDGE_READER_V2 (knowledge_reader)', () => {
  const CASES = [['read', 'KNOWLEDGE_READER_V2', 'knowledge_reader'], ['content', 'KNOWLEDGE_READER_V2', 'knowledge_reader']];
  for (const [name, flag, feature] of CASES) {
    it(`${name}: value owner admits only the owner`, async () => {
      vi.stubEnv(flag, 'owner');
      grant([B, feature]);
      as(null); expect(await status(name)).toBe(401);
      as(OWNER); expect(await status(name)).toBe(ROUTES[name].passed);
      as(B); expect(await status(name)).toBe(403); // a grant does not widen owner mode
      expect(m.rpc.mock.calls.filter(([n]) => n === 'has_feature')).toEqual([]);
    });
    it(`${name}: value allowlist admits ${feature} holders and refuses everyone else`, async () => {
      vi.stubEnv(flag, 'allowlist');
      grant([OWNER, feature], [B, feature], [C, 'translate']);
      as(OWNER); expect(await status(name)).toBe(ROUTES[name].passed);
      as(B); expect(await status(name)).toBe(ROUTES[name].passed);
      as(C); expect(await status(name)).toBe(403);
      as(null); expect(await status(name)).toBe(401);
    });
    it(`${name}: unset or empty flag → the grant decides (production sets no KNOWLEDGE_* variables)`, async () => {
      grant([OWNER, feature], [B, feature], [C, 'translate']);
      for (const value of [undefined, '']) {
        if (value === undefined) delete process.env[flag]; else vi.stubEnv(flag, value);
        __resetFeatureCache();
        as(OWNER); expect(await status(name)).toBe(ROUTES[name].passed);
        as(B); expect(await status(name)).toBe(ROUTES[name].passed);
        as(C); expect(await status(name)).toBe(403);
        as(null); expect(await status(name)).toBe(401);
      }
    });
    it(`${name}: any other flag value refuses even grant holders`, async () => {
      grant([OWNER, feature], [B, feature]);
      for (const value of ['off', 'Owner', 'true']) {
        vi.stubEnv(flag, value);
        as(OWNER); expect(await status(name)).toBe(403);
        as(B); expect(await status(name)).toBe(403);
      }
      expect(m.rpc).not.toHaveBeenCalled(); expect(m.from).not.toHaveBeenCalled();
    });
  }
  it('knowledge-read and knowledge-content scope downstream work to the granted caller', async () => {
    vi.stubEnv('KNOWLEDGE_READER_V2', 'allowlist'); grant([B, 'knowledge_reader']); as(B);
    await status('read');
    expect(m.rpc).toHaveBeenCalledWith('knowledge_legacy_reader_status', expect.objectContaining({ p_user: B, p_saved: ID }));
  });
  it('KNOWLEDGE_READER_ALLOWLIST still admits listed users without a grant lookup', async () => {
    vi.stubEnv('KNOWLEDGE_READER_V2', 'allowlist'); vi.stubEnv('KNOWLEDGE_READER_ALLOWLIST', B);
    as(B); expect(await status('content')).toBe(404);
    expect(m.rpc.mock.calls.filter(([n]) => n === 'has_feature')).toEqual([]);
  });
});
