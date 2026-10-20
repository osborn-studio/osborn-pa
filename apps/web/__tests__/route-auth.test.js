// __tests__/route-auth.test.js — P0-b2-A (second-user design §3.2 "改为 authenticatedUser + feature_grant"):
// authenticatedUser resolves the session or an accepted principal (resolveAuthorizedUser: never the
// public inbox token or the cron secret, never an owner fallback) and, when a feature is named, asks
// has_feature. A missing or failing grant lookup fails closed with 403.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticatedUser, authFailure } from '../app/api/lib/auth/route-auth.js';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PRINCIPAL = Object.freeze({ principal_type: 'session', kind: null, user_id: OTHER, provenance: 'native' });

const request = () => new Request('https://pa.example/api/knowledge-list');
const resolved = (userId, extra = {}) => vi.fn(async () => ({ userId, source: userId ? 'session' : null, principal: userId ? PRINCIPAL : {}, ...extra }));
const grants = (map) => ({ rpc: vi.fn(async (name, { p_user, p_feature }) => ({ data: Boolean(map[`${p_user}:${p_feature}`]), error: null })) });

beforeEach(() => __resetFeatureCache());

describe('authenticatedUser', () => {
  it('no principal → 401 { error: "Unauthorized" }', async () => {
    expect(await authenticatedUser(request(), { deps: { resolveImpl: resolved(null) } }))
      .toEqual({ ok: false, status: 401, body: { error: 'Unauthorized' } });
  });

  it('a session/credential conflict → 409 and no grant lookup', async () => {
    const db = grants({});
    const resolveImpl = resolved(null, { error: { code: 'PRINCIPAL_CONFLICT', statusCode: 409 } });
    expect(await authenticatedUser(request(), { feature: 'knowledge_reader', deps: { resolveImpl, getDb: () => db } }))
      .toEqual({ ok: false, status: 409, body: { error: 'Principal conflict', code: 'PRINCIPAL_CONFLICT' } });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('without a feature, any resolved user passes', async () => {
    expect(await authenticatedUser(request(), { deps: { resolveImpl: resolved(OTHER) } }))
      .toEqual({ ok: true, userId: OTHER, principal: PRINCIPAL });
  });

  it('with a feature, the user must hold the grant: 403 without, ok with', async () => {
    const db = grants({ [`${OTHER}:knowledge_reader`]: true });
    expect(await authenticatedUser(request(), { feature: 'knowledge_reader', deps: { resolveImpl: resolved(OTHER), getDb: () => db } }))
      .toMatchObject({ ok: true, userId: OTHER });
    expect(await authenticatedUser(request(), { feature: 'workspaces', deps: { resolveImpl: resolved(OTHER), getDb: () => db } }))
      .toEqual({ ok: false, status: 403, body: { error: 'Forbidden', code: 'FEATURE_NOT_GRANTED' } });
    expect(db.rpc).toHaveBeenCalledWith('has_feature', { p_user: OTHER, p_feature: 'knowledge_reader' });
  });

  it('the owner is not special: no grant, no access', async () => {
    expect(await authenticatedUser(request(), { feature: 'knowledge_reader', deps: { resolveImpl: resolved(OWNER), getDb: () => grants({}) } }))
      .toMatchObject({ ok: false, status: 403 });
  });

  it('fails closed when the grant lookup errors, throws or the service client is unavailable', async () => {
    const erroring = { rpc: vi.fn(async () => ({ data: null, error: { message: 'down' } })) };
    const throwing = { rpc: vi.fn(async () => { throw new Error('boom'); }) };
    for (const getDb of [() => erroring, () => throwing, () => { throw new Error('no service key'); }]) {
      expect(await authenticatedUser(request(), { feature: 'knowledge_reader', deps: { resolveImpl: resolved(OTHER), getDb } }))
        .toMatchObject({ ok: false, status: 403 });
    }
  });

  it('resolves with resolveAuthorizedUser by default (inbox token and cron secret are not credentials)', async () => {
    vi.stubEnv('OWNER_USER_ID', OWNER);
    vi.stubEnv('INBOX_TOKEN', 'synthetic-inbox');
    vi.stubEnv('CRON_SECRET', 'synthetic-cron');
    vi.stubEnv('INTEGRATION_TOKEN', '');
    const getServerSupabaseImpl = async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } });
    for (const auth of ['Bearer synthetic-inbox', 'Bearer synthetic-cron']) {
      const r = new Request('https://pa.example/api/knowledge-list', { headers: { authorization: auth } });
      expect(await authenticatedUser(r, { deps: { getServerSupabaseImpl, observe: vi.fn() } })).toMatchObject({ ok: false, status: 401 });
    }
    vi.unstubAllEnvs();
  });

  it('authFailure renders the refusal as a JSON response', async () => {
    const res = authFailure({ ok: false, status: 403, body: { error: 'Forbidden', code: 'FEATURE_NOT_GRANTED' } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Forbidden', code: 'FEATURE_NOT_GRANTED' });
  });
});
