// __tests__/resolve-user-or-reject.test.js — P0-b2-A (second-user design §2 I1, §3.2): the owner
// fallback is gone. resolveUserOrReject keeps the resolution chain of the retired never-null helper
// (session → native principals → legacy bearers → cron secret) but an unresolved request is a 401
// refusal and a session/credential conflict is a 409 refusal — returned, never thrown. Session lookup
// is always on and MULTI_TENANT_READS no longer exists: a resolved user always scopes reads.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as resolveUser from '../app/api/lib/auth/resolve-user.js';
import * as principalModule from '../app/api/lib/auth/principal.js';
import { OBSERVED_PROVENANCES } from '../app/api/lib/auth/principal-observation.js';
import { hashToken } from '../app/api/lib/auth/api-token.js';

const { resolveUserOrReject, resolveUserId, buildScope, rejectResolution, PRINCIPAL_CONFLICT, UNAUTHENTICATED } = resolveUser;
const { NO_PRINCIPAL, PROVENANCES } = principalModule;

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const OTHER = '22222222-2222-4222-8222-222222222222';
const INBOX = 'synthetic-inbox', INTEGRATION = 'synthetic-integration', CRON = 'synthetic-cron';

function req({ auth, url = 'https://pa.example/api/life/goals', cronHeader } = {}) {
  const headers = new Headers();
  if (auth) headers.set('authorization', auth);
  if (cronHeader) headers.set('x-cron-secret', cronHeader);
  return new Request(url, { headers });
}
const session = (id) => async () => ({ auth: { getUser: async () => ({ data: { user: id ? { id } : null } }) } });
const noNativeDb = () => ({ rpc: vi.fn(async () => ({ data: { ok: false, code: 'NOT_FOUND' }, error: null })) });
const deps = (over = {}) => ({
  inboxToken: INBOX, integrationToken: INTEGRATION, cronSecret: CRON, ownerUserId: OWNER,
  getServerSupabaseImpl: session(null), getServiceSupabaseImpl: noNativeDb, observe: vi.fn(), ...over,
});

const UNAUTH = { userId: null, source: null, principal: NO_PRINCIPAL, error: { code: 'UNAUTHENTICATED', statusCode: 401 } };
const CONFLICT = { userId: null, source: null, principal: NO_PRINCIPAL, error: { code: 'PRINCIPAL_CONFLICT', statusCode: 409 } };

afterEach(() => vi.unstubAllEnvs());

describe('resolveUserOrReject — no owner fallback (I1)', () => {
  it('the retired helpers and the owner_fallback principal no longer exist', () => {
    expect(resolveUser.resolveUserIdOrOwner).toBeUndefined();
    expect(resolveUser.multiTenantReadsEnabled).toBeUndefined();
    expect(resolveUser.principalConflictError).toBeUndefined();
    expect(principalModule.ownerFallbackPrincipal).toBeUndefined();
    expect(PROVENANCES).not.toContain('owner_fallback');
    expect(OBSERVED_PROVENANCES).not.toContain('owner_fallback');
    expect(UNAUTHENTICATED).toBe('UNAUTHENTICATED');
  });

  it('an anonymous request is a 401 refusal even with OWNER_USER_ID configured, and nothing is observed', async () => {
    const observe = vi.fn();
    expect(await resolveUserOrReject(req(), deps({ observe }))).toEqual(UNAUTH);
    expect(observe).not.toHaveBeenCalled();
  });

  it('an unknown bearer is a 401 refusal', async () => {
    expect(await resolveUserOrReject(req({ auth: 'Bearer nope' }), deps())).toEqual(UNAUTH);
  });

  it('a session and a credential naming different users is a 409 refusal, returned rather than thrown', async () => {
    expect(await resolveUserOrReject(req({ auth: `Bearer ${INTEGRATION}` }), deps({ getServerSupabaseImpl: session(OTHER) }))).toEqual(CONFLICT);
  });

  it('keeps the previous resolution chain: session, integration bearer, inbox bearer, cron secret', async () => {
    expect(await resolveUserOrReject(req(), deps({ getServerSupabaseImpl: session(OTHER) }))).toMatchObject({ userId: OTHER, source: 'session' });
    expect(await resolveUserOrReject(req({ auth: `Bearer ${INTEGRATION}` }), deps())).toMatchObject({ userId: OWNER, source: 'integration_token' });
    expect(await resolveUserOrReject(req({ auth: `Bearer ${INBOX}` }), deps())).toMatchObject({ userId: OWNER, source: 'inbox_token' });
    expect(await resolveUserOrReject(req({ cronHeader: CRON }), deps())).toMatchObject({ userId: OWNER, source: 'cron' });
    expect(await resolveUserOrReject(req({ url: `https://pa.example/api/x?secret=${CRON}` }), deps())).toMatchObject({ userId: OWNER, source: 'cron' });
  });

  it('the Vercel cron form (Authorization: Bearer CRON_SECRET) resolves to the owner — it used to need the fallback', async () => {
    const r = await resolveUserOrReject(req({ auth: `Bearer ${CRON}` }), deps());
    expect(r).toMatchObject({ userId: OWNER, source: 'cron' });
    expect(r.error).toBeUndefined();
  });

  it('accepts the owner_integration service principal by default, and integrationToken: null disables both', async () => {
    const sp = 'p'.repeat(43);
    const db = { rpc: vi.fn(async (name, { p_hash }) => ({ data: name === 'resolve_service_principal' && p_hash === hashToken(sp)
      ? { ok: true, id: OTHER, kind: 'owner_integration', tenant_scope: { users: [OWNER] } } : { ok: false, code: 'NOT_FOUND' }, error: null })) };
    expect(await resolveUserOrReject(req({ auth: `Bearer ${sp}` }), deps({ getServiceSupabaseImpl: () => db })))
      .toMatchObject({ userId: OWNER, source: 'service_principal' });
    expect(await resolveUserOrReject(req({ auth: `Bearer ${sp}` }), deps({ getServiceSupabaseImpl: () => db, integrationToken: null }))).toEqual(UNAUTH);
  });

  it('no credential resolves without OWNER_USER_ID: the legacy bearers are 401, never a null "unscoped" user', async () => {
    expect(await resolveUserOrReject(req({ auth: `Bearer ${INTEGRATION}` }), deps({ ownerUserId: null }))).toEqual(UNAUTH);
  });
});

describe('session lookup is always on (MULTI_TENANT_READS retired)', () => {
  it('resolveUserId checks the session by default whatever the environment says', async () => {
    vi.stubEnv('MULTI_TENANT_READS', '');
    const getServerSupabaseImpl = vi.fn(session(OTHER));
    expect(await resolveUserId(req(), { getServerSupabaseImpl, observe: vi.fn() })).toMatchObject({ userId: OTHER, source: 'session' });
    expect(getServerSupabaseImpl).toHaveBeenCalledTimes(1);
  });

  it('buildScope always scopes reads for a resolved user and never without one', () => {
    vi.stubEnv('MULTI_TENANT_READS', '');
    expect(buildScope({ userId: OWNER })).toEqual({ userId: OWNER, scopeReads: true });
    vi.stubEnv('MULTI_TENANT_READS', 'off');
    expect(buildScope({ userId: OTHER })).toEqual({ userId: OTHER, scopeReads: true });
    expect(buildScope({ userId: null })).toEqual({ userId: null, scopeReads: false });
    expect(buildScope({})).toEqual({ userId: null, scopeReads: false });
  });
});

describe('rejectResolution — the HTTP refusal for a resolver error', () => {
  it('is null for a resolved request', () => {
    expect(rejectResolution({ userId: OWNER, source: 'session' })).toBeNull();
  });
  it('maps UNAUTHENTICATED to 401 { error: "Unauthorized" } or to the route\'s own envelope', async () => {
    const res = rejectResolution(UNAUTH);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    const custom = rejectResolution(UNAUTH, () => Response.json({ error: 'unauthorized', message: 'x' }, { status: 401 }));
    expect(await custom.json()).toEqual({ error: 'unauthorized', message: 'x' });
  });
  it('maps PRINCIPAL_CONFLICT to 409 whatever the route\'s 401 envelope is', async () => {
    const res = rejectResolution(CONFLICT, () => Response.json({ error: 'unauthorized' }, { status: 401 }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Principal conflict', code: PRINCIPAL_CONFLICT });
  });
});
